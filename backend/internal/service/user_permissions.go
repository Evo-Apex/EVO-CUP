package service

import (
	"errors"
	"log"
	"strings"

	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// user_permissions.go —— 「按管理员个人」的权限覆盖：在角色生效列之上，
// 给某个人单独开 / 关几格。
//
// 设计判定：admins 页的权限设置应该按「人」而不是按「角色」——
// 维护员有 users.manage 能进 admins 页，如果权限结构只挂在角色上，
// 他能打开角色抽屉看到整张矩阵（看也是权利 = 漏洞）。于是分两层收：
//  1. 个人覆盖表（model.UserPermission）：某人在角色生效列之上单独开 / 关几格；
//  2. 权限信息可见性收紧：matrix 与 role detail 从 adminAccess 提到
//     permissions.manage —— 维护员没有这键，只能看名单、看不到权限结构。
//
// 读合并的口径与角色层完全同构：
//
//	effective = PermissionsForRole(角色生效列) 叠上 user_permissions 覆盖行
//
// 差集基准也是角色生效列（不是内置默认）：目标 == 角色列 → 删覆盖行（回跟随）；
// ≠ → upsert true/false。目录外键忽略、幂等（同一份目标提交 N 次收敛到同一状态）。
//
// locked 只有一种：目标用户 role 恰为 admin（超管）。超管列只读 ——
// 能改超管权限的人已经能改超管本人（改角色 / 删用户都是超管专属），
// locked 时 PUT/DELETE 回 409，overrides 恒空、effective 全 true。

// ---------------------------------------------------------------------------
// 纯函数：目标矩阵 → 覆盖表的写 / 删两组
// ---------------------------------------------------------------------------

// PermissionsForUser 返回某用户实际拥有的完整矩阵：角色生效列叠上个人覆盖。
//
// 三条短路，全是为了热路径不多付一次数据库往返：
//   - user == nil → 按空角色查（全 false），不炸；
//   - role == admin → 全 true：超管列只读（SetUserPermissions 回 409），
//     覆盖行要么不存在要么是惰性的，短路掉这次覆盖查询；
//   - s.DB == nil → 跳过覆盖查询只回角色列：纯逻辑测试路径
//     （&Service{} 不接库，见 permission_test.go 的同款模式）。
//
// 覆盖查询失败时与 PermissionsForRole 同口径 —— 报错（log 记下来）并退回
// 角色列当空覆盖：不 panic 也不 500，一次数据库抖动不该把全站闸门打成
// 「每个后台请求都 500」；代价是抖动窗口内个人覆盖暂时不生效，
// 但生效列（角色层）仍然准确。user_id 上有主键前缀，这是单行索引查询，
// 每个后台请求最多多这一笔（超管已被上面短路掉）。
func (s *Service) PermissionsForUser(user *model.User) map[string]bool {
	if user == nil {
		return s.PermissionsForRole("")
	}
	role := normalizeRoleKey(string(user.Role))
	if role == string(model.RoleAdmin) {
		permissions := s.PermissionsForRole(role)
		// 超管列只读：页面键没有覆盖行可叠，但默认开放这一格要补进去，
		// 不然 /me/permissions 的超管回包会缺 page.* 键。
		fillPageAccessDefaults(permissions)
		return permissions
	}
	// 波 P9 验真：角色列的 captain 只是门面——没有真队长队（team_members
	// 无 captain 行、teams.captain_id 也不指他）就按玩家底座降级：正式站
	// 有一批人挂着 captain 角色列但队位早被摘了，不该还拿着队长两键。
	if role == string(model.RoleCaptain) {
		if ok, err := s.userIsTeamCaptain(user.ID); err == nil && !ok {
			role = string(model.RolePlayer)
		}
	}
	permissions := s.PermissionsForRole(role)
	if s == nil || s.DB == nil {
		fillPageAccessDefaults(permissions)
		s.applyCaptainGrants(permissions, user.ID)
		return permissions
	}
	var overrides []model.UserPermission
	if err := s.DB.Where("user_id = ?", user.ID).Find(&overrides).Error; err != nil {
		log.Printf("permissions: 读取用户 %s 的个人覆盖失败（按空覆盖处理）: %v", user.ID, err)
		fillPageAccessDefaults(permissions)
		s.applyCaptainGrants(permissions, user.ID)
		return permissions
	}
	// 只认目录内的键与页面键：与 applyRoleOverrides 的脏键口径一致 ——
	// 都不认的行不进 map，否则一个手写错的 key 会永远躺在返回值里。
	for _, override := range overrides {
		key := strings.TrimSpace(override.Permission)
		if _, ok := permissionIndex[key]; !ok && !isPageAccessKey(key) {
			continue
		}
		permissions[key] = override.Allowed
	}
	fillPageAccessDefaults(permissions)
	s.applyCaptainGrants(permissions, user.ID)
	return permissions
}

// applyCaptainGrants 是波 P7 的队长自动授权：team_members 里只要有一条
// captain 行，就把两把队长键直接置 true，不经过矩阵与个人覆盖——爸爸口径
// 「战队队长自动升级为队长权限」，身份是带出来的，不是发牌发出来的。
// 矩阵里保留这两格（captain 角色默认矩阵也开）只为可见与自建角色打底；
// 想关死某个人只能靠个人覆盖压不住时移队长位，这是有意取舍。
func (s *Service) applyCaptainGrants(permissions map[string]bool, userID string) {
	if s == nil || s.DB == nil || userID == "" || permissions == nil {
		return
	}
	ok, err := s.userIsTeamCaptain(userID)
	if err != nil {
		log.Printf("permissions: 用户 %s 的队长授权检查失败（按未授权处理）: %v", userID, err)
		return
	}
	if ok {
		permissions[PermCaptainTournamentsCreate] = true
		permissions[PermCaptainTournamentsManage] = true
	}
}

// userIsTeamCaptain 是波 P9 的验真：team_members 有一条 role=captain 的行，
// 或 teams.captain_id 指着本人——任一命中算真·战队队长。正式站有一批队
// 靠 captain_id 定队长、member 行还挂着 member，只数 team_members 会漏掉
// 一整队真队长；captain 角色列的降级验真同用这一口径。
func (s *Service) userIsTeamCaptain(userID string) (bool, error) {
	if s == nil || s.DB == nil || userID == "" {
		return false, nil
	}
	return s.userIsTeamCaptainTX(s.DB, userID)
}

// userIsTeamCaptainTX 是 userIsTeamCaptain 的事务版：队长身份的变更点都在
// 事务里调 syncCaptainRole，读必须走同一个 tx——否则刚写进去的 captain 行 /
// captain_id 在别的事务里还读不到，对齐会按旧身份算。
func (s *Service) userIsTeamCaptainTX(tx *gorm.DB, userID string) (bool, error) {
	if tx == nil || userID == "" {
		return false, nil
	}
	var rows int64
	if err := tx.Model(&model.TeamMember{}).
		Where("user_id = ? AND role = ?", userID, model.MemberCaptain).
		Count(&rows).Error; err != nil {
		return false, err
	}
	if rows > 0 {
		return true, nil
	}
	var teams int64
	if err := tx.Model(&model.Team{}).
		Where("captain_id = ?", userID).
		Count(&teams).Error; err != nil {
		return false, err
	}
	return teams > 0, nil
}

// syncCaptainRole 把 users.role 与队长身份对齐（波 P7「身份是带出来的」落到
// 角色列上）：真队长还是 player → 升 captain；挂着 captain 角色但一支队都不
// 带了（转让走 / 被移除 / 解散 / 后台删队）→ 降回 player。
//
// 只动这两档：staff 线（admin / maintainer / organizer）与别的怪值永不碰——
// 升级只从 player 起，降级只回 player，队长转让把原队长降队员时不能把他从
// maintainer 上掀下来。applyCaptainGrants 那两键照旧强置（角色列是给人看的
// 身份 + 角色矩阵的底座，grants 是热路径的兜底），两边口径一致。
//
// 调用点全在队长身份变更的事务里：建队、队长转让、移除队长、退队、注销、
// 后台删队。历史数据靠一次性 backfill SQL 对齐（见波 P14 交付说明）。
func (s *Service) syncCaptainRole(tx *gorm.DB, userID string) error {
	if tx == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	var user model.User
	if err := tx.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil // 用户不存在（脏 captain_id）：不是错误
		}
		return err
	}
	if user.Role != model.RolePlayer && user.Role != model.RoleCaptain {
		return nil // staff 线与怪值不动
	}
	isCaptain, err := s.userIsTeamCaptainTX(tx, userID)
	if err != nil {
		return err
	}
	target := user.Role
	if isCaptain && user.Role == model.RolePlayer {
		target = model.RoleCaptain
	} else if !isCaptain && user.Role == model.RoleCaptain {
		target = model.RolePlayer
	}
	if target == user.Role {
		return nil
	}
	log.Printf("roles: 用户 %s 角色 %s → %s（队长身份对齐）", user.Username, user.Role, target)
	return tx.Model(&model.User{}).Where("id = ?", userID).Update("role", target).Error
}

// fillPageAccessDefaults 给页面键补默认值：没有覆盖行的页面键 = 开放（true）。
//
// 页面开关的默认方向是「开」：角色闸门（users.manage / roles.manage）决定
// 有没有资格进来，页面键只负责在资格之上做「这个人关掉了」的减法——
// 与覆盖表的稀疏语义一致（没行 = 没意见 = 跟随默认）。
func fillPageAccessDefaults(permissions map[string]bool) {
	for _, def := range pageAccessDefs {
		if _, ok := permissions[def.Key]; !ok {
			permissions[def.Key] = true
		}
	}
}

// PermissionKeysForUser 返回某用户实际拥有的权限键（按目录顺序）。
//
// GET /api/me/permissions 的 user 感知版：个人覆盖在这里落地，
// 前端的后台导航与按钮显隐跟着这串键走。空切片而不是 nil 的理由
// 与 PermissionKeysForRole 相同（JSON 要序列化成 [] 不是 null）。
func (s *Service) PermissionKeysForUser(user *model.User) []string {
	permissions := s.PermissionsForUser(user)
	keys := make([]string, 0, len(permissions))
	for _, info := range permissionCatalog {
		if permissions[info.Key] {
			keys = append(keys, info.Key)
		}
	}
	// 页面键跟目录键同一个回包：前端导航按「键在不在」显隐。
	// 只对有权限键的人（后台 staff / 超管）发：玩家连后台壳都进不去，
	// 发 page.* 是纯噪声——而且 AdminApp 的 staffGate 用「权限非空」
	// 兜自建角色准入，玩家口袋里躺一个键就会被当成 staff 放进后台壳。
	if len(keys) > 0 {
		for _, def := range pageAccessDefs {
			if permissions[def.Key] {
				keys = append(keys, def.Key)
			}
		}
	}
	return keys
}

// RequirePermissionForUser 是 user 感知的粗闸门：个人覆盖开了格，
// 接口就得放行，不然「按钮亮着、接口 403」是半残。
//
// 对外口径与 RequirePermission 完全对齐：
//   - nil 用户 → 401「请先登录」；
//   - role == admin → 直接 nil（短路不查库：超管全 true，这笔账与
//     PermissionsForUser 的短路是同一条）；
//   - 否则按 PermissionsForUser 查 key，缺 → 403「没有该操作权限」。
//
// 每次非超管判定比 RequirePermission 多一次覆盖行查询：user_id 是
// 主键前缀的单行索引查询，且只有「角色列查完还差覆盖」的人才会走到 ——
// 超管与纯逻辑测试都在前面短路掉了。
func (s *Service) RequirePermissionForUser(user *model.User, key string) error {
	if user == nil {
		return Unauthorized("请先登录")
	}
	if user.Role == model.RoleAdmin {
		return nil
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return Forbidden("没有该操作权限")
	}
	if !s.PermissionsForUser(user)[key] {
		return Forbidden("没有该操作权限")
	}
	return nil
}

// ---------------------------------------------------------------------------
// 抽屉：按人看 / 改 / 清个人覆盖
// ---------------------------------------------------------------------------

// pageAccessDef 是一个「可按人开关」的后台页面。键是合成的 page.*（不进
// permissionCatalog——它不是能力格，是页面对象），覆盖行存同一张
// user_permissions 表、走同一套差集与解析，只是差集基准恒为 false
// （角色列没有页面键）：目标 true → 覆盖行 true；目标 false == 基准 false
// → 不该有行——所以「关掉」写的是 allowed=false 的行、「开回默认」删行。
type pageAccessDef struct {
	Key   string // 合成权限键（user_permissions.permission 里存它）
	Label string // 抽屉展示名
	Path  string // 后台路由路径（闸门按路径对号）
}

// pageAccessDefs 页面开关登记表：新页面要按人开关时在这里加一行，
// 解析 / 差集 / 抽屉块 / 闸门全部自动跟上（唯一要手工同步的是前端
// AdminApp 的 PAGE_ACCESS 与 NAV item.page）。
// 2026-12-17 回灌：93ca3e8 合并冲突解决把大版本侧「管理员页」整条摘掉
// （nav + route + 本登记行），父提交 93ca3e8^ 仍有——按原样加回。
var pageAccessDefs = []pageAccessDef{
	{Key: "page.admin", Label: "管理后台入口", Path: "/admin"},
}

func isPageAccessKey(key string) bool {
	for _, def := range pageAccessDefs {
		if def.Key == key {
			return true
		}
	}
	return false
}

func pageAccessDefByPath(path string) (pageAccessDef, bool) {
	for _, def := range pageAccessDefs {
		if def.Path == path {
			return def, true
		}
	}
	return pageAccessDef{}, false
}

// RequirePageAccess 页面级闸门：管理员页两个 handler（名单 + 计数卡）
// 在 AdminAccess 之上各过一道。判定顺序（个人压角色，角色压默认）：
//   - 超管恒过（页面键对超管恒开放，与抽屉超管列只读同一条口径）；
//   - 个人覆盖行 allowed=false → 403「管理员页未开放」（行 true 也是 403 放行）；
//   - 没有个人行 → 看角色层：角色生效列把 page.* 关掉 = 整族人都进不去
//     （个人行在上面先命中，所以角色关死仍可按人开回一个）；
//   - 两层都没有行 / 查询失败 → 开放：默认方向是开，一次数据库抖动
//     不该把名单页打成 403。
func (s *Service) RequirePageAccess(actor *model.User, path string) error {
	def, ok := pageAccessDefByPath(path)
	if !ok {
		return nil
	}
	if actor == nil {
		return Unauthorized("请先登录")
	}
	if actor.Role == model.RoleAdmin {
		return nil
	}
	if s == nil || s.DB == nil {
		return nil
	}
	var row model.UserPermission
	err := s.DB.Where("user_id = ? AND permission = ?", actor.ID, def.Key).First(&row).Error
	if err == nil {
		// 个人行命中：这一层的判定就是终局，角色层不再看。
		if !row.Allowed {
			return Forbidden("%s未开放", def.Label)
		}
		return nil
	}
	// 没有个人行（404）或查询失败：退回角色层。角色层内部带缓存与降级，
	// 查不到 / 查失败都按默认开放，闸门不会因抖动误伤。
	if !s.PermissionsForRole(string(actor.Role))[def.Key] {
		return Forbidden("%s未开放", def.Label)
	}
	return nil
}

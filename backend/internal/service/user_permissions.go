package service

import (
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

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

// userPermissionDiff 把「目标矩阵」与「角色生效列」折成覆盖表的写删两组。
//
// 规则与 rolePermissionDiff 同构，只是基准从「内置默认」换成「角色生效列」：
//   - 目标 true、角色列 false → upsert allowed=true（个人开一格）；
//   - 目标 false、角色列 true → upsert allowed=false（个人关一格）；
//   - 目标与角色列相同（无论 true/false）→ 进 deletes，有覆盖行就删掉
//     （回跟随角色）；没有覆盖行时 DELETE 命中 0 行，无害 —— 幂等就靠这条。
//
// 目录外的键直接跳过（手写错的 / 已下线的脏 key）：与 applyRoleOverrides、
// rolePermissionDiff 的脏键口径一致，不让它变成永远清不掉的行。
//
// 测试全靠它：四象限（相等跳过 / 开 / 关 / 目录外）都不需要数据库。
// 返回 (要 upsert 的键 → 目标布尔, 要删的键列表)。
func userPermissionDiff(rolePerms, target map[string]bool) (map[string]bool, []string) {
	upserts := make(map[string]bool, len(permissionCatalog)+len(pageAccessDefs))
	deletes := make([]string, 0, 8)
	for _, key := range diffablePermissionKeys() {
		want, known := target[key]
		if !known {
			// 目标里没给的键不碰：语义是「这次没动它」，不是「回到角色列」。
			// 目录外的键（手写错的 / 已下线的）天然进不来：遍历的是目录+页面键。
			continue
		}
		if want == rolePerms[key] {
			deletes = append(deletes, key)
			continue
		}
		upserts[key] = want
	}
	return upserts, deletes
}

// ---------------------------------------------------------------------------
// 读取：user 感知的权限判定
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

// UserAdminBrief 是抽屉回包里「在给谁改权限」的一块：
// 身份字段只给这五个，不再带 email / 状态 —— 权限抽屉不需要它们。
// Rank 用 role_admin.go 的 builtinRoleRanks 那套折算（与等级闸门同表）。
type UserAdminBrief struct {
	ID        string `json:"id"`
	Username  string `json:"username"`
	Role      string `json:"role"`
	RoleLabel string `json:"roleLabel"`
	Rank      int    `json:"rank"`
}

// UserPermissionsDetail 是个人权限抽屉的完整回包
// （GET / PUT / DELETE /api/admin/users/:id/permissions 共用同一形状）。
//
// 三个矩阵口径必须分清（与角色抽屉同一条纪律）：
//   - RolePermissions：角色生效列 —— 抽屉里画「基线」的那一列；
//   - Overrides：稀疏，只回「有覆盖行的键」—— 前端据此标「这几格是个人改过的」；
//   - Effective：角色列叠覆盖 —— 抽屉里当前生效的值。
//
// 只给 Effective 看不出哪几格是个人改的；只给 Overrides 看不出
// 「没勾的格是角色本来没有还是被个人关了」。
type UserPermissionsDetail struct {
	User            *UserAdminBrief `json:"user"`
	RolePermissions map[string]bool `json:"rolePermissions"`
	Overrides       map[string]bool `json:"overrides"`
	Effective       map[string]bool `json:"effective"`
	// Locked 是「目标 role 恰为 admin」：超管列只读，PUT/DELETE 回 409。
	Locked bool `json:"locked"`
	// OverrideCount 是覆盖行数（稀疏 Overrides 的长度）：admins 页
	// 用它标「这个人的权限被单独改过几格」。
	OverrideCount int `json:"overrideCount"`
	// Pages 是页面级开关（跟权限矩阵同层、独立成块）：谁能打开哪个后台页面。
	// 覆盖行与权限键同表同差集，只是键是合成的 page.*、默认开放。
	Pages []PageAccessView `json:"pages"`
}

// UserPermissionsDetail 返回某个人的个人权限抽屉（permissions.manage）。
//
// 闸门是 RequirePermissionForUser 而不是 RequirePermission：改「谁的」权限
// 与改「角色矩阵」是同一格元权限，个人覆盖对它的使用者也必须按人判定。
// 目标不存在（含空 id）→ 404；查不到角色的怪 key 由 PermissionsForRole
// 兜成全 false，不在这里另设一道。
func (s *Service) UserPermissionsDetail(actor *model.User, userID string) (*UserPermissionsDetail, error) {
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return nil, err
	}
	target, err := s.loadPermissionTarget(userID)
	if err != nil {
		return nil, err
	}
	return s.userPermissionsDetail(target)
}

// loadPermissionTarget 按 id 读目标用户；空 id 与查无此人都回 404「用户不存在」。
// Set / Reset / Detail 三条路径共用，404 文案必须一致。
func (s *Service) loadPermissionTarget(userID string) (*model.User, error) {
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, NotFound("用户不存在")
	}
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("用户不存在")
		}
		return nil, ErrFromDB(err, "读取用户失败")
	}
	return &user, nil
}

// userPermissionsDetail 组装抽屉回包（已确认目标存在，不再过闸门）。
func (s *Service) userPermissionsDetail(target *model.User) (*UserPermissionsDetail, error) {
	rolePerms := s.PermissionsForRole(string(target.Role))
	detail := &UserPermissionsDetail{
		User: &UserAdminBrief{
			ID:        target.ID,
			Username:  target.Username,
			Role:      string(target.Role),
			RoleLabel: target.Role.Label(),
			Rank:      s.RoleRank(string(target.Role)),
		},
		RolePermissions: rolePerms,
		Overrides:       map[string]bool{},
		Effective:       map[string]bool{},
		// locked 在构造处一次赋值：下面超管分支直接 return，
		// 走两处赋值迟早漏一处。
		Locked: target.Role == model.RoleAdmin,
	}
	if target.Role == model.RoleAdmin {
		// 超管列只读：effective 就是角色列（全 true），overrides 恒空、
		// overrideCount=0 —— 写路径已经被 409 挡住，读路径不再查库确认
		// 「历史上有没有写过行」，省一次查询也少一种「locked 却有覆盖」的怪状态。
		for key, allowed := range rolePerms {
			detail.Effective[key] = allowed
		}
		for _, def := range pageAccessDefs {
			detail.Effective[def.Key] = true
			detail.Pages = append(detail.Pages, PageAccessView{
				Key: def.Key, Label: def.Label, Path: def.Path, Allowed: true,
			})
		}
		return detail, nil
	}
	var overrides []model.UserPermission
	if err := s.DB.Where("user_id = ?", target.ID).Find(&overrides).Error; err != nil {
		return nil, ErrFromDB(err, "读取个人覆盖失败")
	}
	for _, override := range overrides {
		key := strings.TrimSpace(override.Permission)
		if _, ok := permissionIndex[key]; !ok && !isPageAccessKey(key) {
			continue // 目录与页面之外的脏行不进回包（与 PermissionsForUser 同口径）
		}
		detail.Overrides[key] = override.Allowed
	}
	// effective = 角色列逐格叠覆盖：角色列是完整形状，遍历它保证回包里
	// 每个目录键都有布尔，前端不必补「缺键当 false」。
	for key, allowed := range rolePerms {
		if overridden, ok := detail.Overrides[key]; ok {
			allowed = overridden
		}
		detail.Effective[key] = allowed
	}
	// 页面键：覆盖行优先，没行的默认开放（与 fillPageAccessDefaults 同一条口径）。
	for _, def := range pageAccessDefs {
		allowed := true
		if overridden, ok := detail.Overrides[def.Key]; ok {
			allowed = overridden
		}
		detail.Effective[def.Key] = allowed
		detail.Pages = append(detail.Pages, PageAccessView{
			Key: def.Key, Label: def.Label, Path: def.Path, Allowed: allowed,
		})
	}
	detail.OverrideCount = len(detail.Overrides)
	return detail, nil
}

// SetUserPermissions 按「目标矩阵」整体保存某人的个人覆盖（permissions.manage）。
//
// 差集基准是角色生效列（userPermissionDiff）：目标 == 角色列 → 删覆盖行；
// ≠ → upsert true/false；目录外键忽略。抽屉提交的是完整矩阵，差集写法让
// 「批量保存」天然幂等：同一份矩阵提交 N 次，覆盖表收敛到同一状态。
//
// locked（目标 role 恰为 admin）→ 409「超管列只读」：能改超管的个人权限
// 等于能收放超管的全部能力，这格的闸门应该和「改超管本人」同级 ——
// 超管列因此只读，想调就调角色（降成 maintainer 再开格）。
//
// upserts 用 ON CONFLICT DO UPDATE 而不是先查后插：两个 admin 同时保存
// 同一个人时唯一键 (user_id, permission) 会撞，后写的赢；写删两组在
// 同一事务里，半状态（写了新的、没删旧的）不会出现。
//
// 审计只记摘要不抄全表：detail 有 500 字上限，28 格的矩阵会把
// 「改了几格、开几关几」这条真正要看的信息挤掉（与 describeSettings
// 只列前 5 个域名是同一条纪律）。
func (s *Service) SetUserPermissions(actor *model.User, userID string, target map[string]bool) (*UserPermissionsDetail, error) {
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return nil, err
	}
	user, err := s.loadPermissionTarget(userID)
	if err != nil {
		return nil, err
	}
	if user.Role == model.RoleAdmin {
		return nil, Conflict("超管列只读")
	}
	// 差集基准：角色生效列 + 页面键默认值。页面键不在角色列里（默认开放），
	// 不补默认的话「目标 false」会撞上基准缺省的 false 被当成相等——关掉页面
	// 变成「删一个不存在的行」，覆盖永远写不进去（实测踩过）。
	rolePerms := s.PermissionsForRole(string(user.Role))
	diffBase := make(map[string]bool, len(rolePerms)+len(pageAccessDefs))
	for key, allowed := range rolePerms {
		diffBase[key] = allowed
	}
	fillPageAccessDefaults(diffBase)
	upserts, deletes := userPermissionDiff(diffBase, target)

	now := time.Now().UTC()
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		for key, allowed := range upserts {
			row := &model.UserPermission{
				UserID:     user.ID,
				Permission: key,
				Allowed:    allowed,
				UpdatedAt:  now,
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "user_id"}, {Name: "permission"}},
				DoUpdates: clause.AssignmentColumns([]string{"allowed", "updated_at"}),
			}).Create(row).Error; err != nil {
				return err
			}
		}
		if len(deletes) > 0 {
			if err := tx.Where("user_id = ? AND permission IN ?", user.ID, deletes).
				Delete(&model.UserPermission{}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, ErrFromDB(err, "保存个人权限覆盖失败")
	}

	enabled, disabled := 0, 0
	for _, allowed := range upserts {
		if allowed {
			enabled++
			continue
		}
		disabled++
	}
	s.RecordAudit(actor, "user_permissions.set", "user", user.ID,
		fmt.Sprintf("设置个人覆盖（%s）：写入 %d 格（开 %d / 关 %d），回收 %d 格",
			user.Username, len(upserts), enabled, disabled, len(deletes)))
	return s.userPermissionsDetail(user)
}

// ResetUserPermissions 清掉某人的全部覆盖行、回到角色生效列（permissions.manage）。
//
// 与「提交一份等于角色列的矩阵」的 SetUserPermissions 等价，但审计语义
// 更直白：一条「重置」记录，而不是「写入 0 格、回收 N 格」（与
// BulkSetRolePermissions / ResetRolePermissions 的关系同款）。
func (s *Service) ResetUserPermissions(actor *model.User, userID string) (*UserPermissionsDetail, error) {
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return nil, err
	}
	user, err := s.loadPermissionTarget(userID)
	if err != nil {
		return nil, err
	}
	if user.Role == model.RoleAdmin {
		return nil, Conflict("超管列只读")
	}
	result := s.DB.Where("user_id = ?", user.ID).Delete(&model.UserPermission{})
	if result.Error != nil {
		return nil, ErrFromDB(result.Error, "重置个人权限失败")
	}
	s.RecordAudit(actor, "user_permissions.reset", "user", user.ID,
		fmt.Sprintf("重置个人覆盖（%s）：回收 %d 行，回到角色生效列", user.Username, result.RowsAffected))
	return s.userPermissionsDetail(user)
}

// ---------------------------------------------------------------------------
// 页面级开放：page.* 合成键，同表同差集，默认开放、按人关死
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
	{Key: "page.admins", Label: "管理员页", Path: "/admin/admins"},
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

// diffablePermissionKeys 目录键 + 页面键：userPermissionDiff 的遍历清单。
// 页面键不在目录里（不是能力格），但差集规则完全同构，并进同一清单。
func diffablePermissionKeys() []string {
	keys := make([]string, 0, len(permissionCatalog)+len(pageAccessDefs))
	for _, info := range permissionCatalog {
		keys = append(keys, info.Key)
	}
	for _, def := range pageAccessDefs {
		keys = append(keys, def.Key)
	}
	return keys
}

// PageAccessView 抽屉「页面开放」块的一行。
type PageAccessView struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Path    string `json:"path"`
	Allowed bool   `json:"allowed"`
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

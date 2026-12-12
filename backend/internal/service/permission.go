package service

import (
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「角色 × 权限」矩阵与能力闸门的唯一事实来源。
//
// 设计取舍：默认矩阵写在代码里，数据库只存「被改过的格子」（model.RolePermission）。
// 理由：
//   - 不把全矩阵抄进库，升级新增权限键时旧库不会「少一行 → 权限忽然消失」，
//     新键的默认值跟着代码走，运营不需要为每次发版跑数据迁移；
//   - 只存覆盖，审计里能直接看出「谁改过哪一格」，而不是每次全量落库；
//   - 读的时候按 key 合并覆盖，覆盖里出现已下线 / 手写错的键直接忽略 ——
//     否则一个脏 key 会永远躺在 map 里，HasPermission 还能查到 true。
//
// 权限键（catalog）是前后端共同契约：后台权限页、GET /api/me/permissions、
// 各路闸门都只认这里的 key。新增能力必须同时在这里登记中文名与分组，
// 否则前端权限页会出现一行空名字，后端还会把没登记的能力当成「不存在」拒绝。

const (
	// PermBackupRead 允许下载整库 / 定向备份快照。
	PermBackupRead = "backup.read"
	// PermBackupRestore 允许从备份合并恢复（危险：会写库、发通知）。
	PermBackupRestore = "backup.restore"
	// PermAuditRead 允许查看审计流水与汇总。
	PermAuditRead = "audit.read"
	// PermAuditExport 允许导出审计 CSV。
	PermAuditExport = "audit.export"
	// PermFeedbackManage 允许查看反馈详情与推进反馈状态。
	PermFeedbackManage = "feedback.manage"
	// PermAppealsManage 允许处置申诉 / 批量通过 / 批量撤销判罚。
	PermAppealsManage = "appeals.manage"
	// PermUsersManage 允许后台用户管理与批量删除用户。
	PermUsersManage = "users.manage"
	// PermTeamsManage 允许后台战队管理与批量删除战队。
	PermTeamsManage = "teams.manage"
	// PermTournamentsManage 允许后台赛事管理（含报名记录）与批量删除。
	PermTournamentsManage = "tournaments.manage"
	// PermNewsManage 允许资讯的增删改与批量删除。
	PermNewsManage = "news.manage"
	// PermChatManage 允许聊天治理（撤回 / 禁言 / 拦截词）。
	PermChatManage = "chat.manage"
	// PermAnalyticsRead 允许查看站点分析看板。
	PermAnalyticsRead = "analytics.read"
	// PermThemeManage 允许改站点外观：EVO 域名与皮肤 / 主题。
	//
	// 域名与皮肤是「玩家看到什么」的外观权限，不该和站点通用设置（SMTP、
	// 第三方对接这类会影响整站行为的配置）共用一格 —— 换肤的运营不必同时拿到
	// 「改邮件服务器」的能力，反之亦然。
	PermThemeManage = "theme.manage"
	// PermSettingsManage 允许改站点通用设置（后续的站点级配置）。
	//
	// 目前只保留键位与默认矩阵，EVO 域名 / 锁定已迁到 theme.manage；
	// 留给后续「通用设置」——不再把外观与站点行为绑在同一格里。
	PermSettingsManage = "settings.manage"
	// PermPermissionsManage 允许改角色权限矩阵本身。
	PermPermissionsManage = "permissions.manage"
)

// permissionCatalogGroups 是后台权限页的分组顺序（先备份这类危险动作）。
//
// 分组只影响展示：判定一律按 key，所以分组写错最多是界面难看，不会越权。
const (
	permissionGroupBackup    = "备份"
	permissionGroupAudit     = "审计"
	permissionGroupCommunity = "社区治理"
	permissionGroupOps       = "运营"
	permissionGroupSite      = "站点"
)

// PermissionInfo 是一条权限的元数据：前端权限页按 group 分组、按 label 显示。
//
// Key 用 "资源.动作" 的扁平常量而不是嵌套结构：它要出现在 JWT 之外的
// 每一次判定、权限页的每一行、审计文案里，扁平字符串最省心。
type PermissionInfo struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Group string `json:"group"`
}

// permissionCatalog 是全部权限键的权威清单（顺序即后台权限页的展示顺序）。
//
// 顺序有意按「危险程度 / 使用频率」排：备份恢复、审计导出这类
// 一次性危险动作放前面，日常的赛事 / 资讯管理放后面。
var permissionCatalog = []PermissionInfo{
	{Key: PermBackupRead, Label: "备份下载", Group: permissionGroupBackup},
	{Key: PermBackupRestore, Label: "备份恢复", Group: permissionGroupBackup},
	{Key: PermAuditRead, Label: "审计查看", Group: permissionGroupAudit},
	{Key: PermAuditExport, Label: "审计导出", Group: permissionGroupAudit},
	{Key: PermFeedbackManage, Label: "反馈处置", Group: permissionGroupCommunity},
	{Key: PermAppealsManage, Label: "申诉处置", Group: permissionGroupCommunity},
	{Key: PermUsersManage, Label: "用户管理", Group: permissionGroupOps},
	{Key: PermTeamsManage, Label: "战队管理", Group: permissionGroupOps},
	{Key: PermTournamentsManage, Label: "赛事管理", Group: permissionGroupOps},
	{Key: PermNewsManage, Label: "资讯管理", Group: permissionGroupOps},
	{Key: PermChatManage, Label: "聊天治理", Group: permissionGroupCommunity},
	{Key: PermAnalyticsRead, Label: "站点分析", Group: permissionGroupSite},
	{Key: PermThemeManage, Label: "域名与主题", Group: permissionGroupSite},
	{Key: PermSettingsManage, Label: "站点设置", Group: permissionGroupSite},
	{Key: PermPermissionsManage, Label: "权限管理", Group: permissionGroupSite},
}

// permissionIndex 是 key → 目录项，用于「这个键是否存在」与审计文案。
// 目录只有十几项，用 map 换掉每次线性查找；启动时构建一次，之后只读。
var permissionIndex = func() map[string]PermissionInfo {
	index := make(map[string]PermissionInfo, len(permissionCatalog))
	for _, info := range permissionCatalog {
		index[info.Key] = info
	}
	return index
}()

// maintainerPermissions 是管理维护员默认拿到的能力。
//
// 有意排除的六项：备份下载 / 备份恢复 / 审计导出 / 站点设置 / 域名与主题 / 权限管理。
// 它们要么一次动作就能把整库带走（备份），要么能改「谁有什么能力」
// （权限管理、站点设置里的外部对接），要么能改「玩家看到什么」
// （域名与主题），超出「维护日常内容」的职责边界。
var maintainerPermissions = []string{
	PermUsersManage,
	PermTeamsManage,
	PermTournamentsManage,
	PermNewsManage,
	PermChatManage,
	PermAnalyticsRead,
	PermFeedbackManage,
	PermAppealsManage,
	PermAuditRead,
}

// PermissionCatalog 返回全部权限键的副本。
//
// 返回副本而不是全局切片：调用方是 handler 的序列化与前台展示，
// 一旦有调用方 sort / append 到全局目录上，别的请求看到的就是被改过的契约。
func PermissionCatalog() []PermissionInfo {
	out := make([]PermissionInfo, len(permissionCatalog))
	copy(out, permissionCatalog)
	return out
}

// defaultPermissionsForRole 构造某角色的默认矩阵（每次都是新 map）。
//
// 先把目录里每个键都写成 false，再按角色打开：这样返回的 map 永远是
// 「5 角色 × 全部键」的完整形状，权限页可以直接按 key 取布尔，
// 不用在前端补「没有这一行就当 false」；也避免调用方拿到稀疏表后
// 误把「缺键」当成「没这个能力」和「没这个权限键」两种情况混在一起。
func defaultPermissionsForRole(role string) map[string]bool {
	out := make(map[string]bool, len(permissionCatalog))
	for _, info := range permissionCatalog {
		out[info.Key] = false
	}
	switch role {
	case string(model.RoleAdmin):
		for _, info := range permissionCatalog {
			out[info.Key] = true
		}
	case string(model.RoleMaintainer):
		for _, key := range maintainerPermissions {
			out[key] = true
		}
	case string(model.RoleOrganizer):
		// 主播 / 爱好者只能维护自己提交的赛事，并看站点分析：
		// 其余能力（用户、资讯、备份、设置）一律不放开。
		out[PermTournamentsManage] = true
		out[PermAnalyticsRead] = true
	}
	return out
}

// DefaultRolePermissions 返回「数据库没有覆盖时」的完整默认矩阵。
//
// 五个角色 × 全部键，缺的键就是 false：返回完整矩阵而不是稀疏表，
// 后台权限页可以直接渲染，不用在前端补「没有这一行就当 false」。
func DefaultRolePermissions() map[string]map[string]bool {
	defaults := make(map[string]map[string]bool, len(model.Roles()))
	for _, role := range model.Roles() {
		defaults[string(role)] = defaultPermissionsForRole(string(role))
	}
	return defaults
}

// applyRoleOverrides 把数据库里的显式覆盖合并进 base（原地修改）。
//
// 不在目录里的键直接跳过：那是「已下线的旧权限」或手写错的 key，
// 合并进去只会让 map 里多一条永远查不到、也永远清不掉的脏数据。
func applyRoleOverrides(base map[string]bool, overrides []model.RolePermission) {
	for _, override := range overrides {
		key := strings.TrimSpace(override.Permission)
		if _, ok := permissionIndex[key]; !ok {
			continue
		}
		base[key] = override.Allowed
	}
}

// ---------------------------------------------------------------------------
// 进程内缓存：30s TTL，写路径主动清
// ---------------------------------------------------------------------------

// rolePermissionCacheTTL 是「覆盖写完之后，别的请求最多多久看到旧矩阵」。
//
// 为什么是 30s：后台一次页面渲染会问好几次权限（按钮显隐、接口闸门），
// 全都回查 DB 太浪费；而 30s 远小于「改权限 → 通知对方刷新后台」的人工节奏，
// 同进程的改写在 SetRolePermission 里立即清缓存，所以本实例是强一致的。
const rolePermissionCacheTTL = 30 * time.Second

type rolePermissionCacheEntry struct {
	permissions map[string]bool
	expires     time.Time
}

// rolePermissionCacheStore 是「角色 → 最终矩阵」的进程内缓存。
//
// 为什么不用 Service.Cache（Redis 那两层）：这是只有 5 个 key 的极热小对象，
// 放进 Redis 等于把每次按钮显隐判定变成一次网络往返；而它的正确性来源
// 是数据库里那几行覆盖，30s 的进程内 TTL 已经足够短。
//
// 注意 DB 查询失败时不写缓存：把「默认矩阵」缓存 30s 会让一次抖动变成
// 30s 的错误放行 / 误拒。权限是安全闸门，宁可每次回查。
type rolePermissionCacheStore struct {
	mu      sync.Mutex
	entries map[string]rolePermissionCacheEntry
}

var rolePermissionCache = &rolePermissionCacheStore{
	entries: make(map[string]rolePermissionCacheEntry),
}

func (c *rolePermissionCacheStore) get(role string, now time.Time) (map[string]bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[role]
	if !ok {
		return nil, false
	}
	if !now.Before(entry.expires) {
		delete(c.entries, role)
		return nil, false
	}
	return clonePermissions(entry.permissions), true
}

func (c *rolePermissionCacheStore) put(role string, permissions map[string]bool, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries[role] = rolePermissionCacheEntry{
		permissions: clonePermissions(permissions),
		expires:     now.Add(rolePermissionCacheTTL),
	}
}

// drop 清掉指定角色的缓存；不带参数表示全清（测试与「改矩阵」兜底用）。
func (c *rolePermissionCacheStore) drop(roles ...string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(roles) == 0 {
		c.entries = make(map[string]rolePermissionCacheEntry)
		return
	}
	for _, role := range roles {
		delete(c.entries, role)
	}
}

// clonePermissions 复制一份矩阵，避免缓存里的 map 被调用方原地改写。
func clonePermissions(permissions map[string]bool) map[string]bool {
	out := make(map[string]bool, len(permissionCatalog))
	for key, allowed := range permissions {
		out[key] = allowed
	}
	return out
}

// resetRolePermissionCache 清空缓存（仅供包内测试使用）。
//
// 生产代码不需要它：写路径按角色精确失效，读路径靠 TTL 兜底。
func resetRolePermissionCache() {
	rolePermissionCache.drop()
}

// ---------------------------------------------------------------------------
// 读取：默认矩阵 + 覆盖
// ---------------------------------------------------------------------------

// PermissionsForRole 返回某角色的最终矩阵（默认 + role_permissions 覆盖）。
//
// role 先做小写 / 去空白归一：JWT 与数据库里存的都是小写枚举，
// 但内部脚本 / 手写 curl 传 "Admin" 时不该得到「全部 false」这种惊吓。
//
// 未知角色返回「全部 false」而不是空 map：形状统一，调用方不必判 nil；
// HasPermission 对未知角色自然查不到任何 true。
func (s *Service) PermissionsForRole(role string) map[string]bool {
	role = strings.ToLower(strings.TrimSpace(role))
	permissions := defaultPermissionsForRole(role)
	if !model.Role(role).Valid() {
		return permissions
	}
	if cached, ok := rolePermissionCache.get(role, time.Now()); ok {
		return cached
	}
	if s == nil || s.DB == nil {
		return permissions
	}
	var overrides []model.RolePermission
	if err := s.DB.Where("role = ?", role).Find(&overrides).Error; err != nil {
		log.Printf("permissions: 读取角色 %s 的覆盖失败: %v", role, err)
		return permissions
	}
	applyRoleOverrides(permissions, overrides)
	rolePermissionCache.put(role, permissions, time.Now())
	return permissions
}

// HasPermission 判断某角色是否拥有某个权限键。
//
// 空 key 直接 false：宁可拒绝，也不要把「没传参数」当成「不限制」。
func (s *Service) HasPermission(role, key string) bool {
	key = strings.TrimSpace(key)
	if key == "" {
		return false
	}
	return s.PermissionsForRole(role)[key]
}

// RequirePermission 是统一的能力闸门：没有权限一律 403「没有该操作权限」。
//
// 为什么固定在服务层再兜一道：路由层已经挂了 authRequired + adminOnly，
// 但内部脚本、后台定时任务也会直接调 Service；闸门放在这里，
// 「忘了在 handler 里判断」不会再变成一次越权调用。
func (s *Service) RequirePermission(role, key string) error {
	if strings.TrimSpace(role) == "" {
		return Unauthorized("请先登录")
	}
	if !s.HasPermission(role, key) {
		return Forbidden("没有该操作权限")
	}
	return nil
}

// PermissionKeysForRole 返回某角色实际拥有的权限键（按目录顺序）。
//
// 返回空切片而不是 nil：GET /api/me/permissions 对普通玩家必须序列化成
// {"permissions":[]}，而 nil 会被 encoding/json 写成 null，前端 for...of 会炸。
func (s *Service) PermissionKeysForRole(role string) []string {
	permissions := s.PermissionsForRole(role)
	keys := make([]string, 0, len(permissions))
	for _, info := range permissionCatalog {
		if permissions[info.Key] {
			keys = append(keys, info.Key)
		}
	}
	return keys
}

// PermissionMatrix 返回完整矩阵：五个角色 × 全部键的最终布尔（含覆盖）。
//
// 逐角色走 PermissionsForRole，因此和 GET /api/me/permissions、
// 各处闸门读的是同一份数据；不会出现「矩阵页显示 true、按钮却是灰的」。
func (s *Service) PermissionMatrix() map[string]map[string]bool {
	matrix := make(map[string]map[string]bool, len(model.Roles()))
	for _, role := range model.Roles() {
		matrix[string(role)] = s.PermissionsForRole(string(role))
	}
	return matrix
}

// BulkManagePermission 返回「批量删除某资源」所需的权限键。
//
// 报名（registrations）没有独立键：报名是赛事流程的一部分
// （报名 / 签到 / 房间码都在赛事域），落到 tournaments.manage，
// 而不是给它硬造一个 catalog 里不存在的键。
//
// 返回 false 表示资源名非法：调用方跳过闸门，让服务层回它那句
// 「resource 只能是 users / ...」的 400，而不是把参数错误变成 403。
func BulkManagePermission(resource string) (string, bool) {
	normalized, err := normalizeBulkResource(resource)
	if err != nil {
		return "", false
	}
	switch normalized {
	case BulkResourceUsers:
		return PermUsersManage, true
	case BulkResourceTeams:
		return PermTeamsManage, true
	case BulkResourceTournaments, BulkResourceRegistrations:
		return PermTournamentsManage, true
	case BulkResourceNews:
		return PermNewsManage, true
	case BulkResourceFeedback:
		return PermFeedbackManage, true
	default:
		return "", false
	}
}

// ---------------------------------------------------------------------------
// 写入：改一格权限
// ---------------------------------------------------------------------------

// SetRolePermission 修改某角色的某一格权限（UPSERT 覆盖）。
//
// 权限：要 permissions.manage —— 这是「谁能改谁能做什么」的元权限，
// 默认只有 admin 有；让 maintainer 也能改权限，等于让它给自己提权。
//
// 参数校验全部在写库之前：角色必须是五个枚举之一、键必须在 catalog 里。
// 不校验这两条会让后台存进「role=admmin」「permission=backup.readd」这种
// 永远不生效的脏行，而运营会以为「已经改好了」。
//
// UPSERT 而不是先查后插：两个 admin 同时点同一格时，先查后插会唯一键冲突；
// 一条 ON CONFLICT DO UPDATE 让「后点的赢」，不会把第二个人卡在 500。
//
// 写审计 + 清缓存：审计记录「谁把谁的哪一格改成了什么」，
// 清缓存保证本实例的下一次判定立刻读到新值（多实例最多等一个 TTL）。
func (s *Service) SetRolePermission(actor *model.User, role, key string, allowed bool) error {
	if err := s.RequirePermission(roleString(actor), PermPermissionsManage); err != nil {
		return err
	}
	role = strings.ToLower(strings.TrimSpace(role))
	if !model.Role(role).Valid() {
		return BadRequest("角色只能是 admin / maintainer / organizer / captain / player")
	}
	key = strings.TrimSpace(key)
	info, ok := permissionIndex[key]
	if !ok {
		return BadRequest("权限键不存在：%s", key)
	}
	if s.DB == nil {
		return databaseUnavailable()
	}

	now := time.Now().UTC()
	row := &model.RolePermission{
		Role:       role,
		Permission: key,
		Allowed:    allowed,
		UpdatedBy:  actor.ID,
		UpdatedAt:  now,
	}
	if err := s.DB.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "role"}, {Name: "permission"}},
		DoUpdates: clause.AssignmentColumns([]string{"allowed", "updated_by", "updated_at"}),
	}).Create(row).Error; err != nil {
		return ErrFromDB(err, "保存角色权限失败")
	}

	rolePermissionCache.drop(role)
	// 只清当前角色：其它角色的缓存不受影响，改一格不会让整站权限页重新查库。
	verdict := "禁止"
	if allowed {
		verdict = "允许"
	}
	s.RecordAudit(actor, "permission.update", "role_permission", role+":"+key,
		fmt.Sprintf("角色 %s 的「%s」改为%s", model.Role(role).Label(), info.Label, verdict))
	return nil
}

// databaseUnavailable 是「没接数据库」时的统一错误。
//
// 单测里 Service 常常不接 DB；显式 503 比 nil pointer panic 更容易定位，
// 也让「先校验参数、后碰数据库」的顺序在测试里可以被断言。
func databaseUnavailable() *AppError {
	return E(503, "db_unavailable", "数据库不可用，请稍后重试")
}

// roleString 取用户的角色字符串；nil 用户返回空串（闸门会按 401 处理）。
func roleString(user *model.User) string {
	if user == nil {
		return ""
	}
	return string(user.Role)
}

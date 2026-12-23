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
// 角色不再只有五个内置枚举：roles 表里的自建角色（见 role_admin.go）也进矩阵，
// 默认值继承它的 base（五级内置之一）。权限键（catalog）仍是前后端共同契约：
// 后台权限页、GET /api/me/permissions、各路闸门都只认这里的 key。

const (
	// PermBackupRead 允许下载整库 / 定向备份快照。
	PermBackupRead = "backup.read"
	// PermBackupRestore 允许从备份合并恢复（危险：会写库、发通知）。
	PermBackupRestore = "backup.restore"
	// PermUpdateManage 允许在后台「版本更新」页检查版本 / 触发更新 / 读回滚状态
	// （/api/admin/update/{check,apply,status} 三接口共用这一把键）。
	//
	// 为什么单独一把键、且默认值完全跟随 backup.read（契约 AUTO_UPDATE_CONTRACT.md
	// §14.1.3）：「下载整库备份」与「换掉整站镜像」是同一个爆炸半径——两者都能
	// 一次把站点搬走。所以爆炸半径相同的键给同一批角色：超管恒持有（defaultPermissionsForRole
	// 对 admin 遍历整张目录），其余角色跟着矩阵里 backup.read 那一格走；
	// 维护员两把都没有（见 maintainerPermissions 的有意排除清单）。
	//
	// P30 波次刚上这条链路时，三接口只挂 admin 组门槛（契约 §8「v1 不新增权限键」）；
	// P30b 补上这一键，把「能不能看 / 能不能按」从「是 staff」收紧成「有这把键」。
	PermUpdateManage = "update.manage"
	// PermAuditRead 允许查看审计流水与汇总。
	PermAuditRead = "audit.read"
	// PermAuditExport 允许导出审计 CSV。
	PermAuditExport = "audit.export"
	// PermRegistrationsManage 允许在后台管理报名记录（审核 / 递补 / 移出 / 恢复）。
	PermRegistrationsManage = "registrations.manage"
	// PermUsersPassword 允许给用户重置 / 修改登录密码。
	//
	// 它和 users.manage 分开：改密码是「拿到这个账号」的能力，
	// 批量删用户 / 建账号是管理能力；两者合在一格里，运营调一次密码就顺带拿到删号权。
	PermUsersPassword = "users.password"
	// PermUsersManage 是旧版粗粒度用户管理键，保留为别名（见 permissionAliases）。
	PermUsersManage = "users.manage"
	// PermTeamsMembers 允许在后台直接增删战队成员 / 调整队内角色。
	PermTeamsMembers = "teams.members"
	// PermTeamsManage 是旧版粗粒度战队管理键，保留为别名。
	PermTeamsManage = "teams.manage"
	// PermTournamentsCreate 允许创建赛事（含复刻）。
	PermTournamentsCreate = "tournaments.create"
	// PermTournamentsUpdate 允许编辑赛事（状态 / 参赛门槛 / 局数 / 计分参数）。
	PermTournamentsUpdate = "tournaments.update"
	// PermTournamentsDelete 允许硬删除赛事。
	PermTournamentsDelete = "tournaments.delete"
	// PermTournamentsManage 是旧版粗粒度赛事管理键，保留为别名。
	PermTournamentsManage = "tournaments.manage"
	// PermCaptainTournamentsCreate 允许战队队长申办赛事（波 P7）：
	// 只开娱乐模式与竞技场两种 mode，来源固定社区赛，见 CreateOrganizerTournament。
	// 队长身份自动授予（applyCaptainGrants），不靠角色矩阵发牌。
	PermCaptainTournamentsCreate = "captain.tournaments.create"
	// PermCaptainTournamentsManage 允许队长管理自己名下的赛事：队伍进出、
	// 报名审核、房间码等组织者工作台操作，闸门同 /api/organizer/*。
	PermCaptainTournamentsManage = "captain.tournaments.manage"
	// PermEloManage 允许导入 Overstat 赛果、绑定选手账号、手动改 ELO。
	PermEloManage          = "elo.manage"
	// PermEPManage 是 EP 赛事通行证管理面的闸门：结算 / 统计 / 删除 / 后台页。
	// EP 与商城分两把钥匙：结算管账本，履约管发货与兑换码，爆炸半径不同。
	// 波 P31 起走权限矩阵（admin 默认全 true、矩阵页可逐角色逐人发放），
	// EVO 时代的 EP_MANAGER_IDS / SHOP_MANAGER_IDS env 白名单整套退役。
	PermEPManage = "ep.manage"
	// PermShopManage 是商城管理面（目录 / 订单 / 履约）的闸门，与 EP 分开授权。
	PermShopManage = "shop.manage"
	PermApplicationsReview = "applications.review"
	// PermNewsPublish 允许发布 / 下架资讯（含草稿流转）。
	PermNewsPublish = "news.publish"
	// PermNewsManage 是旧版粗粒度资讯管理键，保留为别名。
	PermNewsManage = "news.manage"
	// PermAnnouncementsManage 允许后台公告的创建 / 编辑 / 发布 / 下架 / 删除。
	PermAnnouncementsManage = "announcements.manage"
	// PermCasualVotesManage 是「娱乐赛投票管理」（波 P8）：后台反馈页看票 / 删票的闸，
	// 与前台投票页的登录闸分开——投不投票跟登录走，管不管票跟这把键走。
	// 键名全小写（权限键契约）；波 P8 刚上时写的是 casualVotes.manage，旧覆盖走别名展开。
	PermCasualVotesManage = "casualvotes.manage"
	// PermFeedbackRead 允许查看反馈详情（只读）。
	PermFeedbackRead = "feedback.read"
	// PermFeedbackManage 允许推进反馈状态（处置）。
	PermFeedbackManage = "feedback.manage"
	// PermAppealsRead 允许查看申诉详情（只读）。
	PermAppealsRead = "appeals.read"
	// PermAppealsReview 允许复核 / 通过 / 驳回单条申诉。
	PermAppealsReview = "appeals.review"
	// PermAppealsManage 是旧版粗粒度申诉处置键，保留为别名（含批量撤销判罚）。
	PermAppealsManage = "appeals.manage"
	// PermRolesManage 允许新建 / 改名 / 删除自建角色（不改矩阵）。
	PermRolesManage = "roles.manage"
	// PermAnalyticsRead 允许查看站点分析看板。
	PermAnalyticsRead = "analytics.read"
	// PermSettingsManage 允许改站点通用设置（站点级配置）。
	PermSettingsManage = "settings.manage"
	// PermThemeManage 是「设计设置」的闸门：默认主题 / 屏蔽主题 / EVO 分站域名。
	// 维护员默认拿不到（见 maintainerPermissions 的有意排除清单），只有超管与
	// 矩阵里单独勾过的角色能改 —— 主题决定全站玩家看到什么门面。
	PermThemeManage = "theme.manage"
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
// 旧版粗粒度键（tournaments.manage / users.manage ...）仍然留在这里：
// 它们是别名，线上已经写进 role_permissions 的覆盖不能因为改键名而失效。
// 别名的展开规则见 permissionAliases —— 打开旧键等于打开整族细分键。
var permissionCatalog = []PermissionInfo{
	{Key: PermBackupRead, Label: "备份下载", Group: permissionGroupBackup},
	{Key: PermBackupRestore, Label: "备份恢复", Group: permissionGroupBackup},
	// 版本更新紧跟备份两键：后端目录按「危险动作」聚类，它的爆炸半径与备份同级
	// （契约 §14.1.3）。注意它落在权限页的「备份」组、而侧栏 nav 落在「系统」组——
	// 两处是各自独立的分组，各跟随自己的邻居，不必强行对齐。
	{Key: PermUpdateManage, Label: "版本更新", Group: permissionGroupBackup},
	{Key: PermAuditRead, Label: "审计查看", Group: permissionGroupAudit},
	{Key: PermAuditExport, Label: "审计导出", Group: permissionGroupAudit},
	// 社区治理：反馈 / 申诉。
	{Key: PermFeedbackRead, Label: "查看反馈", Group: permissionGroupCommunity},
	{Key: PermFeedbackManage, Label: "反馈处置", Group: permissionGroupCommunity},
	{Key: PermAppealsRead, Label: "查看申诉", Group: permissionGroupCommunity},
	{Key: PermAppealsReview, Label: "申诉复核", Group: permissionGroupCommunity},
	{Key: PermAppealsManage, Label: "申诉处置（旧版）", Group: permissionGroupCommunity},
	// 运营：用户 / 战队 / 赛事 / 报名 / 资讯。
	{Key: PermUsersPassword, Label: "修改用户密码", Group: permissionGroupOps},
	{Key: PermUsersManage, Label: "用户管理（旧版）", Group: permissionGroupOps},
	{Key: PermTeamsMembers, Label: "战队成员管理", Group: permissionGroupOps},
	{Key: PermTeamsManage, Label: "战队管理（旧版）", Group: permissionGroupOps},
	{Key: PermTournamentsCreate, Label: "创建赛事", Group: permissionGroupOps},
	{Key: PermTournamentsUpdate, Label: "编辑赛事", Group: permissionGroupOps},
	{Key: PermTournamentsDelete, Label: "删除赛事", Group: permissionGroupOps},
	{Key: PermTournamentsManage, Label: "赛事管理（旧版）", Group: permissionGroupOps},
	{Key: PermCaptainTournamentsCreate, Label: "申办赛事（队长）", Group: permissionGroupOps},
	{Key: PermCaptainTournamentsManage, Label: "管理我的赛事（队长）", Group: permissionGroupOps},
	{Key: PermRegistrationsManage, Label: "报名管理", Group: permissionGroupOps},
	{Key: PermApplicationsReview, Label: "办赛申请审核", Group: permissionGroupCommunity},
	{Key: PermEloManage, Label: "ELO 和赛果导入", Group: permissionGroupOps},
	{Key: PermEPManage, Label: "EP 结算管理", Group: permissionGroupOps},
	{Key: PermShopManage, Label: "商城管理", Group: permissionGroupOps},
	{Key: PermNewsPublish, Label: "发布资讯", Group: permissionGroupOps},
	{Key: PermNewsManage, Label: "资讯管理（旧版）", Group: permissionGroupOps},
	{Key: PermAnnouncementsManage, Label: "公告管理", Group: permissionGroupOps},
	{Key: PermCasualVotesManage, Label: "娱乐赛投票管理", Group: permissionGroupCommunity},
	// 站点级元权限：谁能改「谁有什么能力」、谁能改站点行为、谁能换皮。
	// 放最后：这些是低频的「配置权限」，日常运营不该先看到它们。
	{Key: PermRolesManage, Label: "角色管理", Group: permissionGroupSite},
	{Key: PermPermissionsManage, Label: "权限管理", Group: permissionGroupSite},
	{Key: PermThemeManage, Label: "主题设置", Group: permissionGroupSite},
	{Key: PermSettingsManage, Label: "站点设置", Group: permissionGroupSite},
	{Key: PermAnalyticsRead, Label: "站点分析", Group: permissionGroupSite},
}

// permissionIndex 是 key → 目录项，用于「这个键是否存在」与审计文案。
// 目录只有几十项，用 map 换掉每次线性查找；启动时构建一次，之后只读。
var permissionIndex = func() map[string]PermissionInfo {
	index := make(map[string]PermissionInfo, len(permissionCatalog))
	for _, info := range permissionCatalog {
		index[info.Key] = info
	}
	return index
}()

// permissionAlias 是一条「旧粗粒度键 → 新细分键」的展开关系。
//
// 为什么保留旧键：线上 role_permissions 已经按旧键写过覆盖（例如某个角色被
// 单独打开过 tournaments.manage）。升级时既不能删掉这些行，也不能让它们失效——
// 所以它们继续留在 catalog / permissionIndex，并在这里展开成整族细分键。
//
// 只做单向展开，不做反向回收：
//   - 旧键是别名，不是新的真相来源。置 false 只关掉「还按旧键判定的老闸门」，
//     不会把已经给出的细分能力收回去 —— 要收能力请逐格关新键；
//   - 反向展开会把只读能力翻译成写权限（只有一个 feedback.read 的角色
//     会重新拿到 feedback.manage），等于细分之后又漏回一条提权路径。
type permissionAlias struct {
	Legacy   string
	Granular []string
}

// permissionAliases 是全部旧键的展开表；新增细分键时在这里补一条。
var permissionAliases = []permissionAlias{
	{PermTournamentsManage, []string{
		PermTournamentsCreate, PermTournamentsUpdate, PermTournamentsDelete, PermRegistrationsManage,
	}},
	{PermUsersManage, []string{PermUsersPassword}},
	{PermTeamsManage, []string{PermTeamsMembers}},
	{PermNewsManage, []string{PermNewsPublish}},
	// 处置类能力天然包含「看」：给 manage 就等于给 read，但反过来不成立。
	{PermFeedbackManage, []string{PermFeedbackRead}},
	{PermAppealsManage, []string{PermAppealsRead, PermAppealsReview}},
}

// resolvePermissionAliases 把旧键已经给出的能力展开到细分键（原地修改）。
//
// explicit 记录「被 role_permissions 显式改过的键」：显式关掉的细分键
// 不能被旧键的授权强行打开 —— 后台在矩阵里关掉「删除赛事」之后，
// 不能因为同一行还留着旧版 tournaments.manage 就又把它点亮。
// 传 nil 表示没有显式覆盖（默认矩阵）。
//
// 幂等：同一份矩阵跑两次结果一样（展开后旧键仍为 true，细分键仍为 true）。
func resolvePermissionAliases(permissions map[string]bool, explicit map[string]bool) {
	for _, alias := range permissionAliases {
		if !permissions[alias.Legacy] {
			continue
		}
		for _, key := range alias.Granular {
			if explicit[key] {
				continue
			}
			permissions[key] = true
		}
	}
}

// maintainerPermissions 是管理维护员默认拿到的能力。
//
// 有意排除的六项：备份下载 / 备份恢复 / 版本更新 / 审计导出 / 主题 / 站点设置 /
// 权限矩阵 / 角色管理。它们要么一次动作就能把整库带走（备份），要么一次动作就能
// 把整站镜像换掉（版本更新 update.manage——P30b 起跟着备份两键一起排除，同一口径），
// 要么能改「谁有什么能力」（权限矩阵、角色管理），要么能改「玩家看到什么」
// （域名与主题）或整站行为（站点设置），超出「维护日常内容」的职责边界。
//
// 旧版粗粒度键（users.manage / tournaments.manage ...）也显式列出来：
// 它们仍是 BulkManagePermission 与历史 handler 的闸门，维护员此前的批量
// 删除 / 报名处理能力不能因为细分而凭空消失。
var maintainerPermissions = []string{
	PermApplicationsReview,
	PermRegistrationsManage,
	PermUsersPassword,
	PermUsersManage,
	PermTeamsMembers,
	PermTeamsManage,
	PermTournamentsCreate,
	PermTournamentsUpdate,
	PermTournamentsDelete,
	PermTournamentsManage,
	PermEloManage,
	PermNewsPublish,
	PermNewsManage,
	PermAnnouncementsManage,
	PermFeedbackRead,
	PermFeedbackManage,
	PermAppealsRead,
	PermAppealsReview,
	PermAppealsManage,
	PermCasualVotesManage,
	PermAnalyticsRead,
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
// 「全部键」的完整形状，权限页可以直接按 key 取布尔，不用在前端补
// 「没有这一行就当 false」；也避免调用方拿到稀疏表后把「缺键」当成
// 「没这个能力」和「没这个权限键」两种情况混在一起。
//
// 参数必须是五级内置角色：自建角色的默认值在 PermissionsForRole 里
// 按它的 base 取，再把角色自己的覆盖叠上去。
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
		// 主播 / 爱好者只能创建与维护自己提交的赛事，并看站点分析：
		// 注册管理、删除赛事、用户 / 备份 / 设置一律不放开。
		out[PermTournamentsCreate] = true
		out[PermTournamentsUpdate] = true
		out[PermAnalyticsRead] = true
		// 波 P8：主办按投票热度开娱乐赛，投票反馈页对组织者开放。
		out[PermCasualVotesManage] = true
	case string(model.RoleCaptain):
		// 战队队长：带队的真队长在 PermissionsForUser 里被 applyCaptainGrants
		// 现场自动授权；这里给 captain 角色与 base=captain 的自建角色打底，
		// 矩阵页上这一列才不是全灰。
		out[PermCaptainTournamentsCreate] = true
		out[PermCaptainTournamentsManage] = true
		out[PermCasualVotesManage] = true
	}
	// 旧键 → 新键的单向展开：维护员显式打开的旧键（以及线上覆盖）都能生效。
	resolvePermissionAliases(out, nil)
	return out
}

// DefaultRolePermissions 返回「数据库没有覆盖时」五个内置角色的完整默认矩阵。
//
// 五个角色 × 全部键，缺的键就是 false：返回完整矩阵而不是稀疏表，
// 后台权限页可以直接渲染。自建角色不在里面 —— 它们的列由 ListRoles 动态给出。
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
//
// 合并完再跑一次别名展开：覆盖里可能有旧键（线上历史行），
// 它必须能把整族细分键一起打开，否则「升级后旧覆盖看起来还在、能力却没了」；
// 显式关掉的细分键（例如矩阵里取消了 tournaments.delete）不参与展开。
func applyRoleOverrides(base map[string]bool, overrides []model.RolePermission) {
	explicit := make(map[string]bool, len(overrides))
	for _, override := range overrides {
		key := strings.TrimSpace(override.Permission)
		// 目录键 + 页面键都算数：page.* 覆盖行存在同一张表里，
		// 只认目录键的话角色层关掉页面会被当成脏键丢掉。
		if _, ok := permissionIndex[key]; !ok && !isPageAccessKey(key) {
			continue
		}
		base[key] = override.Allowed
		explicit[key] = true
	}
	resolvePermissionAliases(base, explicit)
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
// 为什么不用 Service.Cache（Redis 那两层）：这是每个角色一份的极热小对象，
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
// 角色可以是五个内置角色，也可以是 roles 表的自建角色：
// 自建角色以 base 的默认矩阵为起点，再合并它自己的覆盖。未登记的角色
// （被删掉了 / 手写错的 key）返回「全部 false」而不是空 map：形状统一，
// 调用方不必判 nil；HasPermission 对未知角色自然查不到任何 true。
func (s *Service) PermissionsForRole(role string) map[string]bool {
	role = normalizeRoleKey(role)
	definition, ok := s.roleDefinition(role)
	if !ok {
		unknown := defaultPermissionsForRole("")
		fillPageAccessDefaults(unknown)
		return unknown
	}
	// 先查缓存再构造默认矩阵：权限判定是每个后台请求都要过的热路径，
	// 命中缓存时不该为一个马上被替换的 28 格 map 做一次分配。
	if cached, ok := rolePermissionCache.get(role, time.Now()); ok {
		return cached
	}
	// base 是自建角色继承的内置角色；内置角色的 base 就是它自己。
	base := definition.Base
	if !model.Role(base).Valid() {
		base = string(model.RolePlayer)
	}
	permissions := defaultPermissionsForRole(base)
	if s == nil || s.DB == nil {
		fillPageAccessDefaults(permissions)
		return permissions
	}
	var overrides []model.RolePermission
	if err := s.DB.Where("role = ?", role).Find(&overrides).Error; err != nil {
		log.Printf("permissions: 读取角色 %s 的覆盖失败: %v", role, err)
		fillPageAccessDefaults(permissions)
		return permissions
	}
	applyRoleOverrides(permissions, overrides)
	// 页面键补默认：角色层没写 page.* 行 = 该角色这一页默认开放。
	// 覆盖行（关掉页面）在上面已经叠进来，fill 只补缺的不翻已有的。
	fillPageAccessDefaults(permissions)
	rolePermissionCache.put(role, permissions, time.Now())
	return permissions
}

// HasPermission 判断某角色是否拥有某个权限键。
//
// 空 key 直接 false：宁可拒绝，也不要把「没传参数」当成「不限制」。
// 旧键会先被展开成细分键再查，因此 HasPermission("maintainer","tournaments.manage")
// 与更细的 tournaments.create 读的是同一套最终矩阵。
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

// PermissionMatrix 返回完整矩阵：全部角色（内置 + 自建）× 全部键的最终布尔。
//
// 角色列表是动态的（见 role_admin.go 的 roleDefinitions）：自建角色也要
// 出现在权限页上，否则刚建出来的角色在矩阵里没有列，运营根本没法给它勾能力。
//
// roles 表读失败时退回五个内置角色并记日志：权限页宁可少几列，也不该整页 500；
// 内置角色的矩阵不依赖数据库，仍然可以看与改。
func (s *Service) PermissionMatrix() map[string]map[string]bool {
	definitions, err := s.roleDefinitions()
	if err != nil {
		log.Printf("permissions: 读取自建角色失败，矩阵退回内置角色: %v", err)
		definitions = builtinRoleDefinitions()
	}
	matrix := make(map[string]map[string]bool, len(definitions))
	for _, definition := range definitions {
		matrix[definition.Key] = s.PermissionsForRole(definition.Key)
	}
	return matrix
}

// BulkManagePermission 返回「批量删除某资源」所需的权限键。
//
// 这些仍是旧版粗粒度键：批量删除是历史接口，它的闸门口径与单条编辑
// （tournaments.delete / news.publish ...）不同 —— 混在一起会让「只让改
// 不让删」的角色拿到批量删除。等批量接口迁到细分键后再改这里。
//
// 报名（registrations）的批量动作落到 tournaments.manage：报名与赛事是
// 同一个运营域，历史覆盖大多只开了 tournaments.manage。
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
// 参数校验全部在写库之前：角色必须是内置角色或 roles 表里的自建角色、
// 键必须在 catalog 里。不校验这两条会让后台存进「role=admmin」
// 「permission=backup.readd」这种永远不生效的脏行，而运营会以为「已经改好了」。
//
// 旧键是别名：置 true 会同时打开它覆盖的整族细分键；置 false 只关旧闸门，
// 不会回收已经给出的细分能力（要收能力请逐格关新键）。
//
// UPSERT 而不是先查后插：两个 admin 同时点同一格时，先查后插会唯一键冲突；
// 一条 ON CONFLICT DO UPDATE 让「后点的赢」，不会把第二个人卡在 500。
//
// 写审计 + 清缓存：审计记录「谁把谁的哪一格改成了什么」，
// 清缓存保证本实例的下一次判定立刻读到新值（多实例最多等一个 TTL）。
func (s *Service) SetRolePermission(actor *model.User, role, key string, allowed bool) error {
	// user 感知闸门：个人覆盖开了 permissions.manage 的人也要能改矩阵，
	// 否则「/me/permissions 里有这键、按钮亮着、这里 403」是半残。
	// 全仓库这一批 RequirePermission(roleString(actor), X) →
	// RequirePermissionForUser(actor, X) 的切换都是同一条理由，
	// 旧函数保留给测试与只有角色字符串的语境。
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return err
	}
	role = normalizeRoleKey(role)
	definition, ok := s.roleDefinition(role)
	if !ok {
		return BadRequest("未知角色：%s（内置或后台自建的角色才能配置权限）", role)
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
		fmt.Sprintf("角色 %s 的「%s」改为%s", definition.Label, info.Label, verdict))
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

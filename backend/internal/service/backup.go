package service

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 本文件是后台的「全站备份 / 恢复」，以及每小时执行一次的每日自动备份：
//
//	ExportBackup  —— GET /api/admin/backup：把十四张表导出成一份 JSON 快照
//	ExportBackupFiltered —— 按表 / 赛事 / 时间窗裁剪的备份
//	RestoreBackup —— POST /api/admin/restore：把快照按 id 合并（merge）回库里
//	AutoBackupTick —— 由 lead 每小时调用的自动备份（无接口）
//
// 导出默认是全站（十四张表），也可以只导出选中的几张：
//   - GET /api/admin/backup                       → 全站快照（{version, exportedAt, tables}）
//   - GET /api/admin/backup?tables=teams,users    → 只导这两张表（顶层平铺的裁剪快照）
//   - GET /api/admin/backup?tournamentId=&from=&to= → 旧口径，前端已不再用，保留兼容
//
// tables 的语义是「白名单里的表名、逗号分隔、空 = 全站」；它优先于
// tournamentId / from / to（见 normalizeBackupFilter）。恢复端不区分「整库」与
// 「裁剪」：文件里出现哪几张表就恢复哪几张，缺的表直接跳过（见 decodeBackupTables），
// 父表缺失时按 409 提示改用完整备份（见 missingParentConflict）。
//
// 覆盖哪十四张表：先是「把一场赛事重新跑起来」所需的全部事实
// （人 → 队 → 成员 → 赛事 → 报名 → 单局 → 成绩 → 资讯 → 反馈），
// 再补上判罚与申诉（赛事组处置的留痕），最后是站点配置与角色权限；
// 顺序即恢复顺序（父表在前），见 backupTableKeys。
//
// 安全边界：全站备份现在同时包含「可直接登录的凭据」（users.passwordHash）
// 与「站点配置 / 权限矩阵」。它们的安全模型是：
//   - 下载只要求 backup.read（与之前一致，下载本来就能带走全部用户邮箱）；
//   - 恢复要求 backup.restore（会写库、会替换密码，风险更高）；
//   - 文件不进任何缓存（见 handler 的 no-store），也不进日志 / 通知正文。
// 换句话说：拿到备份文件的人等于拿到了全部账号的离线哈希，
// 所以它必须和数据库转储同等对待 —— 不能放进工单、群聊或公开网盘。
//
// 聊天、大厅、埋点这些高频表不进备份：量最大、价值最低，
// 一次导出就能把恢复端的 20 MB 配额吃光，而恢复它们对「系统能跑」没有帮助。
// audit_logs 同样不进备份：它是「谁做了什么」的只增事实，恢复时按 id 重放
// 会把「什么时候撤了什么」的历史搞乱，而且它引用的 actor 不一定在备份里。
//
// 自动备份是「系统动作」：没有 actor、不经过权限闸门，因此复用导出主体
// （exportBackupData）而不是 ExportBackup —— 后者要求 staff 的 actor，
// 给定时任务伪造一个管理员只会把审计写成「某个人导的」。

const (
	// backupVersion 是备份文件的格式版本。恢复端只认「当前版本 + 上一代」：
	// 这次从 v1 升到 v2 是因为格式真的变了 —— users 多了 passwordHash、
	// 表从 9 张扩到 14 张。不升版本的话，旧部署（只认 9 张表）拿到新文件
	// 会回一句「未知的表：penalties」，运营根本看不出是版本不兼容。
	backupVersion = "2"

	// backupVersionLegacy 是 v1 文件（没有 passwordHash、只有 9 张表）。
	//
	// 还必须能恢复：运营手里、工单附件里、自动备份目录里全是 v1 文件，
	// 一次发版就把它们全判成「不支持的版本」等于让备份失去意义；
	// v1 的用户没有哈希，按「回落随机密码」处理（见 prepareRestoreUsers）。
	backupVersionLegacy = "1"

	// MaxRestoreJSONBytes 是一次恢复允许的最大 JSON（20 MB）。
	//
	// 这个值同时要被 HTTP 层的请求体上限引用（bodyLimit 目前对所有 JSON
	// 统一 1 MB，恢复接口需要单独放行到 20 MB），所以在这里导出成常量，
	// 而不是在 handler 里再写一个 20 << 20。
	MaxRestoreJSONBytes = 20 << 20

	// backupUserPasswordBytes 是恢复时给「没有哈希的旧用户」生成的随机密码字节数。
	// 12 字节 base64url 之后是 16 个字符：足够不可枚举，又不会撑爆列宽。
	backupUserPasswordBytes = 12

	// backupPasswordHashMaxRunes 与 users.password_hash 的 varchar(120) 对齐。
	//
	// 超过列宽的值会被 Postgres 以 22001（value too long）顶回来，
	// 而那时整份恢复已经进了事务、回滚后只留下一句 SQL 报错；
	// 在解码阶段就 400，运营才知道是备份文件里的某一条被改坏了。
	backupPasswordHashMaxRunes = 120
)

// 十四张表的 JSON 键名。
//
// JSON 键用驼峰（teamMembers / matchResults）而库表名用下划线：
// 备份文件要被人打开看（运营/开发），驼峰更贴近前端与文档的写法；
// 真实的表名只在恢复时由 model 自己决定，两边不互相绑死。
const (
	backupTableUsers         = "users"
	backupTableTeams         = "teams"
	backupTableTeamMembers   = "teamMembers"
	backupTableTournaments   = "tournaments"
	backupTableRegistrations = "registrations"
	backupTableMatches       = "matches"
	backupTableMatchResults  = "matchResults"
	backupTableNews          = "news"
	backupTableFeedback      = "feedback"
	backupTablePenalties     = "penalties"
	backupTableAppeals       = "appeals"
	backupTableSettings      = "settings"
	backupTableRolePerms     = "rolePermissions"
	backupTableRoles         = "roles"
	// 波 P12：P6–P11 各波新增功能的数据表也进备份——
	// 办赛申请、队级邀请、公告、通知、审计、娱乐投票、观战申请、落点两表。
	// 少导它们的后果很具体：恢复出来「申请队列空了、邀请没了、公告下架了、
	// 通知全丢」，而这些恰好是运营最不想重来的东西。
	backupTableTournamentApplications = "tournamentApplications"
	backupTableTournamentTeamInvites  = "tournamentTeamInvites"
	backupTableAnnouncements          = "announcements"
	backupTableNotifications          = "notifications"
	backupTableAuditLogs              = "auditLogs"
	backupTableCasualVotes            = "casualVotes"
	backupTableSpectatorApplications  = "spectatorApplications"
	backupTableLandingPicks           = "landingPicks"
	backupTableLandingProgress        = "landingProgress"
)

// backupTableKeys 是十四张表的固定顺序：既是导出顺序，也是恢复的插入顺序。
//
// 顺序不能改：team_members 引用 teams/users、registrations 引用 tournaments/teams、
// match_results 引用 matches、appeals 引用 penalties（penalties 由 AutoMigrate
// 建了外键）—— 反序插入会被外键逐条拦下，整份回滚。
// settings / rolePermissions / roles 三张表与其他表之间没有外键（role 是
// 字符串主键、不是 FK 列），它们的相对顺序只需要「导出与恢复共用这一份」，
// 放到最后是为了让事实表（赛事/报名/成绩/判罚/申诉）先落库。
// 这个切片同时用来拼「未知的表」那条 400 的可用值列表，避免错误文案与代码漂移。
var backupTableKeys = []string{
	backupTableUsers,
	backupTableTeams,
	backupTableTeamMembers,
	backupTableTournaments,
	backupTableRegistrations,
	backupTableMatches,
	backupTableMatchResults,
	backupTableNews,
	backupTableFeedback,
	backupTablePenalties,
	backupTableAppeals,
	// 波 P12：功能表跟着事实表后面落库（它们引用 users/teams/tournaments）。
	backupTableTournamentApplications,
	backupTableTournamentTeamInvites,
	backupTableAnnouncements,
	backupTableNotifications,
	backupTableAuditLogs,
	backupTableCasualVotes,
	backupTableSpectatorApplications,
	backupTableLandingPicks,
	backupTableLandingProgress,
	backupTableSettings,
	backupTableRolePerms,
	backupTableRoles,
}

// backupTableLabels 是「表键 → 错误文案里的中文名」。
//
// 导出与恢复的报错都从这里取名字：两处各写一份的结果是
// 「导出战队成员失败」与「写入「战队成员」失败」对不上，
// 运营看到一句话还得回去数这是第几张表。
var backupTableLabels = map[string]string{
	backupTableUsers:                  "用户",
	backupTableTeams:                  "战队",
	backupTableTeamMembers:            "战队成员",
	backupTableTournaments:            "赛事",
	backupTableRegistrations:          "报名",
	backupTableMatches:                "单局",
	backupTableMatchResults:           "成绩",
	backupTableNews:                   "资讯",
	backupTableFeedback:               "反馈",
	backupTablePenalties:              "判罚",
	backupTableAppeals:                "申诉",
	backupTableSettings:               "站点设置",
	backupTableRolePerms:              "角色权限",
	backupTableRoles:                  "角色定义",
	backupTableTournamentApplications: "办赛申请",
	backupTableTournamentTeamInvites:  "赛事队邀",
	backupTableAnnouncements:          "公告",
	backupTableNotifications:          "通知",
	backupTableAuditLogs:              "审计日志",
	backupTableCasualVotes:            "娱乐投票",
	backupTableSpectatorApplications:  "观战申请",
	backupTableLandingPicks:           "落点选择",
	backupTableLandingProgress:        "选点进度",
}

// BackupUser 是备份文件里的用户行：在 model.User 之外单独带上 password_hash。
//
// 为什么不在 model.User 上打开 json tag：那个 "-" 保护的是所有「用户对象」的
// 序列化路径（接口回包、日志、埋点、上传、通知），备份只是其中一个特例。
// 在这里单独造一层，等于把「唯一允许带凭据的文件」写进类型名里：
// 任何一次对 model.User 的编码都不会顺带泄露哈希。
//
// 为什么恢复要原样写回：全站备份的价值就是「恢复之后大家还能用原来的密码
// 登录」。旧版备份一律生成随机密码，等于把全站用户锁在门外、逼所有人排队
// 等管理员在后台逐个重置（本仓库没有自助找回流程）；这正是这一版把它
// 改成「带哈希」的原因。
//
// 嵌入 model.User 而不是抄一遍字段：模型字段改名 / 新增时这里跟着变，
// 不会出现「备份少导了一个字段、恢复时静默丢数据」。JSON 里嵌入结构体的
// 字段是平铺的，所以文件形状仍然是 users:[{id, username, …, passwordHash}]。
type BackupUser struct {
	model.User
	// PasswordHash 是 bcrypt 哈希原文。omitempty 是为了旧代码 / 手写快照：
	// 没有哈希的行不出现这个字段，恢复端按空串判定「需要回落随机密码」。
	PasswordHash string `json:"passwordHash,omitempty"`
}

// BackupTables 是备份文件里的十四张表。
//
// 字段直接用 model 类型而不是另写一份 DTO：模型字段改名时这里跟着改，
// 不会出现「备份少导了一个字段、恢复时静默丢数据」；唯一的例外是 users
// （见 BackupUser：它要带上被 json "-" 藏起来的密码哈希）。
type BackupTables struct {
	Users         []BackupUser           `json:"users"`
	Teams         []model.Team           `json:"teams"`
	TeamMembers   []model.TeamMember     `json:"teamMembers"`
	Tournaments   []model.Tournament     `json:"tournaments"`
	Registrations []model.Registration   `json:"registrations"`
	Matches       []model.Match          `json:"matches"`
	MatchResults  []model.MatchResult    `json:"matchResults"`
	News          []model.NewsPost       `json:"news"`
	Feedback      []model.Feedback       `json:"feedback"`
	Penalties     []model.Penalty        `json:"penalties"`
	Appeals       []model.Appeal         `json:"appeals"`
	Settings      []model.Setting        `json:"settings"`
	RolePerms     []model.RolePermission `json:"rolePermissions"`
	Roles         []model.RoleDefinition `json:"roles"`
	// 波 P12：P6–P11 功能表（见 backupTableKeys 注释）。
	TournamentApplications []model.TournamentApplication `json:"tournamentApplications"`
	TournamentTeamInvites  []model.TournamentTeamInvite  `json:"tournamentTeamInvites"`
	Announcements          []model.Announcement          `json:"announcements"`
	Notifications          []model.Notification          `json:"notifications"`
	AuditLogs              []model.AuditLog              `json:"auditLogs"`
	CasualVotes            []model.CasualVote            `json:"casualVotes"`
	SpectatorApplications  []model.SpectatorApplication  `json:"spectatorApplications"`
	LandingPicks           []model.LandingPick           `json:"landingPicks"`
	LandingProgress        []model.LandingProgress       `json:"landingProgress"`
}

// BackupExport 是 GET /api/admin/backup 的回包（也就是恢复端要收的 data）。
type BackupExport struct {
	Version    string       `json:"version"`
	ExportedAt time.Time    `json:"exportedAt"`
	Tables     BackupTables `json:"tables"`
}

// BackupFilter 是 GET /api/admin/backup 的四个筛选参数（原样字符串，服务层归一）。
//
// 为什么用字符串而不是先解析成时间 / 表切片：handler 只负责把 query 转交，
// 「RFC3339 写错 / from 晚于 to / 表名不在白名单」这类校验要在服务层做 ——
// 内部脚本直接调用时也不会绕过；错误文案才能统一成 400。
//
// Tables 是这一版的主入口（逗号分隔，空 = 全站）；TournamentID / From / To
// 是上一版的三种裁剪口径，前端已经不再用，只为老脚本 / 老书签保留兼容。
type BackupFilter struct {
	Tables       string
	TournamentID string
	From         string
	To           string
}

// Empty 判断请求里是否真的带了筛选参数（全是空白等于「整库导出，默认全站」）。
func (f BackupFilter) Empty() bool {
	return strings.TrimSpace(f.Tables) == "" &&
		strings.TrimSpace(f.TournamentID) == "" &&
		strings.TrimSpace(f.From) == "" &&
		strings.TrimSpace(f.To) == ""
}

// PartialBackupExport 是「按表 / 赛事 / 时间窗裁剪」的备份快照。
//
// 为什么表数组直接放在顶层、不再包一层 tables：
//  1. 平铺形态正是恢复端支持的第三种导入形态（见 flatBackupEnvelope），
//     「下载 → 改几行 → 贴回去恢复」不需要前端再拆一层；
//  2. 文件本身就是「这是一份裁剪快照」的说明 —— 还包着 tables 的话，
//     运营在文件里分不清它是整库还是某场赛事 / 某几张表。
//
// 整库导出（BackupExport）保持 {version, exportedAt, tables} 不变：
// 它的形状已经被下载脚本、文档和既往备份文件依赖，不能为了统一而改。
//
// 整库导出（BackupExport）保持 {version, exportedAt, tables} 不变：
// 它的形状已经被下载脚本、文档和既往备份文件依赖，不能为了统一而改。
type PartialBackupExport struct {
	Version    string    `json:"version"`
	ExportedAt time.Time `json:"exportedAt"`
	BackupTables
}

// BackupEstimateItem 是预估里的一张表：表键、中文名与当前行数。
//
// Table 用 JSON 表键（teamMembers）而不是库表名（team_members）：
// 它要和 ?tables= 的白名单、导出文件里的键名是同一套写法，
// 运营拿同一串参数就能既预估又导出，不用在两套命名之间换算。
type BackupEstimateItem struct {
	Table string `json:"table"`
	Label string `json:"label"`
	Rows  int64  `json:"rows"`
}

// BackupEstimate 是 GET /api/admin/backup/estimate 的回包。
//
// TotalRows 是逐表行数之和：前端要直接显示「这次大概多少行」，
// 不该再让浏览器把 items 加一遍（加错了也没人会发现）。
type BackupEstimate struct {
	Items     []BackupEstimateItem `json:"items"`
	TotalRows int64                `json:"totalRows"`
}

// newBackupTables 造一份「十四张表都是空数组而不是 nil」的表集合。
//
// 为什么必须预初始化：nil 切片 marshal 出来是 null，前端按数组遍历会直接崩；
// 整库导出与裁剪快照都走这里，两边的空表表达保持一致（[] 而不是 null）。
func newBackupTables() BackupTables {
	return BackupTables{
		Users:         []BackupUser{},
		Teams:         []model.Team{},
		TeamMembers:   []model.TeamMember{},
		Tournaments:   []model.Tournament{},
		Registrations: []model.Registration{},
		Matches:       []model.Match{},
		MatchResults:  []model.MatchResult{},
		News:          []model.NewsPost{},
		Feedback:      []model.Feedback{},
		Penalties:     []model.Penalty{},
		Appeals:       []model.Appeal{},
		Settings:      []model.Setting{},
		RolePerms:     []model.RolePermission{},
		Roles:         []model.RoleDefinition{},
		// 波 P12：功能表同样预初始化成空数组，文件形状一致。
		TournamentApplications: []model.TournamentApplication{},
		TournamentTeamInvites:  []model.TournamentTeamInvite{},
		Announcements:          []model.Announcement{},
		Notifications:          []model.Notification{},
		AuditLogs:              []model.AuditLog{},
		CasualVotes:            []model.CasualVote{},
		SpectatorApplications:  []model.SpectatorApplication{},
		LandingPicks:           []model.LandingPick{},
		LandingProgress:        []model.LandingProgress{},
	}
}

// backupUsersFromModel 给一批用户带上哈希，转成备份行。
//
// 为什么在导出这里做转换、而不是让 GORM 直接读进 []BackupUser：
// BackupUser 是「文件形状」而不是表模型（它嵌入了 model.User，外层又有一个
// 同名的 PasswordHash 字段），拿它当查询目标会让 GORM 的字段解析面对
// 两列同名的尴尬；查询永远用 model.User，转换只发生在文件边界上。
func backupUsersFromModel(users []model.User) []BackupUser {
	out := make([]BackupUser, 0, len(users))
	for i := range users {
		out = append(out, BackupUser{User: users[i], PasswordHash: users[i].PasswordHash})
	}
	return out
}

// backupModelsFromUsers 把备份行折回 model.User（把哈希写回被 json "-" 隐藏的字段）。
func backupModelsFromUsers(users []BackupUser) []model.User {
	out := make([]model.User, 0, len(users))
	for i := range users {
		user := users[i].User
		// 只覆盖非空哈希：空串保持空串，让 prepareRestoreUsers 判定
		// 「这条是旧备份，需要生成随机密码」。
		if hash := users[i].PasswordHash; hash != "" {
			user.PasswordHash = hash
		}
		out = append(out, user)
	}
	return out
}

// validateBackupUsers 校验备份里的密码哈希能否原样写回。
//
// 只校验长度（users.password_hash 是 varchar(120)）：超过列宽的值会被
// Postgres 以 22001 顶回来，那时整份恢复已经进事务、回滚后只剩一句 SQL 报错；
// 在解码阶段 400，才能告诉运营「是这个用户的那一行被改坏了」。
// 不校验 bcrypt 的形状（$2a$…）：哈希格式以后可能换成 argon2，
// 而「能不能登录」由登录那条路径自己判断，备份不该替它否决。
func validateBackupUsers(users []BackupUser) error {
	for i := range users {
		hash := users[i].PasswordHash
		if utf8.RuneCountInString(hash) <= backupPasswordHashMaxRunes {
			continue
		}
		return BadRequest("「用户」里的 passwordHash 超过 %d 个字符（%s），备份文件可能被改坏了",
			backupPasswordHashMaxRunes, strings.TrimSpace(users[i].Username))
	}
	return nil
}

// RestoreDiff 是「试运行」里一张表的差异：多少条会被新建、多少条已经存在。
//
// Existing 同时收进「备份文件里同一个 id 出现两次」的条数：
// 恢复时那几条也会被跳过（见 decodeRestoreTable 的 duplicated），
// 预览要回答的是「这次恢复会发生什么」，不是「库里原本有几条」。
type RestoreDiff struct {
	Table    string `json:"table"`
	Missing  int    `json:"missing"`
	Existing int    `json:"existing"`
	// MissingIDs / ExistingIDs 是给运营核对用的样例 id（最多 5 条）：
	// 整表 id 塞进预览会把它变成第二份备份，没人会去逐条读。
	MissingIDs  []string `json:"missingIds,omitempty"`
	ExistingIDs []string `json:"existingIds,omitempty"`
}

// RestorePreview 是 POST /api/admin/restore {dryRun:true} 的回包。
type RestorePreview struct {
	Differences []RestoreDiff `json:"differences"`
}

// RestoreResult 是 POST /api/admin/restore 的回包。
//
// inserted / skipped 两张表都固定带上十四个键（没有数据的表是 0）：
// 前端要画「每张表插入几条、跳过几条」的对照表，缺键会让那一格显示成空白。
// 按表导出的文件里没出现的那几张表同样是 0 —— 它们是「这份文件没有它们」，
// 而不是「恢复了 0 条」，前端据此显示成「未包含」比显示成一片 0 更清楚。
type RestoreResult struct {
	Inserted map[string]int `json:"inserted"`
	Skipped  map[string]int `json:"skipped"`
	// Note 是「恢复完必须做的一件事」的提示。
	//
	// 现在只在一种情况下出现：备份是 v1（没有 passwordHash），
	// 恢复出来的那些账号拿到的是随机占位密码，必须由管理员在后台
	// （PATCH /api/admin/users/:id/password）逐个重置后才能登录。
	// 带哈希的备份不提示：它们恢复后就是原来的密码，提示「请重置」
	// 会让一整批用户白白排队等管理员。
	Note string `json:"note,omitempty"`
}

// backupEnvelope 是恢复入参的最小外形：只要版本与 tables，其余字段一律不管。
//
// tables 用 json.RawMessage 承接：表名要先做白名单校验再逐张解码，
// 直接解成结构体会在「出现未知表」时静默把那张表丢掉。
type backupEnvelope struct {
	Version string                     `json:"version"`
	Tables  map[string]json.RawMessage `json:"tables"`
}

// restoreBatch 是一张表解码 + 校验之后的结果。
//
// duplicated 是「表内同一个 id 出现两次」的条数：那几条按「已存在」处理，
// 不再插入（继续插会撞主键，让整份备份回滚）。
type restoreBatch[T any] struct {
	items      []T
	duplicated int
}

// restorePlan 是十四张表的解码结果，字段名与 backupTableKeys 的顺序一致。
//
// Users 特殊：文件里是 BackupUser（带 passwordHash），解码后立刻折成
// model.User（见 decodeBackupTables）—— 后续的恢复与预览都只面对模型类型，
// 文件形状不会漏到事务那一层。
type restorePlan struct {
	Users         restoreBatch[model.User]
	Teams         restoreBatch[model.Team]
	TeamMembers   restoreBatch[model.TeamMember]
	Tournaments   restoreBatch[model.Tournament]
	Registrations restoreBatch[model.Registration]
	Matches       restoreBatch[model.Match]
	MatchResults  restoreBatch[model.MatchResult]
	News          restoreBatch[model.NewsPost]
	Feedback      restoreBatch[model.Feedback]
	Penalties     restoreBatch[model.Penalty]
	Appeals       restoreBatch[model.Appeal]
	Settings      restoreBatch[model.Setting]
	RolePerms     restoreBatch[model.RolePermission]
	Roles         restoreBatch[model.RoleDefinition]
	// 波 P12：功能九表。
	TournamentApplications restoreBatch[model.TournamentApplication]
	TournamentTeamInvites  restoreBatch[model.TournamentTeamInvite]
	Announcements          restoreBatch[model.Announcement]
	Notifications          restoreBatch[model.Notification]
	AuditLogs              restoreBatch[model.AuditLog]
	CasualVotes            restoreBatch[model.CasualVote]
	SpectatorApplications  restoreBatch[model.SpectatorApplication]
	LandingPicks           restoreBatch[model.LandingPick]
	LandingProgress        restoreBatch[model.LandingProgress]
}

// insertRestoreFunc 是一张表的批量插入动作。
//
// 做成参数而不是直接 tx.Create：
//   - tournaments.created_by / news_posts.author_id / penalties 的四个对象列
//     是 uuid 列，空串会被 Postgres 以 22P02 拒掉，而备份里的空值本意是 NULL；
//   - 这些表需要「把空值的那几行单独插一次并省略该列」，其余表用默认实现。
type insertRestoreFunc[T any] func(tx *gorm.DB, items []T) error

// BackupFilename 生成导出文件名：evo-cup-backup-<yyyymmdd-hhmmss>.json。
//
// 只由导出时间拼装、不含任何用户输入，因此可以直接放进 Content-Disposition；
// 带上时分秒是因为同一天可能导好几次（改动前后各一份做对比）。
func BackupFilename(exportedAt time.Time) string {
	return "evo-cup-backup-" + exportedAt.UTC().Format("20060102-150405") + ".json"
}

// ExportBackup 导出十四张表的全站快照（默认全站；只导部分表走 ExportBackupFiltered）。
//
// 权限：staff（与后台列表同口径）。备份里含用户邮箱、战队关系与用户的
// 密码哈希 —— 下载权不再只是「读到后台本来就能看到的数据」：
// 拿到这份文件的人可以对每个账号离线爆破密码。因此它和数据库转储同级：
// 只在后台下载、不进缓存，文件本身必须按「密级资料」保管。
// 真正危险的是恢复（超管 + backup.restore，见 RestoreBackup）。
//
// 逐表全量读、不分页：备份是一个文件，分页导出的几段没法单独恢复；
// 每张表都按主键排序，是为了同一份数据导出两次字节一致（便于 diff 两次备份）。
func (s *Service) ExportBackup(actor *model.User) (*BackupExport, error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	return s.exportBackupData()
}

// loadBackupUsers 把 users 读成「带哈希」的备份行。
//
// 查询目标必须是 model.User（真实的表模型），读出来再转成文件形状：
// 直接用 []BackupUser 当查询目标，GORM 会面对「嵌入字段 + 同名 PasswordHash」
// 两列同名的情况，字段解析的结果取决于 GORM 版本，不值得赌。
func (s *Service) loadBackupUsers(db *gorm.DB) ([]BackupUser, error) {
	var users []model.User
	if err := db.Order("id").Find(&users).Error; err != nil {
		return nil, err
	}
	return backupUsersFromModel(users), nil
}

// exportBackupData 是导出的主体（不含权限闸门）：默认全站十四张表。
//
// 为什么把权限与导出拆开：自动备份是系统定时任务，没有 actor；
// 如果让它去调 ExportBackup，要么永远 401，要么得伪造一个管理员账号，
// 把「系统动作」写成「某个人导的」。权限只在有人调用的入口（ExportBackup）
// 检查，定时任务直接复用这里。
//
// 逐表读取走 exportBackupTable：整库导出与「只导选中表」共用同一份读法，
// 新增一张表只需要改那一处，不会出现「整库导了、按表导却没导」。
func (s *Service) exportBackupData() (*BackupExport, error) {
	out := &BackupExport{Version: backupVersion, ExportedAt: time.Now().UTC(), Tables: newBackupTables()}
	for _, key := range backupTableKeys {
		if err := s.exportBackupTable(&out.Tables, key); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// exportSelectedTables 只导选中的那几张表（按 backupTableKeys 的父表优先顺序）。
//
// 空切片不在这里处理：调用方（ExportBackupFiltered）已经按「空 = 全站」
// 分流到 exportBackupData；这里再兜一次「什么都不导」只会让一个空文件
// 被当成「这几张表本来就是空的」。
func (s *Service) exportSelectedTables(out *PartialBackupExport, selected []string) error {
	for _, key := range selected {
		if err := s.exportBackupTable(&out.BackupTables, key); err != nil {
			return err
		}
	}
	return nil
}

// exportBackupTable 读一张表并写进 tables。
//
// 每张表的读法都集中在这里：整库导出、按表导出、以后可能的「按赛事导出」
// 都复用同一份 SQL 与同一句错误文案；散在三处的结果是
// 「导出用户失败」与「导出用户时出错」这种对不上的报错。
func (s *Service) exportBackupTable(tables *BackupTables, key string) error {
	label := backupTableLabels[key]
	switch key {
	case backupTableUsers:
		users, err := s.loadBackupUsers(s.DB)
		if err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
		tables.Users = users
	case backupTableTeams:
		if err := s.DB.Order("id").Find(&tables.Teams).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableTeamMembers:
		if err := s.DB.Order("id").Find(&tables.TeamMembers).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableTournaments:
		if err := s.DB.Order("id").Find(&tables.Tournaments).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableRegistrations:
		if err := s.DB.Order("id").Find(&tables.Registrations).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableMatches:
		if err := s.DB.Order("id").Find(&tables.Matches).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableMatchResults:
		if err := s.DB.Order("id").Find(&tables.MatchResults).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableNews:
		if err := s.DB.Order("id").Find(&tables.News).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableFeedback:
		if err := s.DB.Order("id").Find(&tables.Feedback).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTablePenalties:
		if err := s.DB.Order("id").Find(&tables.Penalties).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableAppeals:
		if err := s.DB.Order("id").Find(&tables.Appeals).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableSettings:
		// 配置三张表没有雪花 id：按各自的主键排序（settings / roles 是 key，
		// role_permissions 是 (role, permission)），两次导出仍然字节一致。
		if err := s.DB.Order("key").Find(&tables.Settings).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableRolePerms:
		if err := s.DB.Order("role").Order("permission").
			Find(&tables.RolePerms).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableRoles:
		if err := s.DB.Order("key").Find(&tables.Roles).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	// 波 P12：功能九表。排序列都是各自主键（landing_progress 是 tournament_id），
	// 保证两次导出字节一致。
	case backupTableTournamentApplications:
		if err := s.DB.Order("id").Find(&tables.TournamentApplications).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableTournamentTeamInvites:
		if err := s.DB.Order("id").Find(&tables.TournamentTeamInvites).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableAnnouncements:
		if err := s.DB.Order("id").Find(&tables.Announcements).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableNotifications:
		if err := s.DB.Order("id").Find(&tables.Notifications).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableAuditLogs:
		if err := s.DB.Order("id").Find(&tables.AuditLogs).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableCasualVotes:
		if err := s.DB.Order("id").Find(&tables.CasualVotes).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableSpectatorApplications:
		if err := s.DB.Order("id").Find(&tables.SpectatorApplications).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableLandingPicks:
		if err := s.DB.Order("id").Find(&tables.LandingPicks).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	case backupTableLandingProgress:
		if err := s.DB.Order("tournament_id").Find(&tables.LandingProgress).Error; err != nil {
			return ErrFromDB(err, "导出"+label+"失败")
		}
	default:
		// 白名单外的表名在 parseBackupTables 已经被 400 拦下：
		// 这里再兜一次，是为了让内部脚本直接调本方法时也不会读到一张未知表。
		return BadRequest("未知的表：%s（可用：%s）", key, strings.Join(backupTableKeys, ", "))
	}
	return nil
}

// normalizedBackupFilter 是校验之后的备份筛选条件。
//
// Tables 优先（空 = 没指定，走旧的 tournamentId / 时间窗口径）；
// TournamentID 其次（from/to 一律忽略）；最后才是时间窗（统一折算成 UTC）。
type normalizedBackupFilter struct {
	Tables       []string
	TournamentID string
	From, To     *time.Time
}

// parseBackupTables 解析 tables 参数并做白名单校验，返回「父表优先」的选中表。
//
// 三条规则：
//  1. 逗号分隔、去空白；空串与只有逗号 / 空白都按「没指定」处理（= 全站），
//     而不是「导出零张表」—— ?tables= 是清空输入框后最自然的形状；
//  2. 重复表名只留一次：前端可能把 teams 传两遍，重复读只会白跑两次 SQL；
//  3. 顺序统一成 backupTableKeys 的父表优先顺序：同一组表不管怎么写，
//     导出的文件字节一致（运营拿两份来 diff 时不用管参数顺序）。
//
// 未知表名一次性全列出来（而不是遇到第一个就返回）：运营改了三个名字，
// 逐个报错意味着他要来回改三次。
func parseBackupTables(raw string) ([]string, error) {
	tokens := strings.Split(raw, ",")
	selected := make(map[string]bool, len(tokens))
	unknown := make([]string, 0)
	for _, token := range tokens {
		key := strings.TrimSpace(token)
		if key == "" || selected[key] {
			continue
		}
		if !backupTableKnown(key) {
			unknown = append(unknown, key)
			continue
		}
		selected[key] = true
	}
	if len(unknown) > 0 {
		return nil, BadRequest("未知的表：%s（可用：%s）",
			strings.Join(unknown, ", "), strings.Join(backupTableKeys, ", "))
	}
	if len(selected) == 0 {
		return nil, nil
	}
	out := make([]string, 0, len(selected))
	for _, key := range backupTableKeys {
		if selected[key] {
			out = append(out, key)
		}
	}
	return out, nil
}

// normalizeBackupFilter 校验并归一备份筛选参数（纯函数，便于单测）。
//
// 互斥优先级：tables > tournamentId > from/to。
//   - tables 是这一版的主入口，给了就只按表导出，另外两个一律忽略；
//   - tournamentId 其次（旧口径：只导一场赛事及其相关行），from/to 忽略；
//   - 最后才是按 created_at 的时间窗。
//
// 同时给两个时不报 400：前端改版期间可能还带着旧的 tournamentId，
// 为这点残留回一句「参数冲突」只会让运营看到导出失败，而他要的东西
// 其实就在 tables 里；契约里写明的优先级比一句参数错误好用。
func normalizeBackupFilter(raw BackupFilter) (normalizedBackupFilter, error) {
	tables, err := parseBackupTables(raw.Tables)
	if err != nil {
		return normalizedBackupFilter{}, err
	}
	if len(tables) > 0 {
		return normalizedBackupFilter{Tables: tables}, nil
	}
	tournamentID := strings.TrimSpace(raw.TournamentID)
	if tournamentID != "" {
		return normalizedBackupFilter{TournamentID: tournamentID}, nil
	}
	from, err := parseBackupTime(raw.From, "from")
	if err != nil {
		return normalizedBackupFilter{}, err
	}
	to, err := parseBackupTime(raw.To, "to")
	if err != nil {
		return normalizedBackupFilter{}, err
	}
	if from != nil && to != nil && from.After(*to) {
		return normalizedBackupFilter{}, BadRequest("from 不能晚于 to")
	}
	return normalizedBackupFilter{From: from, To: to}, nil
}

// parseBackupTime 解析 RFC3339 时间并折算到 UTC；空串表示该侧无界。
//
// 不用 time.ParseInLocation 猜本地时区：备份会被跨机器、跨时区地下载与恢复，
// 没有偏移的「2026-12-12 20:00」在两边会差 8 小时；契约要求 RFC3339，
// 写错的参数必须 400，而不是悄悄按服务器时区解释。
func parseBackupTime(raw, field string) (*time.Time, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return nil, BadRequest("%s 需为 RFC3339 时间（如 2026-12-12T12:00:00Z）", field)
	}
	utc := parsed.UTC()
	return &utc, nil
}

// applyBackupWindow 给一条查询套上 created_at 的闭区间（from / to 可为单侧）。
func applyBackupWindow(db *gorm.DB, column string, from, to *time.Time) *gorm.DB {
	if from != nil {
		db = db.Where(column+" >= ?", *from)
	}
	if to != nil {
		db = db.Where(column+" <= ?", *to)
	}
	return db
}

// ExportBackupFiltered 导出「按表 / 赛事 / 时间窗裁剪」的备份快照。
//
// 四种口径共用这一个入口（优先级见 normalizeBackupFilter）：
//   - tables（这一版的主入口）→ 只导选中的那几张表，每个选中表整表导出；
//     未选中的表在文件里是空数组（保留键是为了前端按固定表格渲染）；
//   - tournamentId → 只导这场赛事及其报名 / 对局 / 成绩 / 队伍（含相关队伍）；
//   - from / to → 按各表 created_at 裁剪；
//   - 都没有 → 调用方（handler）已经分流到 ExportBackup 的整库导出。
//
// 与整库导出共用一个权限口径（staff）：它只是把整库拆成更小的一份，
// 读到的东西不会超过整库导出；真正危险的是恢复（超管，见 RestoreBackup）。
//
// 返回的 PartialBackupExport 是「顶层平铺的表数组」形态（见类型注释）：
// 恢复端把它原样当作 data 收下，下载 → 改几行 → 贴回去不用再拆一层。
func (s *Service) ExportBackupFiltered(actor *model.User, raw BackupFilter) (*PartialBackupExport, error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	filter, err := normalizeBackupFilter(raw)
	if err != nil {
		return nil, err
	}
	out := &PartialBackupExport{
		Version:      backupVersion,
		ExportedAt:   time.Now().UTC(),
		BackupTables: newBackupTables(),
	}
	// 按表导出放在最前面：它是这一版的主入口，另外两条是保留的旧口径。
	if len(filter.Tables) > 0 {
		if err := s.exportSelectedTables(out, filter.Tables); err != nil {
			return nil, err
		}
		return out, nil
	}
	if filter.TournamentID != "" {
		if err := s.exportTournamentBackup(out, filter.TournamentID); err != nil {
			return nil, err
		}
		return out, nil
	}
	if err := s.exportWindowBackup(out, filter.From, filter.To); err != nil {
		return nil, err
	}
	return out, nil
}

// EstimateBackup 预估一次备份的规模：GET /api/admin/backup/estimate?tables=
//
// 权限与下载同口径（backup.read）：它读的是各表的行数，属于「导出前先看一眼」；
// 只有 staff 的人不该据此推断库里有多少用户 / 赛事。
//
// 空 tables（或只有逗号）= 十四张表全估：这是清空筛选框后最自然的形状，
// 与「导出零张表」正好相反。未知表名一律 400（文案与导出共用 parseBackupTables），
// 而不是静默返回一张空表 —— 否则运营会以为那张表本来就是空的。
//
// 逐表 COUNT(*) 而不是读 information_schema 的估算值：要回答的是
// 「这份备份大概多少行」，pg_class.reltuples 在小表 / 未 ANALYZE 时偏差很大，
// 而十几条 COUNT 在百万行量级也只是几十毫秒。
//
// v33 · E-4：单表行数走 5 分钟 TTL 的进程内缓存——备份页常开着、estimate
// 常被反复拉，每次十四条 COUNT(*) 是大表上最便宜的自我重复。缓存按表键存，
// 恢复完成后主动 drop（RestoreBackup 尾部）；没有 Redis 依赖，
// 与 rolePermissionCache 同款形状。
func (s *Service) EstimateBackup(actor *model.User, tables string) (*BackupEstimate, error) {
	if err := s.RequirePermissionForUser(actor, PermBackupRead); err != nil {
		return nil, err
	}
	// 参数先校验再碰数据库：未知表应当在 503 / 慢查询之前就 400。
	selected, err := backupEstimateTableKeys(tables)
	if err != nil {
		return nil, err
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	out := &BackupEstimate{Items: make([]BackupEstimateItem, 0, len(selected))}
	for _, key := range selected {
		scope, ok := backupTableModel(key)
		if !ok {
			// 白名单与模型映射必须同时认识这张表：只在一处新增的结果是
			// 「预估 400、导出却正常」这种更难查的错位。
			return nil, BadRequest("未知的表：%s（可用：%s）", key, strings.Join(backupTableKeys, ", "))
		}
		rows, cached := backupEstimateCached(key, time.Now())
		if !cached {
			var counted int64
			if err := s.DB.Model(scope).Count(&counted).Error; err != nil {
				return nil, ErrFromDB(err, "统计"+backupTableLabels[key]+"失败")
			}
			rows = counted
			backupEstimatePut(key, rows, time.Now())
		}
		out.Items = append(out.Items, BackupEstimateItem{
			Table: key,
			Label: backupTableLabels[key],
			Rows:  rows,
		})
		out.TotalRows += rows
	}
	return out, nil
}

/* -------------------------------------------------------------------------- */
/* 备份预估缓存（v33 · E-4）                                                    */
/* -------------------------------------------------------------------------- */

const backupEstimateTTL = 5 * time.Minute

// backupEstimateEntry 是一张表的缓存行：行数 + 落缓存的时刻。
type backupEstimateEntry struct {
	rows int64
	at   time.Time
}

// backupEstimateCache 是「表键 → 行数」的进程内 TTL 缓存。
var backupEstimateCache = &struct {
	mu   sync.Mutex
	rows map[string]backupEstimateEntry
}{rows: make(map[string]backupEstimateEntry)}

// backupEstimateCached 读缓存；miss 或过期都返回 cached=false（顺手清掉过期项）。
func backupEstimateCached(key string, now time.Time) (int64, bool) {
	backupEstimateCache.mu.Lock()
	defer backupEstimateCache.mu.Unlock()
	entry, ok := backupEstimateCache.rows[key]
	if !ok {
		return 0, false
	}
	if now.Sub(entry.at) >= backupEstimateTTL {
		delete(backupEstimateCache.rows, key)
		return 0, false
	}
	return entry.rows, true
}

func backupEstimatePut(key string, rows int64, now time.Time) {
	backupEstimateCache.mu.Lock()
	defer backupEstimateCache.mu.Unlock()
	backupEstimateCache.rows[key] = backupEstimateEntry{rows: rows, at: now}
}

// DropBackupEstimateCache 清空全部预估缓存：恢复完成后行数全变了，
// 5 分钟 TTL 内的旧值会把「恢复出来的规模」继续当成现状报给运营。
func (s *Service) DropBackupEstimateCache() {
	backupEstimateCache.mu.Lock()
	defer backupEstimateCache.mu.Unlock()
	backupEstimateCache.rows = make(map[string]backupEstimateEntry)
}

// backupEstimateTableKeys 解析预估的 tables 参数：空 = 十四张表全估。
//
// 复用 parseBackupTables 的白名单 / 去重 / 父表优先顺序：
// 预估与导出必须认同一套表名，否则会出现「预估得到 teams、导出却报未知表」。
func backupEstimateTableKeys(raw string) ([]string, error) {
	selected, err := parseBackupTables(raw)
	if err != nil {
		return nil, err
	}
	if len(selected) > 0 {
		return selected, nil
	}
	return backupTableKeys, nil
}

// backupTableModel 把表键映射到 GORM 计数的模型（与 backupTableKeys 一一对应）。
//
// 单独一张映射而不是复用 exportBackupTable 的 switch：那里每个分支都带着
// 排序与错误文案，users 还要读出密码哈希；预估只需要一个「能 Count 的模型」。
// 新增一张备份表时漏了这里，会由 TestBackupTableModelCoversEveryKey 直接抓出来
// （遍历 backupTableKeys 断言每张表都有模型），不会等到线上预估 400 才发现。
func backupTableModel(key string) (any, bool) {
	switch key {
	case backupTableUsers:
		return &model.User{}, true
	case backupTableTeams:
		return &model.Team{}, true
	case backupTableTeamMembers:
		return &model.TeamMember{}, true
	case backupTableTournaments:
		return &model.Tournament{}, true
	case backupTableRegistrations:
		return &model.Registration{}, true
	case backupTableMatches:
		return &model.Match{}, true
	case backupTableMatchResults:
		return &model.MatchResult{}, true
	case backupTableNews:
		return &model.NewsPost{}, true
	case backupTableFeedback:
		return &model.Feedback{}, true
	case backupTablePenalties:
		return &model.Penalty{}, true
	case backupTableAppeals:
		return &model.Appeal{}, true
	case backupTableSettings:
		return &model.Setting{}, true
	case backupTableRolePerms:
		return &model.RolePermission{}, true
	case backupTableRoles:
		return &model.RoleDefinition{}, true
	case backupTableTournamentApplications:
		return &model.TournamentApplication{}, true
	case backupTableTournamentTeamInvites:
		return &model.TournamentTeamInvite{}, true
	case backupTableAnnouncements:
		return &model.Announcement{}, true
	case backupTableNotifications:
		return &model.Notification{}, true
	case backupTableAuditLogs:
		return &model.AuditLog{}, true
	case backupTableCasualVotes:
		return &model.CasualVote{}, true
	case backupTableSpectatorApplications:
		return &model.SpectatorApplication{}, true
	case backupTableLandingPicks:
		return &model.LandingPick{}, true
	case backupTableLandingProgress:
		return &model.LandingProgress{}, true
	default:
		return nil, false
	}
}

// exportTournamentBackup 只导一场赛事及其报名 / 对局 / 成绩 / 队伍（含相关队伍）。
//
// 「相关队伍」必须一起导：报名与成绩都挂着 team_id，只导赛事不导队伍的话，
// 恢复时每一条报名都会被外键拦下（见 restoreStep 的 isMissingReferenceError）。
// 队伍定下来以后，队长 / 队员与赛事创建人也要一起导 —— 否则 teams.captain_id
// 与 team_members.user_id 会指向备份里不存在的用户，恢复同样会被逐条拒绝。
//
// 资讯与反馈没有赛事归属（news_posts / feedbacks 上没有 tournament_id），
// 因此在这个筛选下保持空数组；硬塞进整库的资讯只会让「这只是一场赛事」的文件
// 变得又大又不相关。
func (s *Service) exportTournamentBackup(out *PartialBackupExport, tournamentID string) error {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return err
	}
	out.Tournaments = []model.Tournament{*t}

	if err := s.DB.Where("tournament_id = ?", t.ID).
		Order("id").Find(&out.Registrations).Error; err != nil {
		return ErrFromDB(err, "导出报名失败")
	}
	if err := s.DB.Where("tournament_id = ?", t.ID).
		Order("id").Find(&out.Matches).Error; err != nil {
		return ErrFromDB(err, "导出单局失败")
	}
	if err := s.DB.Where("tournament_id = ?", t.ID).
		Order("id").Find(&out.MatchResults).Error; err != nil {
		return ErrFromDB(err, "导出成绩失败")
	}

	teamIDs := make([]string, 0, len(out.Registrations)+len(out.MatchResults)+1)
	teamSeen := make(map[string]bool, len(teamIDs))
	addTeam := func(id string) {
		id = strings.TrimSpace(id)
		if id == "" || teamSeen[id] {
			return
		}
		teamSeen[id] = true
		teamIDs = append(teamIDs, id)
	}
	for i := range out.Registrations {
		addTeam(out.Registrations[i].TeamID)
	}
	for i := range out.MatchResults {
		addTeam(out.MatchResults[i].TeamID)
	}
	// 冠军队伍不一定是当前报名里的队伍（赛事结束后可能已退赛 / 解散），
	// 但 tournament.champion_team_id 仍然指向它，必须一起导，否则恢复会被外键拦住。
	addTeam(t.ChampionTeamID)

	if len(teamIDs) > 0 {
		if err := s.DB.Where("id IN ?", teamIDs).
			Order("id").Find(&out.Teams).Error; err != nil {
			return ErrFromDB(err, "导出战队失败")
		}
		if err := s.DB.Where("team_id IN ?", teamIDs).
			Order("id").Find(&out.TeamMembers).Error; err != nil {
			return ErrFromDB(err, "导出战队成员失败")
		}
	}

	// 判罚与申诉：这场赛事下的（tournament_id）与这些队下的（team_id）一起导。
	// 判罚是赛事组「为什么这么排」的留痕：导了一场赛事却丢掉它的取消资格 /
	// 移出报名 / 成绩置零，迁移到另一个实例后就只剩一张没有处置理由的名单。
	// 申诉同理：它挂在判罚上（appeals.penalty_id 有外键），
	// 少了判罚，恢复申诉会被 23503 逐条拦下。
	penaltyQuery := s.DB.Where("tournament_id = ?", t.ID)
	if len(teamIDs) > 0 {
		penaltyQuery = penaltyQuery.Or("team_id IN ?", teamIDs)
	}
	if err := penaltyQuery.Order("id").Find(&out.Penalties).Error; err != nil {
		return ErrFromDB(err, "导出判罚失败")
	}
	penaltyIDs := make([]string, 0, len(out.Penalties))
	for i := range out.Penalties {
		penaltyIDs = append(penaltyIDs, out.Penalties[i].ID)
	}
	if len(penaltyIDs) > 0 {
		if err := s.DB.Where("penalty_id IN ?", penaltyIDs).
			Order("id").Find(&out.Appeals).Error; err != nil {
			return ErrFromDB(err, "导出申诉失败")
		}
	}

	userIDs := make([]string, 0, len(out.Teams)+len(out.TeamMembers)+1)
	userSeen := make(map[string]bool, len(userIDs))
	addUser := func(id string) {
		id = strings.TrimSpace(id)
		if id == "" || userSeen[id] {
			return
		}
		userSeen[id] = true
		userIDs = append(userIDs, id)
	}
	for i := range out.Teams {
		addUser(out.Teams[i].CaptainID)
	}
	for i := range out.TeamMembers {
		addUser(out.TeamMembers[i].UserID)
	}
	addUser(t.CreatedBy)
	// 判罚/申诉相关的人也要一起导：appeals.user_id 有外键（必须命中），
	// penalties.created_by / appeals.handled_by 是 uuid 列（没有外键，
	// 但少导只会留下指向不存在账号的处置人）。
	for i := range out.Penalties {
		addUser(out.Penalties[i].CreatedBy)
	}
	for i := range out.Appeals {
		addUser(out.Appeals[i].UserID)
		addUser(out.Appeals[i].HandledBy)
	}
	if len(userIDs) > 0 {
		users, err := s.loadBackupUsers(s.DB.Where("id IN ?", userIDs))
		if err != nil {
			return ErrFromDB(err, "导出用户失败")
		}
		out.Users = users
	}
	return nil
}

// exportWindowBackup 按 created_at 的时间窗裁剪十四张表。
//
// team_members 没有 created_at：跟随「所属战队」的时间窗导出（见下）。
// 为什么不是按「关联赛事」：from/to 是跨赛事的增量窗口，没有单场赛事可挂；
// 按队伍走才能保证「导出的成员一定有对应的队伍」，否则恢复时
// team_members.user_id / team_id 会指向备份里不存在的行。
//
// 严格按各表自身 created_at 裁剪：窗口之前建的队伍 / 用户 / 赛事不会为了
// 引用完整性被额外补进来。这是与 tournamentId 模式的区别 ——
// tournamentId 明确承诺「含相关队伍」，from/to 只承诺时间窗；
// 如果恢复报「引用了备份中不存在的用户 / 战队 / 赛事」，
// 应改用整库导出或按赛事导出（见 restoreStep 的 isMissingReferenceError）。
func (s *Service) exportWindowBackup(out *PartialBackupExport, from, to *time.Time) error {
	users, err := s.loadBackupUsers(
		applyBackupWindow(s.DB.Model(&model.User{}), "users.created_at", from, to))
	if err != nil {
		return ErrFromDB(err, "导出用户失败")
	}
	out.Users = users
	if err := applyBackupWindow(s.DB.Model(&model.Team{}), "teams.created_at", from, to).
		Order("id").Find(&out.Teams).Error; err != nil {
		return ErrFromDB(err, "导出战队失败")
	}
	teamIDs := make([]string, 0, len(out.Teams))
	for i := range out.Teams {
		teamIDs = append(teamIDs, out.Teams[i].ID)
	}
	if len(teamIDs) > 0 {
		if err := s.DB.Where("team_id IN ?", teamIDs).
			Order("id").Find(&out.TeamMembers).Error; err != nil {
			return ErrFromDB(err, "导出战队成员失败")
		}
	}
	if err := applyBackupWindow(s.DB.Model(&model.Tournament{}), "tournaments.created_at", from, to).
		Order("id").Find(&out.Tournaments).Error; err != nil {
		return ErrFromDB(err, "导出赛事失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.Registration{}), "registrations.created_at", from, to).
		Order("id").Find(&out.Registrations).Error; err != nil {
		return ErrFromDB(err, "导出报名失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.Match{}), "matches.created_at", from, to).
		Order("id").Find(&out.Matches).Error; err != nil {
		return ErrFromDB(err, "导出单局失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.MatchResult{}), "match_results.created_at", from, to).
		Order("id").Find(&out.MatchResults).Error; err != nil {
		return ErrFromDB(err, "导出成绩失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.NewsPost{}), "news_posts.created_at", from, to).
		Order("id").Find(&out.News).Error; err != nil {
		return ErrFromDB(err, "导出资讯失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.Feedback{}), "feedbacks.created_at", from, to).
		Order("id").Find(&out.Feedback).Error; err != nil {
		return ErrFromDB(err, "导出反馈失败")
	}
	// 判罚与申诉按各自 created_at 裁剪：它们同样是「发生了什么」的事实记录。
	// 这一点与报名/成绩一样有一个已知取舍：窗口之外创建的判罚不会为了
	// 「让申诉的外键有父」被补进来，恢复时会以 23503 逐条拒绝并提示改用整库导出
	// （见 restoreStep 的 isMissingReferenceError）。
	if err := applyBackupWindow(s.DB.Model(&model.Penalty{}), "penalties.created_at", from, to).
		Order("id").Find(&out.Penalties).Error; err != nil {
		return ErrFromDB(err, "导出判罚失败")
	}
	if err := applyBackupWindow(s.DB.Model(&model.Appeal{}), "appeals.created_at", from, to).
		Order("id").Find(&out.Appeals).Error; err != nil {
		return ErrFromDB(err, "导出申诉失败")
	}
	// 站点配置与角色权限整表带上（不按时间窗裁）：
	// settings / role_permissions 只有 updated_at，没有「什么时候发生」的语义；
	// 它们是「站点现在是什么样」的当前状态（几十到几百行），不属于某个窗口里的事件。
	// 如果按 updated_at 裁，一次增量恢复会拿到「有角色权限、却没有对应角色定义」
	// 的半张权限矩阵；整表带上才能让恢复出来的站点配置与导出时一致。
	if err := s.DB.Order("key").Find(&out.Settings).Error; err != nil {
		return ErrFromDB(err, "导出站点设置失败")
	}
	if err := s.DB.Order("role").Order("permission").
		Find(&out.RolePerms).Error; err != nil {
		return ErrFromDB(err, "导出角色权限失败")
	}
	if err := s.DB.Order("key").Find(&out.Roles).Error; err != nil {
		return ErrFromDB(err, "导出角色定义失败")
	}
	return nil
}

// RestoreBackup 从备份合并恢复（mode=merge）：按 id 只插入不存在的记录。
//
// 三个硬约束，缺一个都会把线上数据毁掉：
//  1. 整份一个事务：任何一条插入失败都回滚，绝不留下「一半恢复」的库；
//  2. 只插入不存在的 id（merge）：恢复是「补齐缺失」，不是「覆盖线上」——
//     覆盖模式会让一份旧备份把线上最新的报名/成绩静默改回去；
//  3. 表名白名单 + 逐条 id 校验：未知表名一律 400，而不是「读到了就插」。
//
// 密码的处理分两种（见 prepareRestoreUsers）：
//   - v2 备份带 passwordHash：原样写回 —— 恢复后大家用的还是原来的密码；
//   - v1 备份没有哈希：给这些账号生成随机密码，并在 note 里提示需重置。
//
// 部分表的文件同样能恢复（这是按表导出的另一半）：文件里出现哪几张表就恢复哪几张，
// 缺的表直接跳过、结果里那几张表保持 0（见 decodeBackupTables / newRestoreResult）。
// 唯一要运营自己负责的是父子关系：只导了报名、没导战队 / 赛事的话，
// 每条报名都会缺父行，整份按 409 回滚并提示改用完整备份（见 missingParentConflict）。
//
// 权限：超管（backup.restore）。恢复会新建账号与赛事、替换现有账号的密码，
// 属于「能改结构」的运维动作，与「批量删用户」同级别；导出（只读）只要求 staff。
func (s *Service) RestoreBackup(actor *model.User, mode string, data []byte) (*RestoreResult, error) {
	plan, err := s.decodeRestoreInput(actor, mode, data)
	if err != nil {
		return nil, err
	}
	// 哈希在事务开始之前处理：bcrypt 是纯 CPU 动作，放进事务里
	// 只会白白占着一条数据库连接（几千个用户就是几秒的空转）。
	var generated map[string]bool
	plan.Users.items, generated, err = prepareRestoreUsers(plan.Users.items)
	if err != nil {
		return nil, err
	}

	result := newRestoreResult()
	var resetUsers int
	if err := s.DB.Transaction(func(tx *gorm.DB) error {
		var txErr error
		resetUsers, txErr = restoreAll(tx, plan, result, generated)
		return txErr
	}); err != nil {
		return nil, ErrFromDB(err, "恢复备份失败")
	}

	// 只提示「真正新建、且拿到随机密码」的账号：
	// 被跳过的账号保留着自己的密码，带哈希的备份恢复后也还是原密码 ——
	// 让它们去排队等管理员重置只是白跑。
	if resetUsers > 0 {
		result.Note = fmt.Sprintf(
			"已为 %d 个恢复出来的账号生成随机占位密码（备份里没有密码哈希）：这些账号需由管理员在后台逐个重置后才能登录",
			resetUsers)
	}
	// v33 · E-4：恢复完各表行数全变了，主动清掉预估缓存——
	// 否则 5 分钟 TTL 内的旧值会把「恢复前的规模」继续报给运营。
	backupEstimateCache.mu.Lock()
	backupEstimateCache.rows = make(map[string]backupEstimateEntry)
	backupEstimateCache.mu.Unlock()
	return result, nil
}

// PreviewRestoreBackup 是恢复的「试运行」：只算差异，不写库、不发通知、不写审计。
//
// 与 RestoreBackup 共用同一套校验（decodeRestoreInput），因此预览能拦下
// 版本不对 / 未知表 / 缺 id / 超过 20 MB 这些整批级错误 —— 不会出现
// 「预览通过、真恢复 400」的错位。
//
// 为什么不生成随机密码：预览不插入用户，bcrypt 只是白白烧 CPU；
// 这也是「dryRun 不写库」的一部分（不产生任何副作用）。
func (s *Service) PreviewRestoreBackup(actor *model.User, mode string, data []byte) (*RestorePreview, error) {
	plan, err := s.decodeRestoreInput(actor, mode, data)
	if err != nil {
		return nil, err
	}
	differences, err := s.restoreDifferences(plan)
	if err != nil {
		return nil, err
	}
	return &RestorePreview{Differences: differences}, nil
}

// decodeRestoreInput 是恢复 / 试运行共用的校验 + 解码入口。
//
// 顺序就是用户会依次撞上的顺序：权限 → 模式 → 体积 → JSON 形态 → 版本 → 表。
// 所有整批级拒绝都在这里返回，真正落库前不再有「这条数据可能不合法」的悬念。
func (s *Service) decodeRestoreInput(actor *model.User, mode string, data []byte) (*restorePlan, error) {
	if err := AuthorizeSuperAdmin(actor); err != nil {
		return nil, err
	}
	if _, err := normalizeRestoreMode(mode); err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, BadRequest("缺少备份数据（data）")
	}
	if int64(len(data)) > MaxRestoreJSONBytes {
		return nil, E(http.StatusRequestEntityTooLarge, "payload_too_large",
			"备份数据超过 %d MB，请拆分成多份后再恢复", MaxRestoreJSONBytes>>20)
	}

	// 三种文件形态都认：后台导出的文件、被包了一层的整包响应、手写的平铺快照。
	// 只认一种会让「前端放行、后端 400」—— 运营只会以为自己的文件坏了。
	envelope, err := normalizeRestorePayload(data)
	if err != nil {
		return nil, err
	}
	// 版本策略：接受「当前版本」与「上一代」，空版本号按当前版本处理（手写快照）。
	// 空版本必须放行：手写的平铺快照里通常没有 version，把它当错误会让
	// 「只改几行再贴回来」这件最常用的事直接失败（见 flatBackupEnvelope）。
	if version := strings.TrimSpace(envelope.Version); version != "" &&
		version != backupVersion && version != backupVersionLegacy {
		return nil, BadRequest("不支持的备份版本：%s（当前认 %s 与 %s）",
			version, backupVersion, backupVersionLegacy)
	}
	return decodeBackupTables(envelope.Tables)
}

// restorePreviewSamples 是差异里每张表最多带几个样例 id。
const restorePreviewSamples = 5

// restoreDifferences 逐表算出「会插入几条 / 会跳过几条」。
//
// 只回答 id 是否已存在，不模拟外键：真正的恢复可能因为「报名引用了
// 备份里没有的队伍」而整份 409，但那需要逐条试插才能知道；
// 预览保持只读，把「哪些 id 已经有了」先说清楚，别让运营以为预览能替代恢复。
func (s *Service) restoreDifferences(plan *restorePlan) ([]RestoreDiff, error) {
	out := make([]RestoreDiff, 0, len(backupTableKeys))
	userDiff, err := previewRestoreTable(s.DB, backupTableUsers, "用户", plan.Users,
		func(u *model.User) string { return u.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, userDiff)
	teamDiff, err := previewRestoreTable(s.DB, backupTableTeams, "战队", plan.Teams,
		func(t *model.Team) string { return t.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, teamDiff)
	memberDiff, err := previewRestoreTable(s.DB, backupTableTeamMembers, "战队成员", plan.TeamMembers,
		func(m *model.TeamMember) string { return m.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, memberDiff)
	tournamentDiff, err := previewRestoreTable(s.DB, backupTableTournaments, "赛事", plan.Tournaments,
		func(t *model.Tournament) string { return t.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, tournamentDiff)
	registrationDiff, err := previewRestoreTable(s.DB, backupTableRegistrations, "报名", plan.Registrations,
		func(r *model.Registration) string { return r.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, registrationDiff)
	matchDiff, err := previewRestoreTable(s.DB, backupTableMatches, "单局", plan.Matches,
		func(m *model.Match) string { return m.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, matchDiff)
	resultDiff, err := previewRestoreTable(s.DB, backupTableMatchResults, "成绩", plan.MatchResults,
		func(r *model.MatchResult) string { return r.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, resultDiff)
	newsDiff, err := previewRestoreTable(s.DB, backupTableNews, "资讯", plan.News,
		func(p *model.NewsPost) string { return p.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, newsDiff)
	feedbackDiff, err := previewRestoreTable(s.DB, backupTableFeedback, "反馈", plan.Feedback,
		func(f *model.Feedback) string { return f.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, feedbackDiff)
	penaltyDiff, err := previewRestoreTable(s.DB, backupTablePenalties, "判罚", plan.Penalties,
		func(p *model.Penalty) string { return p.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, penaltyDiff)
	appealDiff, err := previewRestoreTable(s.DB, backupTableAppeals, "申诉", plan.Appeals,
		func(a *model.Appeal) string { return a.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, appealDiff)
	settingDiff, err := previewRestoreKeyedTable(s.DB, backupTableSettings, "站点设置", "key", plan.Settings,
		func(setting *model.Setting) string { return setting.Key })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, settingDiff)
	rolePermDiff, err := previewRestoreRolePermissions(s.DB, plan.RolePerms)
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, rolePermDiff)
	roleDiff, err := previewRestoreKeyedTable(s.DB, backupTableRoles, "角色定义", "key", plan.Roles,
		func(role *model.RoleDefinition) string { return role.Key })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, roleDiff)
	// 波 P12：功能九表的预览。
	appDiff, err := previewRestoreTable(s.DB, backupTableTournamentApplications, "办赛申请", plan.TournamentApplications,
		func(a *model.TournamentApplication) string { return a.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, appDiff)
	inviteDiff, err := previewRestoreTable(s.DB, backupTableTournamentTeamInvites, "赛事队邀", plan.TournamentTeamInvites,
		func(i *model.TournamentTeamInvite) string { return i.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, inviteDiff)
	annDiff, err := previewRestoreTable(s.DB, backupTableAnnouncements, "公告", plan.Announcements,
		func(a *model.Announcement) string { return a.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, annDiff)
	notifDiff, err := previewRestoreTable(s.DB, backupTableNotifications, "通知", plan.Notifications,
		func(n *model.Notification) string { return n.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, notifDiff)
	auditDiff, err := previewRestoreTable(s.DB, backupTableAuditLogs, "审计日志", plan.AuditLogs,
		func(a *model.AuditLog) string { return a.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, auditDiff)
	voteDiff, err := previewRestoreTable(s.DB, backupTableCasualVotes, "娱乐投票", plan.CasualVotes,
		func(v *model.CasualVote) string { return v.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, voteDiff)
	specDiff, err := previewRestoreTable(s.DB, backupTableSpectatorApplications, "观战申请", plan.SpectatorApplications,
		func(s *model.SpectatorApplication) string { return s.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, specDiff)
	pickDiff, err := previewRestoreTable(s.DB, backupTableLandingPicks, "落点选择", plan.LandingPicks,
		func(p *model.LandingPick) string { return p.ID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, pickDiff)
	progressDiff, err := previewRestoreKeyedTable(s.DB, backupTableLandingProgress, "选点进度", "tournament_id", plan.LandingProgress,
		func(p *model.LandingProgress) string { return p.TournamentID })
	if err != nil {
		return nil, err
	}
	out = appendRestoreDiff(out, progressDiff)
	return out, nil
}

// appendRestoreDiff 只把真正有差异的表放进预览：十四张表全列一遍、
// 每行都是 0/0，只会让运营在一屏零里找那一行真正相关的差异。
func appendRestoreDiff(out []RestoreDiff, diff RestoreDiff) []RestoreDiff {
	if diff.Missing == 0 && diff.Existing == 0 {
		return out
	}
	return append(out, diff)
}

// previewRestoreTable 查一张表的 id 是否已存在，再交给 buildRestoreDiff 组装。
//
// 与 restoreStep 同一套「一次 IN 查完」：1000 条报名逐条 First 就是 1000 次往返，
// 而预览只需要知道哪些 id 已经有了。
func previewRestoreTable[T any](
	db *gorm.DB,
	table, label string,
	batch restoreBatch[T],
	id func(*T) string,
) (RestoreDiff, error) {
	if len(batch.items) == 0 {
		return buildRestoreDiff(table, batch, nil, id), nil
	}
	ids := make([]string, 0, len(batch.items))
	for i := range batch.items {
		ids = append(ids, id(&batch.items[i]))
	}
	existing, err := existingRestoreIDs[T](db, ids)
	if err != nil {
		return RestoreDiff{}, ErrFromDB(err, fmt.Sprintf("读取「%s」已有记录失败", label))
	}
	return buildRestoreDiff(table, batch, existing, id), nil
}

// previewRestoreKeyedTable 预览「主键是 key 的表」（settings / roles）。
//
// 为什么不复用 previewRestoreTable：它按 id 查（existingRestoreIDs 里是
// Select("id")），而这两张表的主键是 key —— 按 id 查会在 SQL 层直接报
// 「列 id 不存在」。预览与恢复必须用同一套主键口径，否则 dryRun 先崩。
func previewRestoreKeyedTable[T any](
	db *gorm.DB,
	table, label, keyColumn string,
	batch restoreBatch[T],
	key func(*T) string,
) (RestoreDiff, error) {
	if len(batch.items) == 0 {
		return buildRestoreDiff(table, batch, nil, key), nil
	}
	keys := make([]string, 0, len(batch.items))
	for i := range batch.items {
		keys = append(keys, key(&batch.items[i]))
	}
	existing, err := existingRestoreKeys[T](db, keyColumn, keys)
	if err != nil {
		return RestoreDiff{}, ErrFromDB(err, fmt.Sprintf("读取「%s」已有记录失败", label))
	}
	return buildRestoreDiff(table, batch, existing, key), nil
}

// previewRestoreRolePermissions 预览 role_permissions：主键是 (role, permission)。
//
// 为什么整表读进来比对：SQL 没有「行值 IN」的写法，而这张表只有
// 「内置 5 角色 × 十几个键 + 自建角色」的量级（几十到几百行）；
// 整表读一次比拼一个几百项的 OR 条件更稳，也不会撞到驱动的参数上限。
func previewRestoreRolePermissions(
	db *gorm.DB,
	batch restoreBatch[model.RolePermission],
) (RestoreDiff, error) {
	key := func(r *model.RolePermission) string {
		return rolePermissionKey(r.Role, r.Permission)
	}
	if len(batch.items) == 0 {
		// 空的表不查库：裁剪快照通常没有这张表，预览不该为此整表读一次。
		return buildRestoreDiff(backupTableRolePerms, batch, nil, key), nil
	}
	existing, err := existingRolePermissionKeys(db)
	if err != nil {
		return RestoreDiff{}, ErrFromDB(err, "读取「角色权限」已有记录失败")
	}
	return readableRolePermDiff(buildRestoreDiff(backupTableRolePerms, batch, existing, key)), nil
}

// readableRolePermDiff 把 role_permissions 的复合键样例换成可读形式。
//
// 比较键用 NUL 分隔（两列里都不可能出现 NUL，所以不会撞键），
// 但样例是给人看的：直接把 NUL 塞进预览，前端只会渲染成
// "organizerbackup.read" 这种糊在一起的样子。
// 只改样例展示，missing / existing 的计数仍然按原键算。
func readableRolePermDiff(diff RestoreDiff) RestoreDiff {
	for i := range diff.MissingIDs {
		diff.MissingIDs[i] = strings.ReplaceAll(diff.MissingIDs[i], "\x00", " → ")
	}
	for i := range diff.ExistingIDs {
		diff.ExistingIDs[i] = strings.ReplaceAll(diff.ExistingIDs[i], "\x00", " → ")
	}
	return diff
}

// buildRestoreDiff 把「备份里有哪些 id、库里已有哪些 id」折成差异行（纯函数）。
//
// 表内重复的 id 也计入 existing：恢复时那几条同样会被跳过，
// 预览要回答的是「这次恢复会发生什么」，不是「库里原本有几条」。
func buildRestoreDiff[T any](
	table string,
	batch restoreBatch[T],
	existing map[string]bool,
	id func(*T) string,
) RestoreDiff {
	diff := RestoreDiff{Table: table, Existing: batch.duplicated}
	for i := range batch.items {
		itemID := id(&batch.items[i])
		if existing[itemID] {
			diff.Existing++
			if len(diff.ExistingIDs) < restorePreviewSamples {
				diff.ExistingIDs = append(diff.ExistingIDs, itemID)
			}
			continue
		}
		diff.Missing++
		if len(diff.MissingIDs) < restorePreviewSamples {
			diff.MissingIDs = append(diff.MissingIDs, itemID)
		}
	}
	return diff
}

// normalizeRestoreMode 归一恢复模式：目前只支持 merge（只补缺失、不覆盖线上）。
//
// 空串按 merge 处理（前端「恢复」按钮默认就是它），其它值一律 400：
// 如果静默把 "replace" 当成 merge，运营会以为自己的覆盖动作生效了，
// 而线上数据其实一条都没被改。
func normalizeRestoreMode(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "merge":
		return "merge", nil
	default:
		return "", BadRequest("mode 只能是 merge（覆盖模式会把线上数据静默改写，暂不提供）")
	}
}

// unwrapBackupEnvelope 兼容「把整包响应贴回来」：{data: {version, tables}} → {version, tables}。
//
// 只在「外层没有 tables、内层有 tables」时才剥：一个正常的备份对象不会
// 恰好带一个内容形如备份的 data 字段（备份里没有这张表），所以不会误剥。
func unwrapBackupEnvelope(data []byte) (backupEnvelope, bool) {
	var wrapper struct {
		Data backupEnvelope `json:"data"`
	}
	if err := json.Unmarshal(data, &wrapper); err != nil {
		return backupEnvelope{}, false
	}
	if len(wrapper.Data.Tables) == 0 {
		return backupEnvelope{}, false
	}
	return wrapper.Data, true
}

// normalizeRestorePayload 把三种备份文件形态归一成 {version, tables}。
//
// 为什么认三种：导入框同时接受「后台导出的文件」（1）、「整包响应」（2）
// 和手写的「只有几张表」的快照（3）—— 后端必须跟上，否则前端放行、后端 400，
// 运营只会以为自己的文件坏了，而重新导出一遍也一样过不去。
//
//  1. {version, exportedAt, tables}          —— GET /api/admin/backup 的原样输出
//  2. {data: <形态 1>}                        —— 下载时用了会 unwrap 的 api helper
//  3. {users: [...], teams: [...], version?}  —— 手写的平铺快照
func normalizeRestorePayload(data []byte) (backupEnvelope, error) {
	var envelope backupEnvelope
	if err := json.Unmarshal(data, &envelope); err != nil {
		return backupEnvelope{}, BadRequest("备份数据不是合法的 JSON")
	}
	if len(envelope.Tables) > 0 {
		return envelope, nil
	}
	if unwrapped, ok := unwrapBackupEnvelope(data); ok {
		return unwrapped, nil
	}
	return flatBackupEnvelope(data)
}

// flatBackupEnvelope 把「手写的平铺快照」归一成 {version, tables}。
//
// 顶层只允许「表名 + version / exportedAt」：别的键仍然按未知表 400 ——
// 否则拼错的 "feebacks" 会被当成噪声忽略，而那张表其实一条都没恢复。
func flatBackupEnvelope(data []byte) (backupEnvelope, error) {
	var flat map[string]json.RawMessage
	if err := json.Unmarshal(data, &flat); err != nil {
		return backupEnvelope{}, BadRequest("备份数据不是合法的 JSON")
	}
	tables := make(map[string]json.RawMessage, len(backupTableKeys))
	version := ""
	for key, payload := range flat {
		switch {
		case backupTableKnown(key):
			tables[key] = payload
		case key == "version":
			// 平铺形态里的 version 是可选元数据，不是一张表。
			var value string
			if err := json.Unmarshal(payload, &value); err == nil {
				version = value
			}
		case key == "exportedAt":
			// 同样是元数据：恢复不依赖「备份是什么时候导的」。
		default:
			return backupEnvelope{}, BadRequest("未知的表：%s（可用：%s）",
				key, strings.Join(backupTableKeys, ", "))
		}
	}
	if len(tables) == 0 {
		return backupEnvelope{}, BadRequest("备份数据里没有 tables")
	}
	return backupEnvelope{Version: version, Tables: tables}, nil
}

// decodeBackupTables 按白名单解析十四张表（纯函数，不碰数据库）。
//
// 未知表名一律 400 而不是静默忽略：静默忽略会让「恢复成功」的提示与真实
// 结果不一致 —— 运营以为那张表也回来了，其实一个字节都没读；
// 而把拼错的表名（"feebacks"）当空表处理，更会让人以为「备份里本来就没数据」。
func decodeBackupTables(raw map[string]json.RawMessage) (*restorePlan, error) {
	if len(raw) == 0 {
		return nil, BadRequest("备份数据里没有 tables")
	}
	for key := range raw {
		if !backupTableKnown(key) {
			return nil, BadRequest("未知的表：%s（可用：%s）", key, strings.Join(backupTableKeys, ", "))
		}
	}

	plan := &restorePlan{}
	var err error
	// users 先按文件形状（BackupUser，带 passwordHash）解码，再折回 model.User：
	// 恢复与预览都只面对模型类型，文件形状不会漏到事务那一层。
	users, err := decodeRestoreTable(raw, backupTableUsers, "用户", func(u *BackupUser) string {
		return u.ID
	})
	if err != nil {
		return nil, err
	}
	if err := validateBackupUsers(users.items); err != nil {
		return nil, err
	}
	plan.Users = restoreBatch[model.User]{
		items:      backupModelsFromUsers(users.items),
		duplicated: users.duplicated,
	}
	if plan.Teams, err = decodeRestoreTable(raw, backupTableTeams, "战队", func(t *model.Team) string {
		return t.ID
	}); err != nil {
		return nil, err
	}
	if plan.TeamMembers, err = decodeRestoreTable(raw, backupTableTeamMembers, "战队成员",
		func(m *model.TeamMember) string { return m.ID }); err != nil {
		return nil, err
	}
	if plan.Tournaments, err = decodeRestoreTable(raw, backupTableTournaments, "赛事",
		func(t *model.Tournament) string { return t.ID }); err != nil {
		return nil, err
	}
	if plan.Registrations, err = decodeRestoreTable(raw, backupTableRegistrations, "报名",
		func(r *model.Registration) string { return r.ID }); err != nil {
		return nil, err
	}
	if plan.Matches, err = decodeRestoreTable(raw, backupTableMatches, "单局",
		func(m *model.Match) string { return m.ID }); err != nil {
		return nil, err
	}
	if plan.MatchResults, err = decodeRestoreTable(raw, backupTableMatchResults, "成绩",
		func(r *model.MatchResult) string { return r.ID }); err != nil {
		return nil, err
	}
	if plan.News, err = decodeRestoreTable(raw, backupTableNews, "资讯", func(p *model.NewsPost) string {
		return p.ID
	}); err != nil {
		return nil, err
	}
	if plan.Feedback, err = decodeRestoreTable(raw, backupTableFeedback, "反馈",
		func(f *model.Feedback) string { return f.ID }); err != nil {
		return nil, err
	}
	if plan.Penalties, err = decodeRestoreTable(raw, backupTablePenalties, "判罚",
		func(p *model.Penalty) string { return p.ID }); err != nil {
		return nil, err
	}
	if plan.Appeals, err = decodeRestoreTable(raw, backupTableAppeals, "申诉",
		func(a *model.Appeal) string { return a.ID }); err != nil {
		return nil, err
	}
	// 配置三张表的主键不是 id（settings / roles 是 key、rolePermissions 是
	// (role, permission)）：用 decodeRestoreKeyedTable 按各自的键去重。
	if plan.Settings, err = decodeRestoreKeyedTable(raw, backupTableSettings, "站点设置",
		func(setting *model.Setting) string { return setting.Key }); err != nil {
		return nil, err
	}
	if plan.RolePerms, err = decodeRestoreKeyedTable(raw, backupTableRolePerms, "角色权限",
		func(r *model.RolePermission) string { return rolePermissionKey(r.Role, r.Permission) }); err != nil {
		return nil, err
	}
	if plan.Roles, err = decodeRestoreKeyedTable(raw, backupTableRoles, "角色定义",
		func(role *model.RoleDefinition) string { return role.Key }); err != nil {
		return nil, err
	}
	// 波 P12：功能九表。landingProgress 的主键是 tournament_id（没有 id 列），
	// 走 keyed 解码；其余八张都是普通 uuid 主键。
	if plan.TournamentApplications, err = decodeRestoreTable(raw, backupTableTournamentApplications, "办赛申请",
		func(a *model.TournamentApplication) string { return a.ID }); err != nil {
		return nil, err
	}
	if plan.TournamentTeamInvites, err = decodeRestoreTable(raw, backupTableTournamentTeamInvites, "赛事队邀",
		func(i *model.TournamentTeamInvite) string { return i.ID }); err != nil {
		return nil, err
	}
	if plan.Announcements, err = decodeRestoreTable(raw, backupTableAnnouncements, "公告",
		func(a *model.Announcement) string { return a.ID }); err != nil {
		return nil, err
	}
	if plan.Notifications, err = decodeRestoreTable(raw, backupTableNotifications, "通知",
		func(n *model.Notification) string { return n.ID }); err != nil {
		return nil, err
	}
	if plan.AuditLogs, err = decodeRestoreTable(raw, backupTableAuditLogs, "审计日志",
		func(a *model.AuditLog) string { return a.ID }); err != nil {
		return nil, err
	}
	if plan.CasualVotes, err = decodeRestoreTable(raw, backupTableCasualVotes, "娱乐投票",
		func(v *model.CasualVote) string { return v.ID }); err != nil {
		return nil, err
	}
	if plan.SpectatorApplications, err = decodeRestoreTable(raw, backupTableSpectatorApplications, "观战申请",
		func(s *model.SpectatorApplication) string { return s.ID }); err != nil {
		return nil, err
	}
	if plan.LandingPicks, err = decodeRestoreTable(raw, backupTableLandingPicks, "落点选择",
		func(p *model.LandingPick) string { return p.ID }); err != nil {
		return nil, err
	}
	if plan.LandingProgress, err = decodeRestoreKeyedTable(raw, backupTableLandingProgress, "选点进度",
		func(p *model.LandingProgress) string { return p.TournamentID }); err != nil {
		return nil, err
	}
	sanitizeRestorePlan(plan)
	return plan, nil
}

// backupTableKnown 判断表名是否在白名单里。
func backupTableKnown(key string) bool {
	for _, known := range backupTableKeys {
		if key == known {
			return true
		}
	}
	return false
}

// decodeRestoreTable 解码一张表，并做「缺 id / id 非法 / 表内重复」的校验。
//
// id 校验必须在写入之前：这几张表的主键是 uuid 列，拿 "abc" 去插入会被
// Postgres 以 22P02 顶回来 —— 那时整份事务已经回滚，运营只会看到一句
// 「恢复失败：invalid input syntax for type uuid」，根本不知道该改哪一条。
func decodeRestoreTable[T any](tables map[string]json.RawMessage, key, label string, id func(*T) string) (restoreBatch[T], error) {
	var batch restoreBatch[T]
	payload, ok := tables[key]
	if !ok {
		// 只恢复部分表是合法的：备份可以按表裁剪（比如只搬一场赛事）。
		return batch, nil
	}
	var items []T
	if err := json.Unmarshal(payload, &items); err != nil {
		return batch, BadRequest("「%s」必须是数组", label)
	}

	seen := make(map[string]bool, len(items))
	batch.items = make([]T, 0, len(items))
	for i := range items {
		rawID := id(&items[i])
		if strings.TrimSpace(rawID) == "" {
			return batch, BadRequest("「%s」第 %d 条缺少 id", label, i+1)
		}
		if !bulkIDIsUUID(rawID) {
			return batch, BadRequest("「%s」第 %d 条的 id 不是合法 UUID：%s", label, i+1, rawID)
		}
		if seen[rawID] {
			// 表内同一个 id 出现两次：只插第一条，其余按「已存在」跳过。
			// 继续插会撞主键并让整份回滚，而恢复的语义是「尽量补齐缺失」。
			batch.duplicated++
			continue
		}
		seen[rawID] = true
		batch.items = append(batch.items, items[i])
	}
	return batch, nil
}

// decodeRestoreKeyedTable 解码一张「主键不是 id」的表（settings / roles / rolePermissions）。
//
// 与 decodeRestoreTable 的差别只有两条：不校验 UUID（key 是自由字符串），
// 以及错误文案说「缺少 key」而不是「缺少 id」。
// 为什么仍然单独一个函数：拿这两张表去走 decodeRestoreTable 会在
// 「id 不是合法 UUID」那一步把合法文件判成 400（key 本来就不是 UUID）。
func decodeRestoreKeyedTable[T any](
	tables map[string]json.RawMessage,
	key, label string,
	field func(*T) string,
) (restoreBatch[T], error) {
	var batch restoreBatch[T]
	payload, ok := tables[key]
	if !ok {
		// 只恢复部分表是合法的：备份可以按表裁剪（比如只搬一场赛事）。
		return batch, nil
	}
	var items []T
	if err := json.Unmarshal(payload, &items); err != nil {
		return batch, BadRequest("「%s」必须是数组", label)
	}

	seen := make(map[string]bool, len(items))
	batch.items = make([]T, 0, len(items))
	for i := range items {
		rawKey := field(&items[i])
		if strings.TrimSpace(rawKey) == "" {
			return batch, BadRequest("「%s」第 %d 条缺少 key", label, i+1)
		}
		if seen[rawKey] {
			// 表内同一个 key 出现两次：只留第一条，其余按「已存在」跳过。
			// 继续插会撞主键并让整份回滚，而恢复的语义是「尽量补齐缺失」。
			batch.duplicated++
			continue
		}
		seen[rawKey] = true
		batch.items = append(batch.items, items[i])
	}
	return batch, nil
}

// sanitizeRestorePlan 清掉各行内联的关联对象。
//
// 为什么必须清：GORM 的 Create 默认会把非 nil 的关联一起 upsert ——
// 一份备份里若带着 team.members / match.results / registration.team，
// 恢复就会「顺手」把成员塞进别的队伍、把成绩写到别的局上；
// 恢复的语义是「按表还原」，归属关系只认 teamMembers / matchResults 两张表。
func sanitizeRestorePlan(plan *restorePlan) {
	for i := range plan.Teams.items {
		plan.Teams.items[i].Members = nil
	}
	for i := range plan.TeamMembers.items {
		plan.TeamMembers.items[i].User = nil
	}
	for i := range plan.Registrations.items {
		plan.Registrations.items[i].Team = nil
		plan.Registrations.items[i].Tournament = nil
	}
	for i := range plan.Matches.items {
		plan.Matches.items[i].Results = nil
	}
	// 申诉带着 penalty / user 两个关联：不清的话，恢复申诉会顺手
	// 把一条判罚 / 一个用户 upsert 进来（连带改掉线上已有的同名行）。
	for i := range plan.Appeals.items {
		plan.Appeals.items[i].Penalty = nil
		plan.Appeals.items[i].User = nil
	}
	// 波 P12：功能表里的关联同理——队邀带着 tournament/team、观战与
	// 娱乐投票带着 user，不清的话恢复时会把父行顺手 upsert 进来。
	for i := range plan.TournamentTeamInvites.items {
		plan.TournamentTeamInvites.items[i].Tournament = nil
		plan.TournamentTeamInvites.items[i].Team = nil
	}
	for i := range plan.SpectatorApplications.items {
		plan.SpectatorApplications.items[i].User = nil
	}
	for i := range plan.CasualVotes.items {
		plan.CasualVotes.items[i].User = nil
	}
}

// prepareRestoreUsers 只给「旧备份里没有哈希」的账号生成随机占位密码。
//
// 为什么不再无脑重置：全站备份的价值就是「恢复之后大家还能用原来的密码登录」。
// 恢复出来的每个账号都只能靠管理员在后台逐个重置（本仓库没有自助找回流程），
// 上万人的重置队列比备份本身更糟；v2 备份带着 passwordHash，这里就原样保留
// （见 backupModelsFromUsers）。
//
// 为什么仍然保留随机密码：v1 备份没有 passwordHash 这一列，
// 而 users.password_hash 是 NOT NULL —— 空串既插不进去、也永远无法登录；
// 只能生成一个谁都不知道的随机占位密码 + 正常哈希，再由管理员在后台
// 重置一次即可把账号交回本人（PATCH /api/admin/users/:id/password）。
//
// 返回 generated（本次真正生成过随机密码的用户 id）：
// 落库之后要把它与「真正新建的用户」求交集，才能只提示那几个人去重置；
// 被跳过的账号保留着自己的密码，带哈希的备份恢复后也还是原密码。
//
// 为什么用 bcrypt.MinCost：这些密码不是任何人选的、也没有人知道，
// 攻击者面对的是 16 字符的随机串，本来就不可能暴力枚举；
// 用 MinCost 才能让上万条用户的重置保持在秒级，而不是把一次运维动作
// 拖成十几分钟的 CPU 占满（DefaultCost 每条约 100 ms）。
func prepareRestoreUsers(items []model.User) ([]model.User, map[string]bool, error) {
	out := make([]model.User, len(items))
	copy(out, items)
	generated := make(map[string]bool, len(out))
	for i := range out {
		// 带哈希的行原样保留：这就是「恢复后能用原密码登录」的那批。
		if strings.TrimSpace(out[i].PasswordHash) != "" {
			continue
		}
		password, err := randomRestorePassword()
		if err != nil {
			return nil, nil, E(http.StatusInternalServerError, "random_error", "生成随机密码失败")
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
		if err != nil {
			return nil, nil, E(http.StatusInternalServerError, "hash_error", "生成密码哈希失败")
		}
		out[i].PasswordHash = string(hash)
		generated[out[i].ID] = true
	}
	return out, generated, nil
}

// randomRestorePassword 生成一个 16 字符的随机密码（base64url，无填充）。
func randomRestorePassword() (string, error) {
	buf := make([]byte, backupUserPasswordBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// newRestoreResult 造一份「十四个键都在、数值为 0」的结果。
func newRestoreResult() *RestoreResult {
	result := &RestoreResult{
		Inserted: make(map[string]int, len(backupTableKeys)),
		Skipped:  make(map[string]int, len(backupTableKeys)),
	}
	for _, key := range backupTableKeys {
		result.Inserted[key] = 0
		result.Skipped[key] = 0
	}
	return result
}

// restoreAll 按「依赖顺序」把十四张表合并进库（users → teams → … → roles）。
//
// 为什么把十四次调用装成切片再循环：每张表的返回要按表名回填到结果里，
// 十四段 if/else 会把「顺序」藏在代码之间；切片让顺序一眼可见，
// 也让「漏掉一张表」变成一眼能看出的缺项。
//
// 返回值 resetUsers 是「本次真的新建、又拿到了随机密码」的账号数：
// 只有它还大于 0 时，回包才提示「需要重置密码」（见 RestoreBackup）。
func restoreAll(
	tx *gorm.DB,
	plan *restorePlan,
	result *RestoreResult,
	generated map[string]bool,
) (resetUsers int, err error) {
	steps := []func() (string, int, int, error){
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "用户", plan.Users,
				func(u *model.User) string { return u.ID }, insertRestoreRows[model.User],
				// 只有这张表要回填「新建了哪几个 id」：密码提示只算这批人。
				func(insertedIDs []string) {
					for _, id := range insertedIDs {
						if generated[id] {
							resetUsers++
						}
					}
				})
			return backupTableUsers, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "战队", plan.Teams,
				func(t *model.Team) string { return t.ID }, insertRestoreRows[model.Team])
			return backupTableTeams, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "战队成员", plan.TeamMembers,
				func(m *model.TeamMember) string { return m.ID }, insertRestoreRows[model.TeamMember])
			return backupTableTeamMembers, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// created_by 是 uuid 列且没有默认值：空串会被 22P02 拒掉，
			// 那几行必须走「省略该列」的插入，让 Postgres 落 NULL。
			insert := insertRestoreRowsOmittingBlank("created_by",
				func(t *model.Tournament) bool { return strings.TrimSpace(t.CreatedBy) == "" })
			inserted, skipped, err := restoreStep(tx, "赛事", plan.Tournaments,
				func(t *model.Tournament) string { return t.ID }, insert)
			return backupTableTournaments, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "报名", plan.Registrations,
				func(r *model.Registration) string { return r.ID }, insertRestoreRows[model.Registration])
			return backupTableRegistrations, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "单局", plan.Matches,
				func(m *model.Match) string { return m.ID }, insertRestoreRows[model.Match])
			return backupTableMatches, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "成绩", plan.MatchResults,
				func(r *model.MatchResult) string { return r.ID }, insertRestoreRows[model.MatchResult])
			return backupTableMatchResults, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// author_id 与 created_by 同病：uuid 列 + 空串会 22P02。
			insert := insertRestoreRowsOmittingBlank("author_id",
				func(p *model.NewsPost) bool { return strings.TrimSpace(p.AuthorID) == "" })
			inserted, skipped, err := restoreStep(tx, "资讯", plan.News,
				func(p *model.NewsPost) string { return p.ID }, insert)
			return backupTableNews, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "反馈", plan.Feedback,
				func(f *model.Feedback) string { return f.ID }, insertRestoreRows[model.Feedback])
			return backupTableFeedback, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// 判罚的对象列（tournament_id / team_id / user_id / created_by）
			// 是可空 uuid 且没有默认值：空串会被 22P02 拒掉，
			// 而「这条判罚只罚了人、没有队」正是人员判罚的常态，
			// 所以这里用 map 逐行省略「这一行没有值的列」（见 insertRestorePenalties）。
			inserted, skipped, err := restoreStep(tx, "判罚", plan.Penalties,
				func(p *model.Penalty) string { return p.ID }, insertRestorePenalties)
			return backupTablePenalties, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "申诉", plan.Appeals,
				func(a *model.Appeal) string { return a.ID }, insertRestoreAppeals)
			return backupTableAppeals, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// settings / roles 的主键是 key、role_permissions 是 (role, permission)：
			// 它们没有 id 列，走「ON CONFLICT DO NOTHING」让数据库自己判重
			// （见 restoreStepByConflict）。
			inserted, skipped, err := restoreStepByConflict(tx, "站点设置", plan.Settings)
			return backupTableSettings, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStepByConflict(tx, "角色权限", plan.RolePerms)
			return backupTableRolePerms, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStepByConflict(tx, "角色定义", plan.Roles)
			return backupTableRoles, inserted, skipped, err
		},
		// 波 P12：功能九表落在事实表之后（它们引用 users/teams/tournaments）。
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "办赛申请", plan.TournamentApplications,
				func(a *model.TournamentApplication) string { return a.ID }, insertRestoreRows[model.TournamentApplication])
			return backupTableTournamentApplications, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "赛事队邀", plan.TournamentTeamInvites,
				func(i *model.TournamentTeamInvite) string { return i.ID }, insertRestoreRows[model.TournamentTeamInvite])
			return backupTableTournamentTeamInvites, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// created_by 是 uuid 且可空：空串会 22P02，逐行省略。
			insert := insertRestoreRowsOmittingBlank("created_by",
				func(a *model.Announcement) bool { return strings.TrimSpace(a.CreatedBy) == "" })
			inserted, skipped, err := restoreStep(tx, "公告", plan.Announcements,
				func(a *model.Announcement) string { return a.ID }, insert)
			return backupTableAnnouncements, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "通知", plan.Notifications,
				func(n *model.Notification) string { return n.ID }, insertRestoreRows[model.Notification])
			return backupTableNotifications, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// actor_id 是 uuid 且可空（系统动作没有操作者）：空串逐行省略。
			insert := insertRestoreRowsOmittingBlank("actor_id",
				func(a *model.AuditLog) bool { return strings.TrimSpace(a.ActorID) == "" })
			inserted, skipped, err := restoreStep(tx, "审计日志", plan.AuditLogs,
				func(a *model.AuditLog) string { return a.ID }, insert)
			return backupTableAuditLogs, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "娱乐投票", plan.CasualVotes,
				func(v *model.CasualVote) string { return v.ID }, insertRestoreRows[model.CasualVote])
			return backupTableCasualVotes, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "观战申请", plan.SpectatorApplications,
				func(s *model.SpectatorApplication) string { return s.ID }, insertRestoreRows[model.SpectatorApplication])
			return backupTableSpectatorApplications, inserted, skipped, err
		},
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "落点选择", plan.LandingPicks,
				func(p *model.LandingPick) string { return p.ID }, insertRestoreRows[model.LandingPick])
			return backupTableLandingPicks, inserted, skipped, err
		},
		func() (string, int, int, error) {
			// 选点进度的主键是 tournament_id（没有 id 列）：走 ON CONFLICT DO NOTHING。
			inserted, skipped, err := restoreStepByConflict(tx, "选点进度", plan.LandingProgress)
			return backupTableLandingProgress, inserted, skipped, err
		},
	}

	for _, step := range steps {
		key, inserted, skipped, stepErr := step()
		if stepErr != nil {
			return 0, stepErr
		}
		result.Inserted[key], result.Skipped[key] = inserted, skipped
	}
	return resetUsers, nil
}

// restoreStep 把一张表合并进库：先查已存在的 id，再把剩下的批量插入。
//
// 返回 inserted（真正写进去的条数）与 skipped（表内重复 + 线上已存在的条数）。
//
// onInsert 是可选回调（只有 users 这一张表用）：插完之后把「真正新建的 id」
// 交给调用方，用来和「本次生成了随机密码的 id」求交集 ——
// 只有既新建、又拿到随机密码的账号，才需要在回包 note 里提示去重置密码。
// 做成变参而不是必传参数：另外十三张表没有任何附带动作，传 nil 只会是噪声。
func restoreStep[T any](
	tx *gorm.DB,
	label string,
	batch restoreBatch[T],
	id func(*T) string,
	insert insertRestoreFunc[T],
	onInsert ...func(insertedIDs []string),
) (inserted, skipped int, err error) {
	skipped = batch.duplicated
	if len(batch.items) == 0 {
		return 0, skipped, nil
	}

	ids := make([]string, 0, len(batch.items))
	for i := range batch.items {
		ids = append(ids, id(&batch.items[i]))
	}
	existing, err := existingRestoreIDs[T](tx, ids)
	if err != nil {
		return 0, 0, ErrFromDB(err, fmt.Sprintf("读取「%s」已有记录失败", label))
	}

	pending := make([]T, 0, len(batch.items))
	for i := range batch.items {
		if existing[id(&batch.items[i])] {
			skipped++
			continue
		}
		pending = append(pending, batch.items[i])
	}
	if len(pending) == 0 {
		return 0, skipped, nil
	}

	// 新建的 id 必须在 insert 之前取：带 RETURNING 的表（users 的
	// verified_by、tournaments 的 created_by 之类 default:null 列）会让
	// GORM 把返回行扫回传进去的切片，pending 的元素会被「只含返回列」的
	// 零值结构覆盖 —— 之后再取 id 就全是空串。
	var insertedIDs []string
	if len(onInsert) > 0 && onInsert[0] != nil {
		insertedIDs = make([]string, 0, len(pending))
		for i := range pending {
			insertedIDs = append(insertedIDs, id(&pending[i]))
		}
	}
	total := len(pending)

	if err := insert(tx, pending); err != nil {
		if isMissingReferenceError(err) {
			return 0, 0, missingParentConflict(label)
		}
		if isUniqueViolationError(err) {
			return 0, 0, Conflict(
				"「%s」与线上已有数据冲突（用户名 / 邮箱 / 邀请码等唯一键重复），请先清理同名数据", label)
		}
		return 0, 0, ErrFromDB(err, fmt.Sprintf("写入「%s」失败", label))
	}
	// 回调放在插入成功之后：插入失败会整份回滚，此时报「新建了哪些账号」
	// 只是在描述一件没有发生的事。
	if insertedIDs != nil {
		onInsert[0](insertedIDs)
	}
	return total, skipped, nil
}

// restoreStepByConflict 把「主键不是 id」的表合并进库：一次 INSERT … ON CONFLICT DO NOTHING。
//
// 为什么不用 restoreStep：它先按 id 查已存在（existingRestoreIDs 里是
// Select("id") + Pluck("id")），而 settings / roles 的主键是 key、
// role_permissions 是 (role, permission) —— 那三张表根本没有 id 列，
// 按 id 查会在 SQL 层直接报「列不存在」，整份恢复连事务都进不去。
//
// 为什么让数据库判重而不是先查后插：ON CONFLICT DO NOTHING 一条语句同时
// 完成「查重 + 插入」，也顺手覆盖了并发（两次恢复同时跑时，
// 第二次的冲突行不会变成 500）；inserted 直接取 RowsAffected。
func restoreStepByConflict[T any](
	tx *gorm.DB,
	label string,
	batch restoreBatch[T],
) (inserted, skipped int, err error) {
	skipped = batch.duplicated
	// total 必须在 Create 之前取：带 RETURNING 的表（settings / roles 的
	// updated_by / created_by 有 default:null）会让 GORM 把返回行扫回
	// batch.items，那个切片的长度会被改成「插入成功的行数」——
	// 之后再读 len(batch.items) 就等于 inserted，跳过数会永远算成 0。
	total := len(batch.items)
	if total == 0 {
		return 0, skipped, nil
	}
	res := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&batch.items)
	if res.Error != nil {
		if isMissingReferenceError(res.Error) {
			return 0, 0, missingParentConflict(label)
		}
		return 0, 0, ErrFromDB(res.Error, fmt.Sprintf("写入「%s」失败", label))
	}
	inserted = int(res.RowsAffected)
	return inserted, skipped + total - inserted, nil
}

// existingRestoreIDs 一次查出这些 id 里已经存在于该表的那些。
//
// 为什么用 IN 一次查完而不是逐条 First：1000 条报名就是 1000 次往返，
// 一次 IN 的结果只取决于驱动对参数个数的上限（PG 是 65535，本接口远达不到）。
func existingRestoreIDs[T any](tx *gorm.DB, ids []string) (map[string]bool, error) {
	out := make(map[string]bool, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var found []string
	if err := tx.Model(new(T)).Select("id").Where("id IN ?", ids).Pluck("id", &found).Error; err != nil {
		return nil, err
	}
	for _, id := range found {
		out[id] = true
	}
	return out, nil
}

// existingRestoreKeys 一次查出「主键是 key 的表」里已经存在的那些 key。
//
// 与 existingRestoreIDs 同一套「一次 IN 查完」，区别只在列名：
// settings / roles 的主键是 key，按 id 查会在 SQL 层直接报「列不存在」。
func existingRestoreKeys[T any](tx *gorm.DB, column string, keys []string) (map[string]bool, error) {
	out := make(map[string]bool, len(keys))
	if len(keys) == 0 {
		return out, nil
	}
	var found []string
	if err := tx.Model(new(T)).Where(column+" IN ?", keys).Pluck(column, &found).Error; err != nil {
		return nil, err
	}
	for _, key := range found {
		out[key] = true
	}
	return out, nil
}

// rolePermissionKey 把 role_permissions 的复合主键拼成一个可比较的键。
//
// 为什么用 NUL 分隔而不是 ":" / "|"：角色 key 与权限 key 都是
// "资源.动作" 这种带点的自由字符串（role 还允许自建角色的任意 key），
// 用可见分隔符会在「有人把角色名写成 a:b」时撞键；NUL 不会出现在这两列里。
func rolePermissionKey(role, permission string) string {
	return role + "\x00" + permission
}

// existingRolePermissionKeys 读出 role_permissions 的全部 (role, permission) 组合。
//
// 为什么整表读：它的主键是两列，SQL 没有「行值 IN」的写法；
// 而这张表只有「内置 5 角色 × 十几个键 + 自建角色」的量级（几十到几百行），
// 整表读一次比拼一个几百项的 OR 条件更稳，也不会撞到驱动的参数上限。
func existingRolePermissionKeys(tx *gorm.DB) (map[string]bool, error) {
	var rows []model.RolePermission
	if err := tx.Select("role", "permission").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(rows))
	for i := range rows {
		out[rolePermissionKey(rows[i].Role, rows[i].Permission)] = true
	}
	return out, nil
}

// insertRestoreRows 是默认的批量插入：GORM 会把一批塞进一条 INSERT。
func insertRestoreRows[T any](tx *gorm.DB, items []T) error {
	return tx.Create(&items).Error
}

// insertRestoreRowsOmittingBlank 批量插入，但把 blankColumn 为空的那几行
// 单独插一次并省略该列（让 Postgres 落 NULL）。
//
// 为什么需要它：tournaments.created_by / news_posts.author_id 是 uuid 列且
// 没有 default，写空串会被 22P02 拒绝；而「省略该列」正是 SQL 里表达 NULL 的
// 标准做法（GORM 的 Omit 只对一批生效，所以要先按有没有值拆成两批）。
func insertRestoreRowsOmittingBlank[T any](blankColumn string, isBlank func(*T) bool) insertRestoreFunc[T] {
	return func(tx *gorm.DB, items []T) error {
		withValue := make([]T, 0, len(items))
		blank := make([]T, 0, len(items))
		for i := range items {
			if isBlank(&items[i]) {
				blank = append(blank, items[i])
				continue
			}
			withValue = append(withValue, items[i])
		}
		if len(withValue) > 0 {
			if err := tx.Create(&withValue).Error; err != nil {
				return err
			}
		}
		if len(blank) > 0 {
			if err := tx.Omit(blankColumn).Create(&blank).Error; err != nil {
				return err
			}
		}
		return nil
	}
}

// penaltyRestorePayload 把一条判罚转成「缺键即 NULL」的插入 map。
//
// 为什么用 map 而不是直接 Create：penalties 的 tournament_id / team_id /
// user_id / created_by 是可空 uuid 列且没有默认值（见 model.Penalty），
// 直接 Create 会把 Go 的零值 "" 写进 uuid 列，被 Postgres 以 22P02 拒掉；
// map 里不放这个键，写进去的就是 NULL —— 与 recordPenalty 写入口同一套做法。
func penaltyRestorePayload(p *model.Penalty) map[string]any {
	payload := map[string]any{
		"id":         p.ID,
		"type":       p.Type,
		"reason":     p.Reason,
		"created_at": p.CreatedAt,
	}
	if p.EvidenceURL != "" {
		payload["evidence_url"] = p.EvidenceURL
	}
	if p.TournamentID != "" {
		payload["tournament_id"] = p.TournamentID
	}
	if p.TeamID != "" {
		payload["team_id"] = p.TeamID
	}
	if p.UserID != "" {
		payload["user_id"] = p.UserID
	}
	if p.CreatedBy != "" {
		payload["created_by"] = p.CreatedBy
	}
	if p.RevokedAt != nil {
		payload["revoked_at"] = *p.RevokedAt
	}
	if p.RevokedBy != "" {
		payload["revoked_by"] = p.RevokedBy
	}
	return payload
}

// insertRestorePenalties 批量插入判罚：每行先转成 map，再让 GORM 拼成一条 INSERT。
//
// 为什么整批一次而不是逐条：GORM 的 slice-of-map 插入会把「列并集」拼成
// 一条多行 INSERT，缺键的格子写 NULL（见 callbacks.ConvertSliceOfMapToValuesForCreate）；
// 这既保住了 map 的 NULL 语义，又不会把几百条判罚变成几百次往返。
func insertRestorePenalties(tx *gorm.DB, items []model.Penalty) error {
	payloads := make([]map[string]any, 0, len(items))
	for i := range items {
		payloads = append(payloads, penaltyRestorePayload(&items[i]))
	}
	if len(payloads) == 0 {
		return nil
	}
	return tx.Model(&model.Penalty{}).Create(&payloads).Error
}

// appealRestorePayload 把一条申诉转成「缺键即 NULL」的插入 map。
//
// team_id / evidence_url / handled_by / handled_at 都可空：不放这些键，
// 写进去的才是 NULL；空串写进 uuid 列会被 Postgres 以 22P02 拒掉。
// penalty_id / user_id 是 NOT NULL：这两列即使为空也照样写进去 ——
// 让数据库用 22P02 / 23502 点名具体是哪一列坏了，比在 Go 里另造一套
// 「缺字段」的错误文案更容易让运营定位到文件里的那一行。
func appealRestorePayload(a *model.Appeal) map[string]any {
	payload := map[string]any{
		"id":         a.ID,
		"penalty_id": a.PenaltyID,
		"user_id":    a.UserID,
		"reason":     a.Reason,
		"status":     a.Status,
		"created_at": a.CreatedAt,
	}
	if a.TeamID != "" {
		payload["team_id"] = a.TeamID
	}
	if a.EvidenceURL != "" {
		payload["evidence_url"] = a.EvidenceURL
	}
	if a.HandledBy != "" {
		payload["handled_by"] = a.HandledBy
	}
	if a.HandledAt != nil {
		payload["handled_at"] = *a.HandledAt
	}
	return payload
}

// insertRestoreAppeals 批量插入申诉（与判罚同一套 map 语义，见 insertRestorePenalties）。
func insertRestoreAppeals(tx *gorm.DB, items []model.Appeal) error {
	payloads := make([]map[string]any, 0, len(items))
	for i := range items {
		payloads = append(payloads, appealRestorePayload(&items[i]))
	}
	if len(payloads) == 0 {
		return nil
	}
	return tx.Model(&model.Appeal{}).Create(&payloads).Error
}

// missingParentConflict 是「父表缺失」的那条 409（纯函数，便于单测）。
//
// 为什么单独抽出来：恢复一份「只有报名、没有战队」的按表备份时，
// 每条报名都会缺 team_id / tournament_id；逐条重试没有意义也不会成功，
// 直接把整份回滚、并告诉运营「请改用完整备份恢复」，比抛一句
// SQLSTATE 23503（foreign key constraint）有用得多。
//
// 这句话对两张表都成立（restoreStep 与 restoreStepByConflict 共用）：
// 按表备份可以只导 settings / roles 这类没有父表的表，也可以导
// registrations / teamMembers —— 后者必须连父表一起导。
func missingParentConflict(label string) *AppError {
	return Conflict("「%s」里有记录引用了备份中不存在的用户 / 战队 / 赛事，请改用完整备份恢复", label)
}

// isMissingReferenceError 判断插入是不是被外键约束拦下的（23503 / foreign key constraint）。
//
// 为什么要点名这一种错误：恢复一份「只有赛事、没有队伍」的裁剪备份时，
// 报名的每一条都会缺 team_id，逐条重试没有意义也不会成功；
// 直接把整份回滚、并告诉运营「请改用完整备份」，比抛一句 SQLSTATE 有用得多。
func isMissingReferenceError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "23503") || strings.Contains(message, "foreign key constraint")
}

// ---------------------------------------------------------------------------
// 每日自动备份
// ---------------------------------------------------------------------------

const (
	// SettingBackupDaily 是每日自动备份开关（"true" / "false"，缺省 false）。
	SettingBackupDaily = "backup.daily"
	// SettingBackupKeep 是自动备份保留天数（缺省 "7"）。
	SettingBackupKeep = "backup.keep"

	// backupKeepDefault 是没配置 / 配置写错时的保留天数。
	//
	// 7 天覆盖「周末出问题、周一才有人看」的常见节奏；更短会让周一的
	// 运维只剩一两份可比对的快照，更长则等于把 uploads 卷当归档盘。
	backupKeepDefault = 7
	// backupKeepMin / backupKeepMax 是保留天数的范围（后台设置页同一口径）。
	//
	// 上限 30 是产品口径：一年份的每日快照会把 uploads 卷涨到几十 GB，
	// 而运营真正会回头看的通常只有最近一两周；要留更久应当手工下载归档，
	// 而不是让自动清理永远不生效。
	backupKeepMin = 1
	backupKeepMax = 30

	// backupFileDateLayout 是自动备份文件名里的日期部分（UTC）。
	backupFileDateLayout = "2006-01-02"

	// autoBackupDir 是自动备份的固定目录：/app/uploads/backup。
	//
	// 为什么固定而不是读 UPLOAD_DIR：它必须落在 uploads 命名卷里，
	// 随卷一起保留 / 备份 / 迁移；容器里 compose 把卷挂在 /app/uploads，
	// 而本地 UPLOAD_DIR 可能是相对的 "uploads" —— 跟着它走会让
	// 「生产有备份、本地却写到另一个盘」。目录本身由 tick 按需创建。
	autoBackupDir = "/app/uploads/backup"

	// autoBackupSystemAction 是系统自动备份的审计动作名。
	autoBackupSystemAction = "backup.auto"
)

// autoBackupOptions 是一次自动备份的配置（由两行设置解析而来）。
type autoBackupOptions struct {
	Enabled bool
	Keep    int
}

// parseBackupDaily 解析自动备份开关。
//
// 容忍 "TRUE" / "1" / "t"（strconv.ParseBool 的语法）：
// 运维手工 update 一行时经常写成大写；
// 空串与不确定的脏值一律按 false（默认关闭）处理。
func parseBackupDaily(raw string) bool {
	enabled, err := strconv.ParseBool(strings.TrimSpace(raw))
	return err == nil && enabled
}

// parseBackupKeep 解析保留天数：缺省 / 脏值 / 非正数回默认 7，超过上限截到 30。
//
// 读路径「宽容」：库里被手工改脏的值不该让 tick 失败；
// 写路径另有 normalizeBackupKeep（越界一律 400）——
// 前端填错时要当场看到错误，而不是保存成功、几天后才发现清理窗口不对。
//
// 为什么不把 "0" 当成「保留 0 天」：那会让 tick 把刚写下的备份和
// 前几天的备份一起删掉；运营想停掉清理应当写一个很大的 keep，
// 而不是把保留天数归零。
func parseBackupKeep(raw string) int {
	value, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || value < backupKeepMin {
		return backupKeepDefault
	}
	if value > backupKeepMax {
		return backupKeepMax
	}
	return value
}

// normalizeBackupKeep 校验「写入」的保留天数：必须是 1-30 的整数。
//
// 写路径要报错而不是静默截断：前端输入 60 却保存成 30，
// 运营会以为自己设置的是 60 天；而 0 / 负数会让「今天的备份」
// 在下一小时就被清理掉。
func normalizeBackupKeep(value int) (int, error) {
	if value < backupKeepMin || value > backupKeepMax {
		return 0, BadRequest("备份保留天数必须在 %d-%d 天之间", backupKeepMin, backupKeepMax)
	}
	return value, nil
}

// autoBackupOptionsFromRows 把设置行投影成紧凑配置（纯函数）。
//
// 只认白名单里的两个键：设置表以后会放第三方密钥，遍历整张表
// 既没必要，也会让「多了一行」变成一次莫名的行为变化。
func autoBackupOptionsFromRows(rows []model.Setting) autoBackupOptions {
	out := autoBackupOptions{Keep: backupKeepDefault}
	for _, row := range rows {
		switch row.Key {
		case SettingBackupDaily:
			out.Enabled = parseBackupDaily(row.Value)
		case SettingBackupKeep:
			out.Keep = parseBackupKeep(row.Value)
		}
	}
	return out
}

// backupDailyFilename 生成某一天的备份文件名：YYYY-MM-DD.json（UTC）。
//
// 文件名只由日期拼装：它同时是「今天已经备份过」的幂等键与
// 「最多保留几天」的排序键，带时分秒会让同一小时内的两次 tick 各写一份。
func backupDailyFilename(day time.Time) string {
	return day.UTC().Format(backupFileDateLayout) + ".json"
}

// backupDateOnly 把时间截到 UTC 的 0 点，用于「天」的比较。
func backupDateOnly(t time.Time) time.Time {
	utc := t.UTC()
	return time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
}

// parseBackupFileDate 从自动备份文件名里解出日期；不是这个形状的文件一律不认。
//
// 只认严格的 YYYY-MM-DD.json：目录里可能有人手工塞了
// backup-2026-12-01.json / 2026-12-01.json.bak，那些不该被清理逻辑删掉。
func parseBackupFileDate(name string) (time.Time, bool) {
	if !strings.HasSuffix(name, ".json") {
		return time.Time{}, false
	}
	raw := strings.TrimSuffix(name, ".json")
	if len(raw) != len(backupFileDateLayout) {
		return time.Time{}, false
	}
	day, err := time.ParseInLocation(backupFileDateLayout, raw, time.UTC)
	if err != nil || day.UTC().Format(backupFileDateLayout) != raw {
		return time.Time{}, false
	}
	return day, true
}

// backupPruneCandidates 返回应当删除的自动备份文件名（纯函数，便于单测）。
//
// 窗口是「今天 + 前 keep-1 天」：keep=7、今天 12-12 时保留 12-06…12-12，
// 删除 12-05 及更早。差一天是这类清理最典型的 off-by-one ——
// 多删一天会把「上周同一天」的唯一副本删掉，少删一天则清理永远不生效。
//
// 认不出的文件名与未来日期一律保留：清理的目标只是「自己写下的旧备份」，
// 不能因为一个手工文件 / 时区偏差把别人的东西删掉。
func backupPruneCandidates(names []string, keep int, today time.Time) []string {
	if keep <= 0 {
		keep = backupKeepDefault
	}
	if keep > backupKeepMax {
		keep = backupKeepMax
	}
	cutoff := backupDateOnly(today).AddDate(0, 0, -(keep - 1))
	out := make([]string, 0, len(names))
	for _, name := range names {
		day, ok := parseBackupFileDate(name)
		if !ok {
			continue
		}
		if day.Before(cutoff) {
			out = append(out, name)
		}
	}
	return out
}

// writeBackupFileAtomic 把备份写到 dir/<filename>：先写同目录临时文件再 rename。
//
// 为什么临时文件必须同目录：rename 只有在同一个文件系统内才是原子的；
// 写到 /tmp 再 rename 跨盘会直接 EXDEV 失败。
// 为什么先 Sync：断电时 rename 已生效、内容却可能还在页缓存里，
// 留下一个「文件名是今天、内容是半截」的备份比没有更糟。
// 为什么 defer Remove 临时文件：任何一步失败都不该在目录里留 .backup-*.tmp，
// 让下一次 ReadDir / 人工翻目录时看到一堆无意义的残片。
func writeBackupFileAtomic(dir, filename string, payload []byte) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".backup-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // rename 成功后这里删的是一个已不存在的路径
	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, filepath.Join(dir, filename))
}

// pruneAutoBackups 删除超过保留窗口的自动备份；目录不存在不是错误。
//
// 单个文件删除失败只打日志：清理失败不该让「今天的备份已经写成功」
// 变成一次失败 —— tick 下一小时还会再试，而回滚一个已写好的备份没有意义。
func pruneAutoBackups(dir string, keep int, today time.Time) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		names = append(names, entry.Name())
	}
	for _, name := range backupPruneCandidates(names, keep, today) {
		if err := os.Remove(filepath.Join(dir, name)); err != nil {
			log.Printf("backup.auto: 删除旧备份 %s 失败: %v", name, err)
		}
	}
	return nil
}

// describeAutoBackup 给审计拼一句人话：几号、多少条、保留几天。
//
// 十四张表的逐表明细不进 detail：detail 有 500 字上限，
// 「一共多少条 + 保留窗口」才是事后一眼要确认的两件事。
func describeAutoBackup(backup *BackupExport, keep int) string {
	if backup == nil {
		return fmt.Sprintf("自动备份完成（保留 %d 天）", keep)
	}
	total := len(backup.Tables.Users) + len(backup.Tables.Teams) +
		len(backup.Tables.TeamMembers) + len(backup.Tables.Tournaments) +
		len(backup.Tables.Registrations) + len(backup.Tables.Matches) +
		len(backup.Tables.MatchResults) + len(backup.Tables.News) +
		len(backup.Tables.Feedback) + len(backup.Tables.Penalties) +
		len(backup.Tables.Appeals) + len(backup.Tables.Settings) +
		len(backup.Tables.RolePerms) + len(backup.Tables.Roles)
	return fmt.Sprintf("自动备份完成：%s，共 %d 条，保留 %d 天",
		backup.ExportedAt.UTC().Format("2006-01-02 15:04"), total, keep)
}

// autoBackupRun 执行一次自动备份：读配置 → （今天没有则）导出落盘 → 清理旧文件。
//
// 为什么设置行与导出函数都从参数传入：这条链路是「定时任务」，没有 HTTP
// 请求可以触发，把输入抽成参数后，单测可以直接钉住三件事：
//   - 禁用时 export / 目录创建一次都不发生（开着一个空目录会让人以为在跑）；
//   - 今天已有文件时不再导出（tick 每小时一次，重复写只会反复覆盖）；
//   - 导出失败时不清理旧备份（今天的没写成，不能把仅剩的副本删掉）。
//
// 返回 error 只给调用方记日志；自动备份失败绝不影响主业务。
func autoBackupRun(
	settings []model.Setting,
	dir string,
	now time.Time,
	export func() (*BackupExport, error),
	audit func(filename, detail string),
) error {
	options := autoBackupOptionsFromRows(settings)
	if !options.Enabled {
		// 禁用时连目录都不创建：一个「关掉的开关」不该在 uploads 卷里
		// 留下空目录，让人误以为自动备份还在跑。
		return nil
	}

	filename := backupDailyFilename(now)
	target := filepath.Join(dir, filename)
	if _, err := os.Stat(target); err == nil {
		// 今天已经有一份：tick 是每小时一次，不重写、不重复审计；
		// 但仍按当前 keep 清理一次 —— 把保留天数从 90 调到 7 时，
		// 不该等到明天才生效。
		if err := pruneAutoBackups(dir, options.Keep, now); err != nil {
			log.Printf("backup.auto: 清理旧备份失败: %v", err)
		}
		return nil
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("检查今日备份失败: %w", err)
	}

	if export == nil {
		return fmt.Errorf("自动备份缺少导出实现")
	}
	backup, err := export()
	if err != nil {
		return fmt.Errorf("导出失败: %w", err)
	}
	payload, err := json.Marshal(backup)
	if err != nil {
		return fmt.Errorf("序列化失败: %w", err)
	}
	if err := writeBackupFileAtomic(dir, filename, payload); err != nil {
		return fmt.Errorf("写入 %s 失败: %w", filename, err)
	}
	if audit != nil {
		audit(filename, describeAutoBackup(backup, options.Keep))
	}

	// 清理放在「今天这份已经存在」之后：导出 / 落盘失败时上面已经返回，
	// 不会出现「新备份没写成、旧备份先被删掉」的空窗。
	if err := pruneAutoBackups(dir, options.Keep, now); err != nil {
		log.Printf("backup.auto: 清理旧备份失败: %v", err)
	}
	return nil
}

// AutoBackupTick 是每小时一次的自动备份入口（无接口，由 lead 的定时器调用）。
//
// 只做三件事：读两个设置键 → 调 autoBackupRun → 失败打日志。
// 任何失败都只 log：自动备份是后台辅助动作，不该让进程 / 主业务跟着失败。
func (s *Service) AutoBackupTick() {
	if s == nil || s.DB == nil {
		return
	}
	rows := make([]model.Setting, 0, 2)
	if err := s.DB.Where("key IN ?", []string{SettingBackupDaily, SettingBackupKeep}).
		Find(&rows).Error; err != nil {
		log.Printf("backup.auto: 读取设置失败: %v", err)
		return
	}

	err := autoBackupRun(rows, autoBackupDir, time.Now().UTC(), s.exportBackupData,
		func(filename, detail string) {
			s.recordSystemAudit(autoBackupSystemAction, "backup", filename, detail)
		})
	if err != nil {
		log.Printf("backup.auto: %v", err)
	}
}

// recordSystemAudit 写一条「系统动作」审计（actor 为空）。
//
// 为什么不复用 RecordAudit(nil, ...)：它会把 ActorID 写成空串，
// 而 audit_logs.actor_id 是 uuid 列 —— 空串会被 Postgres 以 22P02 拒绝，
// 结果只有一条「audit: ... failed」日志，审计里什么都没有。
// 这里用 map 省略 actor_id / actor_name，让它们落 NULL（系统动作）。
func (s *Service) recordSystemAudit(action, targetType, targetID, detail string) {
	if s == nil || s.DB == nil {
		return
	}
	entry := map[string]any{
		"id":          uuid.NewString(),
		"action":      clipRunes(strings.TrimSpace(action), auditActionMax),
		"target_type": clipRunes(strings.TrimSpace(targetType), auditTargetTypeMax),
		"target_id":   clipRunes(strings.TrimSpace(targetID), auditTargetIDMax),
		"detail":      clipRunes(strings.TrimSpace(detail), auditDetailMax),
		"created_at":  time.Now().UTC(),
	}
	if err := s.DB.Model(&model.AuditLog{}).Create(entry).Error; err != nil {
		log.Printf("audit: %s %s/%s (system): %v",
			entry["action"], entry["target_type"], entry["target_id"], err)
	}
}

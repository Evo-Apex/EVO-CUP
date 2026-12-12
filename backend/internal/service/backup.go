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
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// 本文件是后台的「整库备份 / 恢复」，以及每小时执行一次的每日自动备份：
//
//	ExportBackup  —— GET /api/admin/backup：把九张核心表导出成一份 JSON 快照
//	ExportBackupFiltered —— 按赛事 / 时间窗裁剪的备份
//	RestoreBackup —— POST /api/admin/restore：把快照按 id 合并（merge）回库里
//	AutoBackupTick —— 由 lead 每小时调用的自动备份（无接口）
//
// 为什么只覆盖这九张表：它们是「把一场赛事重新跑起来」所需的全部事实
// （人 → 队 → 成员 → 赛事 → 报名 → 单局 → 成绩 → 资讯 → 反馈）。
// 聊天、大厅、埋点这些高频表不进备份：量最大、价值最低，
// 一次导出就能把恢复端的 20 MB 配额吃光，而恢复它们对「系统能跑」没有帮助。
//
// 为什么不备份 audit_logs / penalties：两者都是「只增不改」的事实记录，
// 恢复时按 id 重放会把「谁在什么时候撤了什么」的历史搞乱（revoked_by 指向的人
// 本身可能还没恢复）。它们由各自的只增入口维护，不随备份搬来搬去。
//
// 自动备份是「系统动作」：没有 actor、不经过权限闸门，因此复用导出主体
// （exportBackupData）而不是 ExportBackup —— 后者要求 staff 的 actor，
// 给定时任务伪造一个管理员只会把审计写成「某个人导的」。

const (
	// backupVersion 是备份文件的格式版本。恢复端只认这一个值：
	// 未来的字段调整必须换版本号，而不是让旧文件「靠字段缺失碰巧能恢复」。
	backupVersion = "1"

	// MaxRestoreJSONBytes 是一次恢复允许的最大 JSON（20 MB）。
	//
	// 这个值同时要被 HTTP 层的请求体上限引用（bodyLimit 目前对所有 JSON
	// 统一 1 MB，恢复接口需要单独放行到 20 MB），所以在这里导出成常量，
	// 而不是在 handler 里再写一个 20 << 20。
	MaxRestoreJSONBytes = 20 << 20

	// backupUserPasswordBytes 是恢复时给每个用户生成的随机密码的字节数。
	// 12 字节 base64url 之后是 16 个字符：足够不可枚举，又不会撑爆列宽。
	backupUserPasswordBytes = 12
)

// 九张表的 JSON 键名。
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
)

// backupTableKeys 是九张表的固定顺序：既是导出顺序，也是恢复的插入顺序。
//
// 顺序不能改：team_members 引用 teams/users、registrations 引用 tournaments/teams、
// match_results 引用 matches —— 反序插入会被外键逐条拦下，整份回滚。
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
}

// BackupTables 是备份文件里的九张表。
//
// 字段直接用 model 类型而不是另写一份 DTO：模型字段改名时这里跟着改，
// 不会出现「备份少导了一个字段、恢复时静默丢数据」。
//
// 为什么 users 里不含密码哈希：model.User.PasswordHash 的 json tag 是 "-"，
// marshal 时不会出现 —— 备份文件会被下载、转发、放进工单附件，
// 它绝不能携带任何可以直接登录的凭据（恢复端会重新生成随机密码，见 prepareRestoreUsers）。
type BackupTables struct {
	Users         []model.User         `json:"users"`
	Teams         []model.Team         `json:"teams"`
	TeamMembers   []model.TeamMember   `json:"teamMembers"`
	Tournaments   []model.Tournament   `json:"tournaments"`
	Registrations []model.Registration `json:"registrations"`
	Matches       []model.Match        `json:"matches"`
	MatchResults  []model.MatchResult  `json:"matchResults"`
	News          []model.NewsPost     `json:"news"`
	Feedback      []model.Feedback     `json:"feedback"`
}

// BackupExport 是 GET /api/admin/backup 的回包（也就是恢复端要收的 data）。
type BackupExport struct {
	Version    string       `json:"version"`
	ExportedAt time.Time    `json:"exportedAt"`
	Tables     BackupTables `json:"tables"`
}

// BackupFilter 是 GET /api/admin/backup 的三个筛选参数（原样字符串，服务层归一）。
//
// 为什么用字符串而不是先解析成时间：handler 只负责把 query 转交，
// 「RFC3339 写错 / from 晚于 to」这类校验要在服务层做 —— 内部脚本
// 直接调用时也不会绕过；错误文案才能统一成 400。
type BackupFilter struct {
	TournamentID string
	From         string
	To           string
}

// Empty 判断请求里是否真的带了筛选参数（全是空白等于「整库导出」）。
func (f BackupFilter) Empty() bool {
	return strings.TrimSpace(f.TournamentID) == "" &&
		strings.TrimSpace(f.From) == "" &&
		strings.TrimSpace(f.To) == ""
}

// PartialBackupExport 是「按赛事 / 时间窗裁剪」的备份快照。
//
// 为什么表数组直接放在顶层、不再包一层 tables：
//  1. 平铺形态正是恢复端支持的第三种导入形态（见 flatBackupEnvelope），
//     「下载 → 改几行 → 贴回去恢复」不需要前端再拆一层；
//  2. 文件本身就是「这是一份裁剪快照」的说明 —— 还包着 tables 的话，
//     运营在文件里分不清它是整库还是某场赛事。
//
// 整库导出（BackupExport）保持 {version, exportedAt, tables} 不变：
// 它的形状已经被下载脚本、文档和既往备份文件依赖，不能为了统一而改。
type PartialBackupExport struct {
	Version    string    `json:"version"`
	ExportedAt time.Time `json:"exportedAt"`
	BackupTables
}

// newBackupTables 造一份「九张表都是空数组而不是 nil」的表集合。
//
// 为什么必须预初始化：nil 切片 marshal 出来是 null，前端按数组遍历会直接崩；
// 整库导出与裁剪快照都走这里，两边的空表表达保持一致（[] 而不是 null）。
func newBackupTables() BackupTables {
	return BackupTables{
		Users:         []model.User{},
		Teams:         []model.Team{},
		TeamMembers:   []model.TeamMember{},
		Tournaments:   []model.Tournament{},
		Registrations: []model.Registration{},
		Matches:       []model.Match{},
		MatchResults:  []model.MatchResult{},
		News:          []model.NewsPost{},
		Feedback:      []model.Feedback{},
	}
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
// inserted / skipped 两张表都固定带上九个键（没有数据的表是 0）：
// 前端要画「每张表插入几条、跳过几条」的对照表，缺键会让那一格显示成空白。
type RestoreResult struct {
	Inserted map[string]int `json:"inserted"`
	Skipped  map[string]int `json:"skipped"`
	// Note 是「恢复完必须做的一件事」的提示。
	// 目前只有一种：users 的密码哈希不随备份走，恢复出来的是随机密码，
	// 用户必须走一次「忘记密码」重置后才能登录。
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

// restorePlan 是九张表的解码结果，字段名与 backupTableKeys 的顺序一致。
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
}

// insertRestoreFunc 是一张表的批量插入动作。
//
// 做成参数而不是直接 tx.Create：tournaments.created_by / news_posts.author_id
// 是 uuid 列，空串会被 Postgres 以 22P02 拒掉，而备份里的空值本意是 NULL；
// 这两张表需要「把空值的那几行单独插一次并省略该列」，其余表用默认实现。
type insertRestoreFunc[T any] func(tx *gorm.DB, items []T) error

// BackupFilename 生成导出文件名：apexnexus-backup-<yyyymmdd-hhmmss>.json。
//
// 只由导出时间拼装、不含任何用户输入，因此可以直接放进 Content-Disposition；
// 带上时分秒是因为同一天可能导好几次（改动前后各一份做对比）。
func BackupFilename(exportedAt time.Time) string {
	return "apexnexus-backup-" + exportedAt.UTC().Format("20060102-150405") + ".json"
}

// ExportBackup 导出九张表的整库快照。
//
// 权限：staff（与后台列表同口径）。备份里含用户邮箱与战队关系，
// 这是后台本来就能看到的数据；真正危险的是恢复（见 RestoreBackup）。
//
// 逐表全量读、不分页：备份是一个文件，分页导出的几段没法单独恢复；
// 每张表都按主键排序，是为了同一份数据导出两次字节一致（便于 diff 两次备份）。
func (s *Service) ExportBackup(actor *model.User) (*BackupExport, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	return s.exportBackupData()
}

// exportBackupData 是导出的主体（不含权限闸门）。
//
// 为什么把权限与导出拆开：自动备份是系统定时任务，没有 actor；
// 如果让它去调 ExportBackup，要么永远 401，要么得伪造一个管理员账号，
// 把「系统动作」写成「某个人导的」。权限只在有人调用的入口（ExportBackup）
// 检查，定时任务直接复用这里。
func (s *Service) exportBackupData() (*BackupExport, error) {
	out := &BackupExport{Version: backupVersion, ExportedAt: time.Now().UTC(), Tables: newBackupTables()}
	if err := s.DB.Order("id").Find(&out.Tables.Users).Error; err != nil {
		return nil, ErrFromDB(err, "导出用户失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.Teams).Error; err != nil {
		return nil, ErrFromDB(err, "导出战队失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.TeamMembers).Error; err != nil {
		return nil, ErrFromDB(err, "导出战队成员失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.Tournaments).Error; err != nil {
		return nil, ErrFromDB(err, "导出赛事失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.Registrations).Error; err != nil {
		return nil, ErrFromDB(err, "导出报名失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.Matches).Error; err != nil {
		return nil, ErrFromDB(err, "导出单局失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.MatchResults).Error; err != nil {
		return nil, ErrFromDB(err, "导出成绩失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.News).Error; err != nil {
		return nil, ErrFromDB(err, "导出资讯失败")
	}
	if err := s.DB.Order("id").Find(&out.Tables.Feedback).Error; err != nil {
		return nil, ErrFromDB(err, "导出反馈失败")
	}
	return out, nil
}

// normalizedBackupFilter 是校验之后的备份筛选条件：tournamentId 优先，时间统一成 UTC。
type normalizedBackupFilter struct {
	TournamentID string
	From, To     *time.Time
}

// normalizeBackupFilter 校验并归一备份筛选参数（纯函数，便于单测）。
//
// 互斥优先级：tournamentId 一旦给了，from/to 一律忽略。
// 两者同时传时如果报 400，运营只会看到「参数冲突」而不知道前端到底该发哪个；
// 契约里写明的优先级就是「以赛事为准，时间窗不起作用」。
func normalizeBackupFilter(raw BackupFilter) (normalizedBackupFilter, error) {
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

// ExportBackupFiltered 导出「按赛事 / 时间窗裁剪」的备份快照。
//
// 与整库导出共用一个权限口径（staff）：它只是把整库拆成更小的一份，
// 读到的东西不会超过整库导出；真正危险的是恢复（超管，见 RestoreBackup）。
func (s *Service) ExportBackupFiltered(actor *model.User, raw BackupFilter) (*PartialBackupExport, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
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
	if len(userIDs) > 0 {
		if err := s.DB.Where("id IN ?", userIDs).
			Order("id").Find(&out.Users).Error; err != nil {
			return ErrFromDB(err, "导出用户失败")
		}
	}
	return nil
}

// exportWindowBackup 按 created_at 的时间窗裁剪九张表。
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
	if err := applyBackupWindow(s.DB.Model(&model.User{}), "users.created_at", from, to).
		Order("id").Find(&out.Users).Error; err != nil {
		return ErrFromDB(err, "导出用户失败")
	}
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
// 权限：超管。恢复会新建账号与赛事，属于「能改结构」的运维动作，
// 与「批量删用户」同级别；导出（只读）只要求 staff。
func (s *Service) RestoreBackup(actor *model.User, mode string, data []byte) (*RestoreResult, error) {
	plan, err := s.decodeRestoreInput(actor, mode, data)
	if err != nil {
		return nil, err
	}
	// 密码哈希在事务开始之前生成：bcrypt 是纯 CPU 动作，放进事务里
	// 只会白白占着一条数据库连接（几千个用户就是几秒的空转）。
	plan.Users.items, err = prepareRestoreUsers(plan.Users.items)
	if err != nil {
		return nil, err
	}

	result := newRestoreResult()
	if err := s.DB.Transaction(func(tx *gorm.DB) error {
		return restoreAll(tx, plan, result)
	}); err != nil {
		return nil, ErrFromDB(err, "恢复备份失败")
	}

	// 只统计「新插入的用户」：被跳过的那几个账号还留着原来的密码，
	// 提示「全部用户都要重置」会让他们白跑一次找回流程。
	if inserted := result.Inserted[backupTableUsers]; inserted > 0 {
		result.Note = fmt.Sprintf("已为 %d 个用户生成随机密码：用户需重置密码后才能登录", inserted)
	}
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
	if version := strings.TrimSpace(envelope.Version); version != "" && version != backupVersion {
		return nil, BadRequest("不支持的备份版本：%s（当前只认 %s）", version, backupVersion)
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
	return out, nil
}

// appendRestoreDiff 只把真正有差异的表放进预览：九张表全列一遍、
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

// decodeBackupTables 按白名单解析九张表（纯函数，不碰数据库）。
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
	if plan.Users, err = decodeRestoreTable(raw, backupTableUsers, "用户", func(u *model.User) string {
		return u.ID
	}); err != nil {
		return nil, err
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
}

// prepareRestoreUsers 给恢复出来的账号生成随机密码。
//
// 为什么必须换密码：备份里没有（也不该有）password_hash，恢复出来的人如果留着
// 空哈希，这个账号就永远无法登录，而「忘记密码」还会因为哈希为空走不通；
// 生成一个谁都不知道的随机密码 + 正常哈希，用户走一次重置即可拿回账号。
//
// 为什么用 bcrypt.MinCost：这些密码不是任何人选的、也没有人知道，
// 攻击者拿到库之后面对的是 16 字符的随机串，本来就不可能暴力枚举；
// 用 MinCost 才能让上万条用户的恢复保持在秒级，而不是把一次运维动作
// 拖成十几分钟的 CPU 占满（DefaultCost 每条约 100 ms）。
func prepareRestoreUsers(items []model.User) ([]model.User, error) {
	out := make([]model.User, len(items))
	copy(out, items)
	for i := range out {
		password, err := randomRestorePassword()
		if err != nil {
			return nil, E(http.StatusInternalServerError, "random_error", "生成随机密码失败")
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
		if err != nil {
			return nil, E(http.StatusInternalServerError, "hash_error", "生成密码哈希失败")
		}
		out[i].PasswordHash = string(hash)
	}
	return out, nil
}

// randomRestorePassword 生成一个 16 字符的随机密码（base64url，无填充）。
func randomRestorePassword() (string, error) {
	buf := make([]byte, backupUserPasswordBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// newRestoreResult 造一份「九个键都在、数值为 0」的结果。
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

// restoreAll 按「依赖顺序」把九张表合并进库（users → teams → … → feedback）。
//
// 为什么把九次调用装成切片再循环：每张表的返回要按表名回填到结果里，
// 九段 if/else 会把「顺序」藏在代码之间；切片让顺序一眼可见，
// 也让「漏掉一张表」变成一眼能看出的缺项。
func restoreAll(tx *gorm.DB, plan *restorePlan, result *RestoreResult) error {
	steps := []func() (string, int, int, error){
		func() (string, int, int, error) {
			inserted, skipped, err := restoreStep(tx, "用户", plan.Users,
				func(u *model.User) string { return u.ID }, insertRestoreRows[model.User])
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
	}

	for _, step := range steps {
		key, inserted, skipped, err := step()
		if err != nil {
			return err
		}
		result.Inserted[key], result.Skipped[key] = inserted, skipped
	}
	return nil
}

// restoreStep 把一张表合并进库：先查已存在的 id，再把剩下的批量插入。
//
// 返回 inserted（真正写进去的条数）与 skipped（表内重复 + 线上已存在的条数）。
func restoreStep[T any](
	tx *gorm.DB,
	label string,
	batch restoreBatch[T],
	id func(*T) string,
	insert insertRestoreFunc[T],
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

	if err := insert(tx, pending); err != nil {
		if isMissingReferenceError(err) {
			return 0, 0, Conflict(
				"「%s」里有记录引用了备份中不存在的用户 / 战队 / 赛事，请改用完整备份恢复", label)
		}
		if isUniqueViolationError(err) {
			return 0, 0, Conflict(
				"「%s」与线上已有数据冲突（用户名 / 邮箱 / 邀请码等唯一键重复），请先清理同名数据", label)
		}
		return 0, 0, ErrFromDB(err, fmt.Sprintf("写入「%s」失败", label))
	}
	return len(pending), skipped, nil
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
// 复用 parseEVOLock：运维手工 update 一行时常写 "TRUE" / "1"，
// 两处开关在同一张设置表里，容忍同样的写法才不会「EVO 锁能开、
// 自动备份却怎么都不跑」；空串与脏值一律 false（默认关闭）。
func parseBackupDaily(raw string) bool {
	return parseEVOLock(raw)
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
// 九张表的逐表明细不进 detail：detail 有 500 字上限，
// 「一共多少条 + 保留窗口」才是事后一眼要确认的两件事。
func describeAutoBackup(backup *BackupExport, keep int) string {
	if backup == nil {
		return fmt.Sprintf("自动备份完成（保留 %d 天）", keep)
	}
	total := len(backup.Tables.Users) + len(backup.Tables.Teams) +
		len(backup.Tables.TeamMembers) + len(backup.Tables.Tournaments) +
		len(backup.Tables.Registrations) + len(backup.Tables.Matches) +
		len(backup.Tables.MatchResults) + len(backup.Tables.News) +
		len(backup.Tables.Feedback)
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

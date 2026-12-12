package service

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// 本文件是后台的「整库备份 / 恢复」：
//
//	ExportBackup  —— GET /api/admin/backup：把九张核心表导出成一份 JSON 快照
//	RestoreBackup —— POST /api/admin/restore：把快照按 id 合并（merge）回库里
//
// 为什么只覆盖这九张表：它们是「把一场赛事重新跑起来」所需的全部事实
// （人 → 队 → 成员 → 赛事 → 报名 → 单局 → 成绩 → 资讯 → 反馈）。
// 聊天、大厅、埋点这些高频表不进备份：量最大、价值最低，
// 一次导出就能把恢复端的 20 MB 配额吃光，而恢复它们对「系统能跑」没有帮助。
//
// 为什么不备份 audit_logs / penalties：两者都是「只增不改」的事实记录，
// 恢复时按 id 重放会把「谁在什么时候撤了什么」的历史搞乱（revoked_by 指向的人
// 本身可能还没恢复）。它们由各自的只增入口维护，不随备份搬来搬去。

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
	out := &BackupExport{Version: backupVersion, ExportedAt: time.Now().UTC()}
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

	plan, err := decodeBackupTables(envelope.Tables)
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

package service

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是后台的「审计汇总 / 审计导出」：
//
//	AdminAuditSummary   —— GET /api/admin/audit/summary?days=7&limit=10
//	AdminAuditExportCSV —— GET /api/admin/audit/export.csv?days=30
//
// 为什么不写进 notification.go（RecordAudit 与 AuditLogsFiltered 所在文件）：
// 那个文件属于「通知 + 审计写入 / 检索」这条主线，本文件只做「按维度汇总」与
// 「导出成表格」的只读聚合；分开以后，重新设计汇总口径不会再动到写入路径。
//
// 汇总的三个维度（操作人 / 动作 / 对象类型）都只回 Top N 而不是全量：
// 一个跑了半年的后台，动作的 distinct 值也就几十个，但操作人可能有几百个；
// 直接把全量塞进下拉框，前端一次要渲染几百行，而运营真正要找的就是那几个人。

// 汇总与导出的窗口口径。
//
// 天数与条数都在服务层归一（而不是只信 handler 的 queryInt）：
// 内部脚本、定时任务也可能直接调这两个方法，缺省值必须在最里层也是对的。
const (
	auditSummaryDefaultDays  = 7
	auditSummaryDefaultLimit = 10
	auditSummaryMaxLimit     = 50
	auditExportDefaultDays   = 30
	// auditWindowMaxDays 是汇总与导出共用的最长窗口（一年）。
	// 再长的窗口只会把「最近谁在动数据」这条线索稀释掉，而全量导出应该走备份。
	auditWindowMaxDays = 365
	// auditExportMaxRows 是一次 CSV 导出的行数上限。
	// 没有上限时，一个跑了两年的库会把一次 GET 变成上百 MB 的响应，
	// 既拖死进程内存，也会因为反向代理的超时被截断成半份文件。
	auditExportMaxRows = 20000
	// auditUnknownActorLabel 是「没有 actor_id」时的操作人占位。
	// RecordAudit 在 actor 为 nil 时会写空字符串（脚本 / 定时任务），
	// 汇总里必须能看出「这些不是人做的」，而不是把空串当成一个用户名展示。
	auditUnknownActorLabel = "未知操作人"
	// auditUnlabeledLabel 是动作 / 对象类型为空时的占位（同样是历史脏数据的兜底）。
	auditUnlabeledLabel = "未标注"
	// auditShortActorRunes 是「用户已删」时回落的 actor_id 前缀长度。
	// 8 位刚好能在一屏表格里对上是哪个人，又不会把整条 uuid 铺满一列。
	auditShortActorRunes = 8
)

// AuditActorRank 是汇总里的一个操作人。
type AuditActorRank struct {
	ActorID  string `json:"actorId"`
	Username string `json:"username"`
	Count    int64  `json:"count"`
}

// AuditActionRank 是汇总里的一个动作（如 user.update / admin.bulk_delete）。
type AuditActionRank struct {
	Action string `json:"action"`
	Count  int64  `json:"count"`
}

// AuditTargetRank 是汇总里的一个对象类型（user / registration / tournament ...）。
type AuditTargetRank struct {
	TargetType string `json:"targetType"`
	Count      int64  `json:"count"`
}

// AuditSummary 是 GET /api/admin/audit/summary 的回包。
//
// Days / Limit 回的是「真正生效的值」而不是请求里的值：
// 前端拿它渲染「最近 7 天 / Top 10」的标题，才不会出现
// 「按 500 请求、实际只回 50 条」这种对不上的错位。
type AuditSummary struct {
	Days    int               `json:"days"`
	Limit   int               `json:"limit"`
	Actors  []AuditActorRank  `json:"actors"`
	Actions []AuditActionRank `json:"actions"`
	Targets []AuditTargetRank `json:"targets"`
	Total   int64             `json:"total"`
}

// AuditExport 是一次审计导出的结果。
//
// 字段不导出成 JSON：它只被 handler 用来写响应头与响应体，
// CSV 文本直接塞进 JSON 会让「附件」变成一段转义过的字符串。
type AuditExport struct {
	CSV       string
	Filename  string
	Rows      int
	Truncated bool
	// SensitiveCount 是导出行里敏感动作的条数（v33 · E-5）：
	// 前端「只看敏感」的服务端口径与 CSV 第 7 列 true 的总数必须相等。
	SensitiveCount int
}

// auditActorRow 是「操作人」聚合的一行（actor_id + 现查用户名的 group by 结果）。
//
// 为什么不读 audit_logs.actor_name：那个字段是写入当时的用户名快照，
// 用户改名后历史流水会继续显示旧名字，运营对不上「现在这个人是谁」；
// LEFT JOIN users 拿到的是当前用户名，用户已删时 username 为 NULL，
// 由 auditActorName 回落成 actor_id 前 8 位。
type auditActorRow struct {
	ActorID  string
	Username string
	Count    int64
}

// auditKeyRow 是「动作 / 对象类型」聚合的一行。
type auditKeyRow struct {
	Key   string
	Count int64
}

// normalizeAuditDays 归一窗口天数：默认值由调用方给，夹在 1..auditWindowMaxDays。
//
// 为什么 0 / 负数回默认值而不是报 400：
// 这两个接口是「看一眼最近怎么样」的只读入口，参数缺省是最常见的用法
// （前端只在用户改筛选时才带 days）；真正的非法值（如 "abc"）会被 queryInt
// 换成默认值，同样落到这里。
func normalizeAuditDays(days, fallback int) int {
	if days <= 0 {
		return fallback
	}
	if days > auditWindowMaxDays {
		return auditWindowMaxDays
	}
	return days
}

// normalizeAuditSummaryDays 归一汇总窗口：默认 7 天。
func normalizeAuditSummaryDays(days int) int {
	return normalizeAuditDays(days, auditSummaryDefaultDays)
}

// normalizeAuditSummaryLimit 归一 Top N：默认 10，上限 50。
//
// 为什么 0 回默认值而不是「不限」：不限就等于把几百个操作人全塞给前端，
// 与这个接口「看主要几个」的目的相反；要看全量应该走审计检索或 CSV 导出。
func normalizeAuditSummaryLimit(limit int) int {
	if limit <= 0 {
		return auditSummaryDefaultLimit
	}
	if limit > auditSummaryMaxLimit {
		return auditSummaryMaxLimit
	}
	return limit
}

// normalizeAuditExportDays 归一导出窗口：默认 30 天（导出是「给运营看一段时间的流水」，
// 默认值比汇总宽，才能覆盖一次月度复盘）。
func normalizeAuditExportDays(days int) int {
	return normalizeAuditDays(days, auditExportDefaultDays)
}

// shortActorID 取 actor_id 的前 8 个字符（按字符而不是字节，uuid 虽是 ASCII，
// 但历史脏数据里可能混进别的值，按字节切会把中文切成半个字）。
func shortActorID(raw string) string {
	id := strings.TrimSpace(raw)
	if id == "" {
		return ""
	}
	runes := []rune(id)
	if len(runes) <= auditShortActorRunes {
		return id
	}
	return string(runes[:auditShortActorRunes])
}

// auditActorName 把 actor_id 与现查用户名归一成表格里显示的名字。
//
// 三级回落，每一级都对应一种真实数据：
//  1. 用户还在 → 用 users.username（改名后历史流水也跟着新名字）；
//  2. 用户已删 → 用 actor_id 前 8 位，至少还能对上「是同一个人」；
//  3. 连 actor_id 都没有（脚本 / 定时任务写的空主体）→ 「未知操作人」。
//
// 不回落 audit_logs.actor_name：那是写入时的快照，用户改名后它会和
// 操作人筛选、用户列表里的名字对不上，正是这次要修的问题。
func auditActorName(actorID, username string) string {
	id := strings.TrimSpace(actorID)
	name := strings.TrimSpace(username)
	if name != "" {
		return name
	}
	if id != "" {
		return shortActorID(id)
	}
	return auditUnknownActorLabel
}

// auditActorNameIsFallback 判断一个显示名是不是「没有真用户名时的占位」。
//
// 合并同一个 actor_id 的两行时，只有真用户名能盖掉占位；
// 反过来用 ID 前缀盖掉真名字，就会把改名后的历史流水又打回一串字符。
func auditActorNameIsFallback(actorID, name string) bool {
	if name == auditUnknownActorLabel {
		return true
	}
	id := strings.TrimSpace(actorID)
	return id != "" && name == shortActorID(id)
}

// buildAuditSummary 把三条聚合结果组装成汇总（纯函数，便于单测）。
//
// 合并规则：
//  1. 同一个 actor_id 出现多行时按 id 合并、计数相加；显示名优先保留真用户名，
//     而不是先到的「ID 前 8 位」占位（见 auditActorName / auditActorNameIsFallback）；
//  2. 用户已删（username 为空）时回落 actor_id 前 8 位；连 actor_id 都没有时
//     用「未知操作人」占位：审计里确实存在脚本写的无主体记录，空串会渲染成一整列空白；
//  3. 动作 / 对象类型为空时用「未标注」占位；
//  4. limit 在合并之后再截一次：合并会减少行数，SQL 的 Limit 不能替这一步。
func buildAuditSummary(
	days, limit int,
	actors []auditActorRow,
	actions, targets []auditKeyRow,
	total int64,
) *AuditSummary {
	out := &AuditSummary{
		Days:    days,
		Limit:   limit,
		Actors:  make([]AuditActorRank, 0, len(actors)),
		Actions: make([]AuditActionRank, 0, len(actions)),
		Targets: make([]AuditTargetRank, 0, len(targets)),
		Total:   total,
	}

	actorIndex := make(map[string]int, len(actors))
	for _, row := range actors {
		id := strings.TrimSpace(row.ActorID)
		username := auditActorName(id, row.Username)
		if index, ok := actorIndex[id]; ok {
			out.Actors[index].Count += row.Count
			// 同一个 id 只有一行（SQL 按 username 一起分组）；这条分支只为兜住
			// 历史数据里同一个 actor_id 仍带着两种名字的情况：优先保留真用户名，
			// 而不是先到的「ID 前 8 位」占位。
			if auditActorNameIsFallback(id, out.Actors[index].Username) &&
				!auditActorNameIsFallback(id, username) {
				out.Actors[index].Username = username
			}
			continue
		}
		actorIndex[id] = len(out.Actors)
		out.Actors = append(out.Actors, AuditActorRank{ActorID: id, Username: username, Count: row.Count})
	}

	out.Actions = foldAuditKeyRows(actions)
	out.Targets = foldAuditTargetRows(targets)

	// 合并之后再截一次：合并会减少行数，SQL 的 Limit 不能替这一步。
	if limit > 0 && len(out.Actors) > limit {
		out.Actors = out.Actors[:limit]
	}
	if limit > 0 && len(out.Actions) > limit {
		out.Actions = out.Actions[:limit]
	}
	if limit > 0 && len(out.Targets) > limit {
		out.Targets = out.Targets[:limit]
	}
	return out
}

// foldAuditKeyRows 把动作聚合成排名（空值合并成「未标注」）。
func foldAuditKeyRows(rows []auditKeyRow) []AuditActionRank {
	out := make([]AuditActionRank, 0, len(rows))
	index := make(map[string]int, len(rows))
	for _, row := range rows {
		key := strings.TrimSpace(row.Key)
		if key == "" {
			key = auditUnlabeledLabel
		}
		if at, ok := index[key]; ok {
			out[at].Count += row.Count
			continue
		}
		index[key] = len(out)
		out = append(out, AuditActionRank{Action: key, Count: row.Count})
	}
	return out
}

// foldAuditTargetRows 把对象类型聚合成排名（空值合并成「未标注」）。
func foldAuditTargetRows(rows []auditKeyRow) []AuditTargetRank {
	out := make([]AuditTargetRank, 0, len(rows))
	index := make(map[string]int, len(rows))
	for _, row := range rows {
		key := strings.TrimSpace(row.Key)
		if key == "" {
			key = auditUnlabeledLabel
		}
		if at, ok := index[key]; ok {
			out[at].Count += row.Count
			continue
		}
		index[key] = len(out)
		out = append(out, AuditTargetRank{TargetType: key, Count: row.Count})
	}
	return out
}

// AdminAuditSummary 按窗口汇总审计流水：操作人 / 动作 / 对象类型各取 Top N。
//
// 为什么用三条独立的聚合查询而不是一条大 SQL：
// 三个维度的 group by 键不同，拼成一条要用 GROUPING SETS（Postgres 支持，
// 但结果集要再在 Go 里拆开）；三条 ORDER BY count DESC LIMIT N 反而更直接，
// 而且每一条都能单独被 EXPLAIN 看到用了哪个索引。
//
// 权限：与审计检索（AuditLogsFiltered）同口径，要求 staff。
func (s *Service) AdminAuditSummary(actor *model.User, days, limit int) (*AuditSummary, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	windowDays := normalizeAuditSummaryDays(days)
	top := normalizeAuditSummaryLimit(limit)
	since := time.Now().UTC().AddDate(0, 0, -windowDays)

	var total int64
	if err := s.DB.Model(&model.AuditLog{}).
		Where("created_at >= ?", since).Count(&total).Error; err != nil {
		return nil, err
	}

	actors := make([]auditActorRow, 0, top)
	if err := s.DB.Model(&model.AuditLog{}).
		// LEFT JOIN users 取「现查用户名」而不是 audit_logs.actor_name 的历史快照；
		// actor_id 可能为 NULL（历史脚本写入），先 COALESCE 成空串再扫进 string。
		Select(`COALESCE(audit_logs.actor_id::text, '') AS actor_id,
			COALESCE(users.username, '') AS username,
			COUNT(*) AS count`).
		Joins("LEFT JOIN users ON users.id = audit_logs.actor_id").
		Where("audit_logs.created_at >= ?", since).
		Group("audit_logs.actor_id, users.username").
		// 用别名 count 排序：Postgres 允许 ORDER BY 输出列别名，
		// 这样不必把 COUNT(*) 在 ORDER BY 里再写一遍（两处容易不一致）。
		Order("count DESC").
		Limit(top).
		Scan(&actors).Error; err != nil {
		return nil, err
	}

	actions := make([]auditKeyRow, 0, top)
	if err := s.DB.Model(&model.AuditLog{}).
		Select("action AS key, COUNT(*) AS count").
		Where("created_at >= ?", since).
		Group("action").
		Order("count DESC").
		Limit(top).
		Scan(&actions).Error; err != nil {
		return nil, err
	}

	targets := make([]auditKeyRow, 0, top)
	if err := s.DB.Model(&model.AuditLog{}).
		Select("target_type AS key, COUNT(*) AS count").
		Where("created_at >= ?", since).
		Group("target_type").
		Order("count DESC").
		Limit(top).
		Scan(&targets).Error; err != nil {
		return nil, err
	}

	return buildAuditSummary(windowDays, top, actors, actions, targets, total), nil
}

// auditExportRow 是导出 CSV 用的一行：审计本身 + LEFT JOIN 现查的用户名。
//
// 为什么不直接导出 model.AuditLog：导出要的是「现在的用户名」，
// audit_logs.actor_name 是写入当时的快照，用户改名后对不上；
// 单独一个行结构让 encodeAuditCSV 只依赖「已经拼好的可读名」，便于单测。
type auditExportRow struct {
	CreatedAt  time.Time
	ActorID    string
	Username   string
	Action     string
	TargetType string
	TargetID   string
	Detail     string
}

// AdminAuditExportCSV 导出窗口内的审计流水。
//
// 为什么按 created_at 升序：导出的文件是拿去对时间线的（「那天先做了什么、
// 后做了什么」），倒序的表格在 Excel 里再排一次反而容易排错。
// 为什么带上限：见 auditExportMaxRows，超出时只导前 N 行，并由 handler 写
// X-Audit-Export-Truncated 头提示「这份文件不完整」，而不是悄悄截断。
//
// sensitiveOnly=true（?sensitive=1，v33 · E-5）只导敏感动作：在截断判断
// 之后本地过滤——敏感口径是纯函数（auditActionSensitive），放 SQL 里等于
// 把清单抄一份进 WHERE，以后加动作要改两处。
func (s *Service) AdminAuditExportCSV(actor *model.User, days int, sensitiveOnly bool) (*AuditExport, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	windowDays := normalizeAuditExportDays(days)
	now := time.Now().UTC()
	since := now.AddDate(0, 0, -windowDays)

	// 多取一行用来判断「是否被截断」：正好 N 行时不该提示截断。
	rows := make([]auditExportRow, 0, 256)
	if err := s.DB.Model(&model.AuditLog{}).
		Select(`audit_logs.created_at,
			COALESCE(audit_logs.actor_id::text, '') AS actor_id,
			COALESCE(users.username, '') AS username,
			audit_logs.action,
			COALESCE(audit_logs.target_type, '') AS target_type,
			COALESCE(audit_logs.target_id, '') AS target_id,
			COALESCE(audit_logs.detail, '') AS detail`).
		Joins("LEFT JOIN users ON users.id = audit_logs.actor_id").
		Where("audit_logs.created_at >= ?", since).
		Order("audit_logs.created_at ASC, audit_logs.id ASC").
		Limit(auditExportMaxRows + 1).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	truncated := len(rows) > auditExportMaxRows
	if truncated {
		rows = rows[:auditExportMaxRows]
	}

	sensitive := 0
	if sensitiveOnly {
		kept := make([]auditExportRow, 0, len(rows))
		for i := range rows {
			if auditActionSensitive(rows[i].Action, rows[i].Detail) {
				kept = append(kept, rows[i])
			}
		}
		rows = kept
		sensitive = len(rows)
	}

	text, err := encodeAuditCSV(rows)
	if err != nil {
		return nil, E(http.StatusInternalServerError, "csv_encode", "导出审计 CSV 失败")
	}
	return &AuditExport{
		CSV:            text,
		Filename:       auditCSVFilename(windowDays, now),
		Rows:           len(rows),
		Truncated:      truncated,
		SensitiveCount: sensitive,
	}, nil
}

/* -------------------------------------------------------------------------- */
/* 敏感动作口径（v33 · E-5）                                                    */
/*                                                                            */
/* 「敏感」的固定清单：改密码 / 删用户 / 停用恢复、角色与权限前缀、备份恢复、     */
/* 设置与主题、禁言、删赛事、批量报名、含角色变化的用户资料修改。                 */
/* 前端 admin/components/sensitiveActions.ts 留一份同清单，                   */
/* TestAuditActionSensitive 把两份的键集合钉死在一起。                          */
/* -------------------------------------------------------------------------- */

// auditSensitiveActions 是精确匹配的敏感动作集合。
var auditSensitiveActions = map[string]bool{
	"user.password":               true,
	"user.delete":                 true,
	"user.suspend":                true,
	"user.resume":                 true,
	"backup.restore":              true,
	"settings.update":             true,
	"tournaments.delete":          true,
	"registration.bulk_action":    true,
	"chat.mute":                   true,
}

// auditSensitiveActionPrefixes 是前缀匹配的敏感动作族：角色定义 / 覆盖、
// 权限矩阵逐格覆盖、主题与换肤——这三族改动都能改变别人能做什么。
var auditSensitiveActionPrefixes = []string{"role.", "permission.", "theme."}

// auditActionSensitive 判一个动作是否敏感（纯函数）。
// user.update 只有 detail 里带「role」时才算——普通资料修改不算敏感。
func auditActionSensitive(action, detail string) bool {
	value := strings.ToLower(strings.TrimSpace(action))
	if auditSensitiveActions[value] {
		return true
	}
	for _, prefix := range auditSensitiveActionPrefixes {
		if strings.HasPrefix(value, prefix) {
			return true
		}
	}
	if value == "user.update" && strings.Contains(strings.ToLower(detail), "role") {
		return true
	}
	return false
}

// encodeAuditCSV 把审计行编码成 CSV（纯函数）。
//
// 用 encoding/csv 而不是字符串拼接：detail 里带逗号、引号、换行是常态
// （「备注：a, b」「第一行\n第二行」），手拼会把一整行拆成两列或两行，
// 而运营拿到这种 CSV 只会以为导出坏了。
//
// actorUsername 列取「现查用户名」：用户已删时回落到 actor_id 前 8 位，
// 连 actor_id 都没有时用「未知操作人」占位 —— 与汇总页同一套显示名，
// 导出的表格和页面上看到的名字不会对不上。
//
// 显式关掉 UseCRLF：导出侧统一 \n，Linux/macOS 的脚本与 git 才干净可比
// （与成绩导出 encodeMatchResultsCSV 同一取舍）。
func encodeAuditCSV(rows []auditExportRow) (string, error) {
	var buf strings.Builder
	writer := csv.NewWriter(&buf)
	writer.UseCRLF = false
	// 表头用前端契约里的英文列名：这份文件会被脚本消费，中文表头会让
	// 「按列名取值」的脚本在 locale 变化时全部失配。
	if err := writer.Write([]string{
		"createdAt", "actorUsername", "action", "targetType", "targetId", "detail", "sensitive",
	}); err != nil {
		return "", err
	}
	for i := range rows {
		row := &rows[i]
		// createdAt 用 RFC3339（UTC）：Excel 打开会当文本，但脚本解析无需猜时区；
		// 写成「2026-12-12 20:00」反而会丢掉 UTC 偏移，跨时区对时间线就对不上。
		// sensitive 是第 7 列（v33 · E-5）：与 auditActionSensitive 同口径，
		// 导出文件里的 true 总数 = 回包 sensitiveCount。
		record := []string{
			row.CreatedAt.UTC().Format(time.RFC3339),
			auditActorName(row.ActorID, row.Username),
			row.Action,
			row.TargetType,
			row.TargetID,
			row.Detail,
			strconv.FormatBool(auditActionSensitive(row.Action, row.Detail)),
		}
		if err := writer.Write(record); err != nil {
			return "", err
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// auditCSVFilename 生成导出文件名：audit-<days>d-<yyyymmdd>.csv。
//
// 只由窗口天数与日期拼装、不含任何用户输入，因此可以直接放进 Content-Disposition。
func auditCSVFilename(days int, now time.Time) string {
	return fmt.Sprintf("audit-%dd-%s.csv", days, now.UTC().Format("20060102"))
}

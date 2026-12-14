package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// adminExtraHandler 汇总后台「增强三件套」：报名批量动作、审计检索、今日待办。
//
// 为什么不塞进 adminHandler：那三件事与「用户/战队/赛事」的增删改没有共用状态，
// 单独一个类型能让路由那一段读起来就是「批量 / 检索 / 待办」三条，而不是又长了三行的大杂烩。
//
// 鉴权是两层：路由组已挂 authRequired + adminOnly（由 lead 统一装配），
// 每个 handler 里再用 service.AuthorizeTournamentAdmin 兜一层 ——
// 服务层单独被调用（内部脚本、后续的定时任务）时也不会漏判。
type adminExtraHandler struct {
	svc *service.Service
}

// 审计检索的分页口径与 service 层保持一致（默认 50 / 上限 200）。
// 这里也归一化一次，是为了让响应里的 limit/offset 就是「真正生效的值」：
// 前端拿它渲染分页器时不会出现「按 500 请求、实际只回 200 条」的错位。
const (
	auditQueryDefaultLimit = 50
	auditQueryMaxLimit     = 200
)

// bulkRegistrationInput 是 POST /api/admin/registrations/actions 的入参。
//
// 与单条接口 /api/admin/registrations/:id/actions 同构：单条是 ids 只有一个元素的特例，
// 这样前端两处提示文案可以共用一套。
type bulkRegistrationInput struct {
	IDs    []string `json:"ids"`
	Action string   `json:"action"`
	Note   string   `json:"note"`
}

// registrationBulkAction 批量调整报名状态：POST /api/admin/registrations/actions
//
// 回包固定是 {items, failed}，且永远是 200 —— 哪怕 applied 为空。
// 理由：批量动作的语义是「逐条尽量处理」，failed 里每条都带中文原因，
// 前端按条数提示即可。若整批失败还回 4xx，前端只能把整批当错误重试一次，
// 而那些「已成功」的条目会被重复施压（取消资格第二次就是 409）。
func (h *adminExtraHandler) registrationBulkAction(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	var in bulkRegistrationInput
	if !bindJSON(c, &in) {
		return
	}
	applied, failed, err := h.svc.AdminRegistrationBulkAction(actor, in.IDs, in.Action, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	// 整批只写一条审计：100 条逐条写会把审计表刷成噪声，运营反而找不到「谁批量做了什么」。
	// 目标对象类型仍是 registration，这样才能与单条动作落在同一个筛选维度下。
	h.svc.RecordAudit(actor, "registration.bulk_action", "registration", "",
		describeRegistrationBulk(in, applied, failed))
	respondOK(c, http.StatusOK, gin.H{"items": applied, "failed": failed})
}

// describeRegistrationBulk 把一批动作写成一句人话：动作中文 + 成功/失败条数 + 备注。
//
// 不把失败条目的 id 塞进 detail：detail 上限 500 字，100 个 uuid 会把真正有用的
// 「动作 + 条数」挤掉；要查是哪些条失败，看响应体里的 failed 就够了。
func describeRegistrationBulk(
	in bulkRegistrationInput,
	applied []*service.AdminRegistrationView,
	failed []service.BulkFailure,
) string {
	label := service.RegistrationActionLabel(
		service.RegistrationAction(strings.ToLower(strings.TrimSpace(in.Action))))
	detail := fmt.Sprintf("%s：成功 %d 条，失败 %d 条", label, len(applied), len(failed))
	if note := strings.TrimSpace(in.Note); note != "" {
		detail += "；备注：" + note
	}
	return detail
}

// auditFiltered 按条件检索审计流水：GET /api/admin/audit/filtered
//
// 回包是 {items, total, limit, offset}：total 是「同一 where 下的总数」而不是本页条数，
// 前端才能画分页器。
func (h *adminExtraHandler) auditFiltered(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 与 summary / export 同键 audit.read（体检修补）：审计流水是治理数据，
	// 检索口与直读口必须同一把锁，否则导航按 audit.read 显隐、API 却谁都能打。
	if err := h.svc.RequirePermissionForUser(actor, service.PermAuditRead); err != nil {
		respondError(c, err)
		return
	}
	filter, err := normalizeAuditFilter(c)
	if err != nil {
		respondError(c, err)
		return
	}
	items, total, err := h.svc.AuditLogsFiltered(filter)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{
		"items":  items,
		"total":  total,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	})
}

// normalizeAuditFilter 把 query 参数解析成 service.AuditFilter。
//
// 单独抽成函数（而不是写在 handler 里）是为了能脱离数据库测：
// limit/offset 的夹取、action 的逗号拆分、from/to 的 RFC3339 校验全是「参数格式」问题，
// 一个表驱动单测就能覆盖，不必为了验证「from 写错了会不会 400」去起一个 Postgres。
//
// 非法时间一律 400 而不是静默忽略：静默忽略会让运营以为「筛了时间」，实际拿到的是全量数据。
func normalizeAuditFilter(c *gin.Context) (service.AuditFilter, error) {
	filter := service.AuditFilter{
		Actor:      strings.TrimSpace(c.Query("actor")),
		Action:     normalizeAuditActions(c.Query("action")),
		TargetType: strings.TrimSpace(c.Query("targetType")),
	}

	from, err := parseAuditBound(c.Query("from"), "from")
	if err != nil {
		return service.AuditFilter{}, err
	}
	to, err := parseAuditBound(c.Query("to"), "to")
	if err != nil {
		return service.AuditFilter{}, err
	}
	if from != nil && to != nil && from.After(*to) {
		return service.AuditFilter{}, service.BadRequest("开始时间不能晚于结束时间")
	}
	filter.From, filter.To = from, to

	limit := queryInt(c, "limit", auditQueryDefaultLimit)
	if limit <= 0 {
		limit = auditQueryDefaultLimit
	}
	if limit > auditQueryMaxLimit {
		limit = auditQueryMaxLimit
	}
	offset := queryInt(c, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	filter.Limit, filter.Offset = limit, offset
	return filter, nil
}

// normalizeAuditActions 把 "user.update, user.delete" 拆成统一形态再拼回逗号串。
//
// 归一化（小写、去空、去重）放在 handler 这一层，是因为 action 的实际取值由
// RecordAudit 的调用方决定，历史上大小写曾经混用；在这里统一比在每个调用点统一更可靠。
// 服务层拿到的是一个「已经可以直接 IN 查」的串，它自己也会再拆一次（防御性）。
func normalizeAuditActions(raw string) string {
	out := make([]string, 0, 4)
	seen := make(map[string]bool, 4)
	for _, part := range strings.Split(raw, ",") {
		action := strings.ToLower(strings.TrimSpace(part))
		if action == "" || seen[action] {
			continue
		}
		seen[action] = true
		out = append(out, action)
	}
	return strings.Join(out, ",")
}

// parseAuditBound 解析 RFC3339 的时间边界，空串表示该侧无界。
//
// 一律转 UTC 再交给数据库：审计表的 created_at 是 UTC 时间戳，
// 请求方带的 +08:00 偏移如果原样比较，驱动层行为会依赖会话时区，结果就会「差 8 小时」。
func parseAuditBound(raw, field string) (*time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	ts, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return nil, service.BadRequest("%s 需为 RFC3339 时间（如 2026-01-02T15:04:05Z）", field)
	}
	utc := ts.UTC()
	return &utc, nil
}

// todos 返回今日待办看板：GET /api/admin/todos
func (h *adminExtraHandler) todos(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	todo, err := h.svc.AdminTodos(actor)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, todo)
}

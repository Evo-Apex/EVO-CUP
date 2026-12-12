package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// appealHandler 汇总「判罚申诉」的两个面向：
//
//	玩家侧：对一条判罚提交申诉（POST /api/penalties/:id/appeals）、我的申诉（GET /api/me/appeals）
//	后台侧：申诉队列（GET /api/admin/appeals）、通过 / 驳回（PATCH /api/admin/appeals/:id）
//
// 为什么不把这些接口塞进 penaltyHandler：那个类型是「判罚总账 + 聊天举报」的
// 治理入口，只读/写判罚本身；申诉是玩家对判罚发起的另一条流程（提交、排队、审核），
// 单独一个类型后，路由那一段读起来就是「申诉」四个动作，而不是又长了四行的大杂烩。
//
// 鉴权是两层：路由组已挂 authRequired / adminOnly（由 lead 统一装配），
// 每个 handler 里服务层再用 AuthorizeTournamentAdmin 兜一层 —— 服务层被
// 内部脚本单独调用时也不会漏判（与 penaltyHandler 同一约定）。
type appealHandler struct {
	svc *service.Service
}

// appealCreateInput 是 POST /api/penalties/:id/appeals 的入参。
//
// 两个字段都用字符串：reason 的「太长 / 为空」由服务层翻成人话，
// 让前端能把这句原样提示给玩家，而不是 "bind error"。
type appealCreateInput struct {
	Reason      string `json:"reason"`
	EvidenceURL string `json:"evidenceUrl"`
}

// create 提交申诉：POST /api/penalties/:id/appeals → 201 AppealView
//
// 回 201 + 完整投影（含判罚类型 / 赛事 / 战队）：玩家提交完会立刻在
// 「我的申诉」里看到这一条，前端可以直接把返回值插进列表，不必再发一次 GET。
func (h *appealHandler) create(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in appealCreateInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	appeal, err := h.svc.CreateAppeal(actor, id, in.Reason, in.EvidenceURL)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "appeal.create", "penalty", appeal.PenaltyID,
		describeAppealCreate(appeal))
	respondOK(c, http.StatusCreated, appeal)
}

// describeAppealCreate 把一次申诉写成一句人话：判罚类型 + 赛事 / 战队。
//
// 审计只存 targetID 时，运营翻流水还得回判罚表反查「这条是谁的、什么类型」；
// 把「类型 + 赛事 / 战队」直接写进 detail，一眼就能看懂。
func describeAppealCreate(appeal *service.AppealView) string {
	if appeal == nil {
		return ""
	}
	detail := "提交申诉"
	if appeal.Penalty != nil {
		detail += "：" + appeal.Penalty.TypeLabel
		if appeal.Penalty.TournamentTitle != "" {
			detail += " @ " + appeal.Penalty.TournamentTitle
		}
		if appeal.Penalty.TeamName != "" {
			detail += " / " + appeal.Penalty.TeamName
		}
	}
	return detail
}

// mine 我的申诉：GET /api/me/appeals → {items}
//
// 不限状态：待处理、已通过、已驳回都在一个列表里（玩家只关心「我的申诉现在怎么样了」）；
// limit 固定由服务层兜（见 appealMyLimit），这里不接受分页参数，避免前端两套翻页。
func (h *appealHandler) mine(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	items, err := h.svc.MyAppeals(user.ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminList 后台申诉队列：GET /api/admin/appeals?status=&limit=50&offset=0 → {items,total}
//
// status 缺省即「全部」：运营进来通常先看待处理的量，但也要能一键回看
// 已通过 / 已驳回的结论，默认给全部比默认给 pending 少一次点击。
// 分页参数给默认值 50：前端首屏不带参数也必须拿到一页；上限归一在服务层做。
func (h *appealHandler) adminList(c *gin.Context) {
	items, total, err := h.svc.AdminAppeals(service.AppealFilter{
		Status: c.Query("status"),
		Limit:  queryInt(c, "limit", 50),
		Offset: queryInt(c, "offset", 0),
	})
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// appealReviewInput 是 PATCH /api/admin/appeals/:id 的请求体。
type appealReviewInput struct {
	Action string `json:"action"`
	Note   string `json:"note"`
}

// review 处理申诉：PATCH /api/admin/appeals/:id {action, note?} → 200 AppealView
//
// 回 200 + 最新投影（状态 / 处理时间 / 判罚摘要）：审核完队列行要就地更新，
// 前端拿到返回值直接替换那一行，不必为了一次点击整表刷新。
// 已处理 / 判罚已撤销回 409（服务层判）：静默成功会让运营以为
// 「刚才那一下生效了」，而实际上申诉还是原来的状态。
func (h *appealHandler) review(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in appealReviewInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	appeal, err := h.svc.AdminReviewAppeal(actor, id, in.Action, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "appeal.review", "appeal", appeal.ID,
		describeAppealReview(in, appeal))
	respondOK(c, http.StatusOK, appeal)
}

// describeAppealReview 把一次申诉审核写成一句人话：结论 + 判罚类型 + 赛事 / 战队 + 备注。
//
// 备注必须进审计：申诉行本身没有 note 列（模型由 lead 定稿），
// 「当时为什么驳回」只剩这条审计能回答；detail 有 500 字上限，
// 备注在服务层已经被限制到 200 字，加上类型 / 赛事不会撑爆。
func describeAppealReview(in appealReviewInput, appeal *service.AppealView) string {
	label := "申诉驳回"
	if appeal != nil && appeal.Status == model.AppealApproved {
		label = "申诉通过"
	}
	detail := label
	if appeal != nil && appeal.Penalty != nil {
		detail += "：" + appeal.Penalty.TypeLabel
		if appeal.Penalty.TournamentTitle != "" {
			detail += " @ " + appeal.Penalty.TournamentTitle
		}
		if appeal.Penalty.TeamName != "" {
			detail += " / " + appeal.Penalty.TeamName
		}
	}
	if note := strings.TrimSpace(in.Note); note != "" {
		detail += "；备注：" + note
	}
	return detail
}

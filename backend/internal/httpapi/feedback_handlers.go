package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// feedbackHandler 是反馈入口与后台处理接口。
type feedbackHandler struct {
	svc *service.Service
}

// create 提交反馈：登录可选，匿名也能提。
func (h *feedbackHandler) create(c *gin.Context) {
	var in service.FeedbackInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.CreateFeedback(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, item)
}

// adminList 按状态列出反馈（admin）。
func (h *feedbackHandler) adminList(c *gin.Context) {
	items, err := h.svc.AdminFeedback(c.Query("status"), queryInt(c, "limit", 100))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminUpdateFeedbackInput 是 PATCH /api/admin/feedback/:id 的入参。
//
// status 与 adminNote 都可选，但至少给一个（两个都给 = 一次改两件事）。
// 用指针而不是字符串：adminNote 传空串要能表达「清空备注」，
// 而「没传」必须是「保持原样」—— 两个语义挤在一个 string 上，
// 前端每次保存都会回传旧备注，运营永远清不掉它。
type adminUpdateFeedbackInput struct {
	Status    *string `json:"status"`
	AdminNote *string `json:"adminNote"`
}

// adminUpdateStatus 推进反馈状态 / 写运营备注（admin，feedback.manage）。
//
// 为什么要 feedback.manage 而不是只靠 staff：备注会随通知发给提交人、
// 也会在详情里出现，等于「以官方口径回应用户」，与「读到这条反馈」
// 是同一格能力（见 adminDetail）；默认矩阵里 maintainer 有、organizer 没有。
//
// 回 200 + 整条反馈（而不是 204）：前端保存后要立刻显示「谁在什么时候改的」，
// 也要拿新的 updatedAt 更新队列里的那一行。
func (h *feedbackHandler) adminUpdateStatus(c *gin.Context) {
	if err := h.svc.RequirePermission(currentRole(c), service.PermFeedbackManage); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in adminUpdateFeedbackInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.AdminUpdateFeedback(currentUser(c), id, service.AdminFeedbackPatch{
		Status:    in.Status,
		AdminNote: in.AdminNote,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	// 动作名沿用 feedback.status（前端审计页已有这个标签）：
	// 它记的是「谁动过这条反馈」，具体改的是状态还是备注由 detail 说清。
	h.svc.RecordAudit(currentUser(c), "feedback.status", "feedback", item.ID,
		describeFeedbackUpdate(item, in))
	respondOK(c, http.StatusOK, item)
}

// describeFeedbackUpdate 把一次反馈更新写成一句人话（详情进审计的 detail）。
//
// 状态永远写进 detail（即使这次只改了备注）：审计列表里的一行
// 靠它就能看出「处理到哪一步了」，点开之前不必再查一次反馈。
func describeFeedbackUpdate(item *model.Feedback, in adminUpdateFeedbackInput) string {
	detail := "反馈状态 " + item.Status
	if in.AdminNote == nil {
		return detail
	}
	note := strings.TrimSpace(*in.AdminNote)
	if note == "" {
		return detail + "，清空运营备注"
	}
	return detail + "，备注：" + note
}

// adminDetail 读一条反馈的完整记录：GET /api/admin/feedback/:id
//
// 为什么单独一个详情接口：列表故意不 join 用户（每条都 join 一次是纯浪费），
// 而详情页要显示「谁提的」才能回复与回访；一次只读一条，多查一次用户值得。
//
// 反馈不存在（含 id 不是 uuid）→ 404；提交人已注销 → 仍回 200、只是没有 username，
// 因为反馈本身还在，「当时有人举报过这个人」这件事不该随着账号注销一起消失。
func (h *feedbackHandler) adminDetail(c *gin.Context) {
	// 详情里有提交人昵称 / 邮箱与联系方式：要 feedback.manage，
	// 而不是「任何 staff 都能翻」—— 反馈处置是社区治理能力，
	// 与「维护赛事 / 资讯」是两套职责（默认 maintainer 有、organizer 没有）。
	if err := h.svc.RequirePermission(currentRole(c), service.PermFeedbackManage); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	item, err := h.svc.AdminFeedbackDetail(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, item)
}

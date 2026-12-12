package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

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

type feedbackStatusInput struct {
	Status string `json:"status"`
}

// adminUpdateStatus 推进反馈状态（admin）。
func (h *feedbackHandler) adminUpdateStatus(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in feedbackStatusInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.AdminUpdateFeedbackStatus(currentUser(c), id, in.Status)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "feedback.status", "feedback", item.ID,
		"反馈状态改为 "+item.Status)
	respondOK(c, http.StatusOK, item)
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

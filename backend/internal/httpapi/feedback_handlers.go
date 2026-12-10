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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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

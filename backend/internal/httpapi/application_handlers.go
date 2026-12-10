package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// applicationHandler 是社区办赛申请的玩家入口与后台审核接口。
type applicationHandler struct {
	svc *service.Service
}

// create 提交办赛申请（需登录）。
func (h *applicationHandler) create(c *gin.Context) {
	var in service.ApplicationInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	item, err := h.svc.CreateTournamentApplication(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, item)
}

// mine 返回当前用户自己的办赛申请（需登录）。
func (h *applicationHandler) mine(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	items, err := h.svc.MyTournamentApplications(user.ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminList 按状态列出办赛申请（admin）。
func (h *applicationHandler) adminList(c *gin.Context) {
	items, err := h.svc.AdminTournamentApplications(c.Query("status"), queryInt(c, "limit", 100))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

type applicationReviewInput struct {
	Status     string `json:"status"`
	ReviewNote string `json:"reviewNote"`
}

// adminReview 通过 / 拒绝一条申请；通过时自动创建 draft 赛事并回传 tournamentId（admin）。
func (h *applicationHandler) adminReview(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in applicationReviewInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	item, tournamentID, err := h.svc.ReviewTournamentApplication(currentUser(c), id, in.Status, in.ReviewNote)
	if err != nil {
		respondError(c, err)
		return
	}
	detail := "办赛申请状态改为 " + string(item.Status)
	if tournamentID != "" {
		detail += "，已创建赛事草稿 " + tournamentID
	}
	h.svc.RecordAudit(currentUser(c), "application.review", "tournament_application", item.ID, detail)
	respondOK(c, http.StatusOK, gin.H{"application": item, "tournamentId": tournamentID})
}

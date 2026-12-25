package httpapi

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type lftHandler struct {
	svc *service.Service
}

func (h *lftHandler) list(c *gin.Context) {
	// 波 P103：招募大厅真分页——service 侧 Limit(60) 写死改成 limit/offset +
	// total，前端 Pagination 组件按 offset=(page-1)*limit 翻页。不传参时
	// limit 缺省 60、offset=0，行为与原来一致。
	limit, _ := strconv.Atoi(c.Query("limit"))
	offset, _ := strconv.Atoi(c.Query("offset"))
	if offset < 0 {
		offset = 0
	}
	posts, total, err := h.svc.ListLFT(c.Query("role"), c.Query("tier"), limit, offset)
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, gin.H{"items": posts, "total": total})
}

func (h *lftHandler) me(c *gin.Context) {
	post, err := h.svc.GetMyLFT(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, post)
}

func (h *lftHandler) upsert(c *gin.Context) {
	var in service.LFTInput
	if !bindJSON(c, &in) {
		return
	}
	post, err := h.svc.UpsertLFT(currentUser(c).ID, in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, post)
}

func (h *lftHandler) close(c *gin.Context) {
	if err := h.svc.CloseLFT(currentUser(c).ID); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

type inviteInput struct {
	TeamID string `json:"teamId"`
	UserID string `json:"userId"`
}

func (h *lftHandler) invite(c *gin.Context) {
	var in inviteInput
	if !bindJSON(c, &in) {
		return
	}
	invite, err := h.svc.InviteLFT(currentUser(c).ID, in.TeamID, in.UserID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, invite)
}

func (h *lftHandler) invites(c *gin.Context) {
	invites, err := h.svc.MyInvites(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": invites})
}

func (h *lftHandler) accept(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	team, err := h.svc.RespondInvite(currentUser(c).ID, id, true)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

func (h *lftHandler) decline(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if _, err := h.svc.RespondInvite(currentUser(c).ID, id, false); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

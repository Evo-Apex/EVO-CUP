package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type teamHandler struct {
	svc *service.Service
}

func (h *teamHandler) create(c *gin.Context) {
	var in service.CreateTeamInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	team, err := h.svc.CreateTeam(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, team)
}

func (h *teamHandler) list(c *gin.Context) {
	teams, err := h.svc.ListTeams(0)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": teams})
}

func (h *teamHandler) mine(c *gin.Context) {
	teams, err := h.svc.MyTeams(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": teams})
}

func (h *teamHandler) detail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	team, err := h.svc.TeamDetail(id, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

func (h *teamHandler) lookup(c *gin.Context) {
	team, err := h.svc.FindTeamByInviteCode(c.Query("code"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

type joinTeamInput struct {
	Code string `json:"code"`
}

func (h *teamHandler) join(c *gin.Context) {
	var in joinTeamInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	team, err := h.svc.JoinTeamByCode(currentUser(c).ID, in.Code)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

type memberRoleInput struct {
	Role string `json:"role"`
}

func (h *teamHandler) updateMemberRole(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	userID, ok := pathID(c, "userId")
	if !ok {
		return
	}
	var in memberRoleInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	team, err := h.svc.UpdateMemberRole(currentUser(c).ID, teamID, userID, in.Role)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

func (h *teamHandler) removeMember(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	userID, ok := pathID(c, "userId")
	if !ok {
		return
	}
	if err := h.svc.RemoveTeamMember(currentUser(c).ID, teamID, userID); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

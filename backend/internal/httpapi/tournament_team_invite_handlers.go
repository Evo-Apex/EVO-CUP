package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// tournamentTeamInviteHandler 是战队级赛事邀请的三个口子（波 P10）：
//
//	POST /api/organizer/tournaments/:id/invites      主办邀请一支队
//	GET  /api/me/tournament-invites                  我当队长的队收着的待回应邀请
//	POST /api/me/tournament-invites/:id/accept       队长接受（走报名）
//	POST /api/me/tournament-invites/:id/decline      队长拒绝（留痕）
type tournamentTeamInviteHandler struct {
	svc *service.Service
}

func (h *tournamentTeamInviteHandler) create(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in struct {
		TeamID string `json:"teamId"`
	}
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.CreateTeamTournamentInvite(currentUser(c), id, in.TeamID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, view)
}

func (h *tournamentTeamInviteHandler) list(c *gin.Context) {
	items, err := h.svc.MyTournamentTeamInvites(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *tournamentTeamInviteHandler) listOrg(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.OrgTournamentTeamInvites(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *tournamentTeamInviteHandler) accept(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.RespondTournamentTeamInvite(currentUser(c), id, true)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

func (h *tournamentTeamInviteHandler) decline(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.RespondTournamentTeamInvite(currentUser(c), id, false)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

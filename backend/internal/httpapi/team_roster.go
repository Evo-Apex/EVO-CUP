package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

func (h *adminHandler) teamRoster(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.TeamRoster(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

func (h *adminHandler) saveTeamRoster(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in struct {
		Version     string   `json:"version" binding:"required"`
		SelectedIDs []string `json:"selectedIds" binding:"required"`
	}
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.SaveTeamRoster(currentUser(c), id, in.Version, in.SelectedIDs)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

func (h *adminHandler) publishTeamRoster(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in struct {
		Version string                     `json:"version" binding:"required"`
		Group   *service.RosterGroupChange `json:"captainGroup"`
	}
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.PublishTeamRoster(currentUser(c), id, in.Version, in.Group); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"rosterPublished": true})
}

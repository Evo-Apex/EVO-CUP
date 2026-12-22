package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

func (h *playerHandler) metalMedal(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	award, err := h.svc.PlayerMetalMedal(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"award": award})
}

func (h *playerHandler) metalMedals(c *gin.Context) {
	list, err := h.svc.AdminMetalMedals(currentUser(c), c.Query("q"), c.Query("status"), queryInt(c, "limit", 25), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, list)
}

func (h *playerHandler) adjustMetalMedal(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var input service.MetalMedalAdjustment
	if !bindJSON(c, &input) {
		return
	}
	if err := h.svc.AdjustMetalMedal(currentUser(c), id, input); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}

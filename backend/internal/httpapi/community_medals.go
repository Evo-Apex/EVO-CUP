package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

func (h *playerHandler) communityMedals(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	rows, err := h.svc.PlayerCommunityMedals(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": rows})
}
func (h *playerHandler) communityMedalList(c *gin.Context) {
	list, err := h.svc.AdminCommunityMedals(currentUser(c), c.Param("kind"), c.Query("q"), c.Query("status"), queryInt(c, "limit", 25), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, list)
}
func (h *playerHandler) adjustCommunityMedal(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.MetalMedalAdjustment
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.AdjustCommunityMedal(currentUser(c), c.Param("kind"), id, in); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}
func (h *playerHandler) postReview(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	review, err := h.svc.GetPostReview(currentUser(c), id, c.Query("medal"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, review)
}
func (h *playerHandler) updatePostReview(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.ReviewChange
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.TagPostReview(currentUser(c), id, in); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}
func (h *playerHandler) settlePostReview(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in struct {
		Medal   string `json:"medal"`
		Version string `json:"version"`
	}
	if !bindJSON(c, &in) {
		return
	}
	count, err := h.svc.SettlePostReview(currentUser(c), id, in.Medal, in.Version)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"awarded": count})
}

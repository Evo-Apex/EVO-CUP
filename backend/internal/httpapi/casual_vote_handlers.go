package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// casualVoteHandler 是「开黑时间投票」（波 P8）的四个口子：
//
//	POST /api/casual-votes            登录玩家投一票（日期 × 时段 upsert）
//	GET  /api/casual-votes/summary    公开热度表（日期 × 时段 票数）
//	GET  /api/casual-votes/mine       我的票（登录）
//	GET  /api/admin/casual-votes      后台反馈页全量票面（casualVotes.manage）
//	DELETE /api/admin/casual-votes/:id 删一票（casualVotes.manage）
type casualVoteHandler struct {
	svc *service.Service
}

func (h *casualVoteHandler) create(c *gin.Context) {
	var in service.CasualVoteSlotInput
	if !bindJSON(c, &in) {
		return
	}
	row, err := h.svc.UpsertCasualVote(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, row)
}

func (h *casualVoteHandler) summary(c *gin.Context) {
	cells, err := h.svc.CasualVoteSummary()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": cells, "threshold": h.svc.CasualVoteThreshold()})
}

func (h *casualVoteHandler) mine(c *gin.Context) {
	rows, err := h.svc.MyCasualVotes(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": rows})
}

func (h *casualVoteHandler) adminList(c *gin.Context) {
	rows, err := h.svc.AdminCasualVotes()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": rows})
}

func (h *casualVoteHandler) adminDelete(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.AdminDeleteCasualVote(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	user := currentUser(c)
	h.svc.RecordAudit(user, "casual_vote.delete", "casual_vote", id,
		"删除开黑投票 "+id)
	respondOK(c, http.StatusOK, gin.H{"deleted": true})
}

func (h *casualVoteHandler) adminBulkDelete(c *gin.Context) {
	var in struct {
		IDs []string `json:"ids"`
	}
	if !bindJSON(c, &in) {
		return
	}
	deleted, failed, err := h.svc.AdminBulkDeleteCasualVotes(currentUser(c), in.IDs)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"deleted": deleted, "failed": failed})
}

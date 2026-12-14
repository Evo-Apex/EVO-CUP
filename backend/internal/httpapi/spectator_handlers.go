package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// spectatorHandler 是「观战」通道：申请自动通过、与我/报名完全分流。
type spectatorHandler struct {
	svc *service.Service
}

// apply 申请观战（需登录）：自动通过，返回 {status, spectatorCount}。
func (h *spectatorHandler) apply(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	result, err := h.svc.ApplyForSpectator(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, result)
}

// status 返回当前用户的观战状态 / 观战人数 / 房间码可见性（需登录）。
func (h *spectatorHandler) status(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.SpectatorState(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// withdraw 撤回观战申请（需登录）。
func (h *spectatorHandler) withdraw(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.WithdrawSpectator(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// adminList 返回某场赛事的观战名单（admin）：{items, count}。
func (h *spectatorHandler) adminList(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.AdminTournamentSpectators(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "count": len(items)})
}

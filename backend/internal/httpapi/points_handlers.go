package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// pointsHandler 是积分中心的两个只读榜单，不登录也能看。
// 响应与登录态无关，因此走 respondPublicJSON（弱 ETag + 5s SWR）。
type pointsHandler struct {
	svc *service.Service
}

// teams 返回战队榜：按全部队员的平均 ELO 排。
func (h *pointsHandler) teams(c *gin.Context) {
	res, err := h.svc.PointsTeams(queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

// players 返回选手榜：按个人 ELO 排，带个人击杀、助攻、伤害。
func (h *pointsHandler) players(c *gin.Context) {
	res, err := h.svc.PointsPlayers(queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

// ---- 回灌(2026-12-17):overview/standings 两接口(前端积分中心在用) ----

// overview 返回总览与两个榜首。
func (h *pointsHandler) overview(c *gin.Context) {
	res, err := h.svc.PointsOverview(c.Query("division"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

// standings 返回团队总榜。
func (h *pointsHandler) standings(c *gin.Context) {
	res, err := h.svc.PointsStandings(c.Query("division"), queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

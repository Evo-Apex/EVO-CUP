package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// pointsHandler 是积分中心的只读接口，全部允许未登录访问。
// 三个接口的响应与登录态无关，因此都走 respondPublicJSON（弱 ETag + 5s SWR）。
type pointsHandler struct {
	svc *service.Service
}

// overview 返回组别概览与两个榜首。
func (h *pointsHandler) overview(c *gin.Context) {
	res, err := h.svc.PointsOverview(c.Query("division"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

// standings 返回组别内的团队积分榜。
func (h *pointsHandler) standings(c *gin.Context) {
	res, err := h.svc.PointsStandings(c.Query("division"), queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

// players 返回组别内的选手积分榜。
func (h *pointsHandler) players(c *gin.Context) {
	res, err := h.svc.PointsPlayers(c.Query("division"), queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

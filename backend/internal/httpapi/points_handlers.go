package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// pointsHandler 是积分中心的只读接口，全部允许未登录访问。
// 三个接口的响应与登录态无关，因此都走 respondPublicJSON（弱 ETag + 5s SWR）。
//
// division 参数已经合并：后端仍接受它（旧前端会传），但一律忽略，
// 三个接口都返回「整个赛季」的总榜；非法的旧组别名也不会变成 400。
type pointsHandler struct {
	svc *service.Service
}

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

// players 返回选手总榜（战队成绩归属到个人，ELO 归个人自己）。
func (h *pointsHandler) players(c *gin.Context) {
	res, err := h.svc.PointsPlayers(c.Query("division"), queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

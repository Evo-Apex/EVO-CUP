package httpapi

import (
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// dropHandler 是跳点板（DROP BOARD）接口。
type dropHandler struct {
	svc *service.Service
}

// board 返回跳点板；登录后带 myTeamId / canPick。
func (h *dropHandler) board(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	board, err := h.svc.DropBoard(id, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, board)
}

type dropPickInput struct {
	POI string `json:"poi"`
}

// pick 当前顺位队伍的队长提交点位。
func (h *dropHandler) pick(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in dropPickInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	board, err := h.svc.PickDropPOI(currentUser(c), id, in.POI)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, board)
}

type dropResetInput struct {
	Map string `json:"map"`
}

// reset 清空选点与顺序，可选换地图（admin）。
func (h *dropHandler) reset(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in dropResetInput
	if err := c.ShouldBindJSON(&in); err != nil && !errors.Is(err, io.EOF) {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	board, err := h.svc.ResetDropBoard(currentUser(c), id, in.Map)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "drop.reset", "tournament", board.TournamentID,
		"重置跳点板：地图="+board.Map)
	respondOK(c, http.StatusOK, board)
}

package httpapi

import (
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
	board, err := h.svc.DropBoard(id, viewer, c.Query("mode"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, board)
}

type dropPickInput struct {
	POI  string `json:"poi"`
	Mode string `json:"mode"`
}

// pick 当前顺位队伍的队长提交点位。
func (h *dropHandler) pick(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in dropPickInput
	if !bindJSON(c, &in) {
		return
	}
	board, err := h.svc.PickDropPOI(currentUser(c), id, in.POI, in.Mode)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, board)
}

type dropResetInput struct {
	Map  string `json:"map"`
	Mode string `json:"mode"`
}

// reset 清空选点与顺序，可选换地图（admin）。
func (h *dropHandler) reset(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in dropResetInput
	// reset 允许空 body（等价于「只清空选点、不换地图」）。
	if !bindJSONOptional(c, &in) {
		return
	}
	board, err := h.svc.ResetDropBoard(currentUser(c), id, in.Map, in.Mode)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "drop.reset", "tournament", board.TournamentID,
		"重置跳点板：地图="+board.Map)
	respondOK(c, http.StatusOK, board)
}

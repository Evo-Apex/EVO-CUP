package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// captainHandler 是队长通道（波 P11）：创建者对自建娱乐 / 竞技场赛事
// 记分 + 手动收尾。归属闸在 service 层按 tournaments.created_by 判，
// 路由挂在 organizer 组里只是借它的登录中间件。
type captainHandler struct {
	svc *service.Service
}

// createMatch 队长开下一局。
func (h *captainHandler) createMatch(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in createMatchInput
	if !bindJSON(c, &in) {
		return
	}
	match, err := h.svc.CreateMatchForCaptain(currentUser(c), id, in.MapName)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, match)
}

// submitResults 队长录入单局成绩（名次 + 击杀）。
func (h *captainHandler) submitResults(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in submitResultsInput
	if !bindJSON(c, &in) {
		return
	}
	standings, err := h.svc.SubmitResultsForCaptain(currentUser(c), id, in.Results)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, standings)
}

// finish 队长确认结束比赛。
func (h *captainHandler) finish(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.FinishTournamentByCaptain(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

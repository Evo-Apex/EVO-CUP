package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// landingHandler 是比赛的落点：看（不用登录）、选点、回来、重新抽签。权限在 service 里判。
type landingHandler struct {
	svc *service.Service
}

func (h *landingHandler) show(c *gin.Context) {
	h.respond(c)(h.svc.Landing(c.Param("id"), currentUser(c)))
}

func (h *landingHandler) pick(c *gin.Context) {
	var in struct {
		Map  string `json:"map"`
		Spot string `json:"spot"`
	}
	if !bindJSON(c, &in) {
		return
	}
	h.respond(c)(h.svc.PickLanding(currentUser(c), c.Param("id"), in.Map, in.Spot))
}

func (h *landingHandler) comeBack(c *gin.Context) {
	h.respond(c)(h.svc.ReturnLanding(currentUser(c), c.Param("id")))
}

func (h *landingHandler) reset(c *gin.Context) {
	h.respond(c)(h.svc.ResetLanding(currentUser(c), c.Param("id")))
}

func (h *landingHandler) respond(c *gin.Context) func(*service.LandingView, error) {
	return func(view *service.LandingView, err error) {
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, view)
	}
}

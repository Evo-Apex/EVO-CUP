package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// analyticsHandler 是埋点上报与后台流量看板接口。
type analyticsHandler struct {
	svc *service.Service
}

// track 记录一次浏览事件：无需登录，登录时自动带上 userId。
func (h *analyticsHandler) track(c *gin.Context) {
	var in service.AnalyticsTrackInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	if err := h.svc.TrackAnalytics(currentUser(c), in); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, gin.H{"ok": true})
}

// report 返回最近 days 天的流量看板（admin）。
func (h *analyticsHandler) report(c *gin.Context) {
	res, err := h.svc.AnalyticsReport(queryInt(c, "days", 14))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

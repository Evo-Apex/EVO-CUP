package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// siteStatsHandler 给首页「赛事统计」三个大数字，允许未登录访问。
type siteStatsHandler struct {
	svc *service.Service
}

// get 返回注册的战队数、选手数、已举办的比赛数。
func (h *siteStatsHandler) get(c *gin.Context) {
	res, err := h.svc.SiteStats()
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

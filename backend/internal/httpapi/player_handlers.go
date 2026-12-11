package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// playerHandler 是「选手卡片」公开接口，无需登录。
type playerHandler struct {
	svc *service.Service
}

// profile 返回 GET /api/players/:id 的公开选手资料。
// 响应只含公开字段（不含 email / steamId / 段位截图），与登录态无关。
func (h *playerHandler) profile(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	res, err := h.svc.PlayerProfile(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

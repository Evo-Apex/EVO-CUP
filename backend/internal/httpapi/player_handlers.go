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
//
// 走 respondPublicJSON：内容是用户维度的公开只读数据，对所有人一致（没有
// myRegistration / liked 这类个性化字段），所以可以安全地挂弱 ETag + Cache-Control，
// 重复抓取直接退化成 304，省掉整包 JSON 的序列化与传输。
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
	respondPublicJSON(c, http.StatusOK, res)
}

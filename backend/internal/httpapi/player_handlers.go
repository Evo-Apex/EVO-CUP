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

// eloHistory 返回 GET /api/players/:id/elo-history 的 ELO 走势。
//
// 公开只读、与选手卡片同权限：走势只含公开的分数与赛事标题（没有 email /
// steamId 这类私有字段），所以同样可以安全地挂弱 ETag + Cache-Control。
//
// limit 的缺省 / 上限归一在 service 层做：这里传 0 表示「用默认值」。
// 非法 limit 不返回 400 —— 折线少几个点，好过整个接口失败。
func (h *playerHandler) eloHistory(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	res, err := h.svc.PlayerEloHistory(id, queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, res)
}

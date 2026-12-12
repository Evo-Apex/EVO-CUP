package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// penaltyViewHandler 是玩家侧的「我的判罚」读口：GET /api/me/penalties。
//
// 为什么与 penaltyHandler（后台判罚总账 + 举报治理）分开：
// 那个类型在 /api/admin 下，读写的是全站判罚（筛选 / 撤销 / 举报处置）；
// 这个类型只服务登录玩家看「与我有关的那几条」，鉴权也从「后台管理员」
// 变成「登录本人」。两者混在一个类型里，路由那段就会读成
// 「admin.penalties 同时服务 /api/me」，接线时最容易把后台闸门挂到玩家口上。
//
// 鉴权是两层：路由组已挂 authRequired（由 lead 统一装配），
// handler 里再判一次 currentUser —— 与 appeals.mine / teams.mine 同一约定，
// 服务层 MyPenalties 还会对空 userID 再兜一次 401。
type penaltyViewHandler struct {
	svc *service.Service
}

// mine 我的判罚：GET /api/me/penalties → {items}
//
// 返回 {items} 而不是裸数组：与 GET /api/me/appeals 同一形状，
// 前端两个「我的」页面可以共用同一套列表容器；以后要加分页游标
// 也只需在同一对象里加键，不必把裸数组改成对象。
//
// 不接收任何过滤参数：玩家端只回答「我 / 我的队伍被处罚过什么」，
// 类型筛选交给前端在已取回的小列表上做（最多 100 条），
// 后端多一个 ?type= 只会多一条「传错就 400」的路径。
func (h *penaltyViewHandler) mine(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	items, err := h.svc.MyPenalties(user.ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// transferHandler 是转会池 / 转会报价 / 转会大厅的 HTTP 入口。
//
// 分工：这一层只做「取参数 → 调服务 → 回包」，资格判定（队长身份、是否开放、
// 是否满员、是否重复报价）与换队事务全部在 service/transfer.go ——
// 那里才能被不起数据库的单测覆盖（见 transfer_test.go）。
type transferHandler struct {
	svc *service.Service
}

// pool 处理 GET /api/transfers/pool?q=&limit=&offset=
//
// 需要登录（路由挂 authRequired）：池子里有 EA ID 与段位，
// 公开列出等于给爬虫一份「全站可挖角名单」。
// 波 P102：分页 + total（max limit 50→200，原 50 条截断实锤）。
func (h *transferHandler) pool(c *gin.Context) {
	items, total, err := h.svc.TransferPool(currentUser(c), c.Query("q"), c.Query("mode"), queryInt(c, "limit", 0), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// createOffer 处理 POST /api/transfers/offers {userId, message?}
//
// 返回 201：这是一次「创建待处理报价」，不是立刻完成换队；
// 换队要等选手在收件箱里点接受。
func (h *transferHandler) createOffer(c *gin.Context) {
	var in service.TransferOfferInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.CreateTransferOffer(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, view)
}

// mine 处理 GET /api/me/transfers：我的转会收件箱（待处理在前，最近已处理在后）。
func (h *transferHandler) mine(c *gin.Context) {
	items, err := h.svc.MyTransferOffers(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// accept 处理 POST /api/transfers/offers/:id/accept。
//
// 只能由被邀请的选手本人操作（服务层按 offer.UserID 判定，非本人 403）：
// 队长不能替选手点接受，否则转会就退化成单向拉人。
func (h *transferHandler) accept(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.AcceptTransferOffer(currentUser(c).ID, id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// decline 处理 POST /api/transfers/offers/:id/decline。
func (h *transferHandler) decline(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.DeclineTransferOffer(currentUser(c).ID, id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// hall 处理 GET /api/transfers?limit=：公开的转会大厅（只含已成功的转会）。
func (h *transferHandler) hall(c *gin.Context) {
	items, err := h.svc.TransferHall(queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminList 处理 GET /api/admin/transfers：后台全量流水。
// 路由在 admin 组下（authRequired + adminOnly），这里不重复判权。
func (h *transferHandler) adminList(c *gin.Context) {
	items, err := h.svc.AdminTransfers(queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

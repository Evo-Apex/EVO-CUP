package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

type shopHandler struct{ svc *service.Service }

func registerShopRoutes(api *gin.RouterGroup, svc *service.Service) {
	h := &shopHandler{svc: svc}
	api.GET("/shop", h.catalog)
	api.GET("/shop/frame/:userId", h.frame)
	// 波 P109：曝光 beacon——公开无鉴权，fire-and-forget，防脏 id 靠服务层 400。
	api.POST("/shop/brands/:id/view", h.brandStat)
	// 波 P111：小广告——公开读位 + 曝光 beacon（计入关联品牌日聚合）。
	api.GET("/shop/ads", h.ads)
	api.POST("/shop/ads/:id/view", h.adStat)

	// 私人订单含运单号或兑换码，不得进入浏览器共享缓存。
	private := func(c *gin.Context) { c.Header("Cache-Control", "private, no-store"); c.Next() }
	buyer := api.Group("/shop", private, authRequired(svc))
	buyer.GET("/me", h.me)
	buyer.PUT("/frame", h.wearFrame)
	buyer.PUT("/wishlist/:id", h.wishlist)
	buyer.POST("/orders", h.create)
	buyer.GET("/orders/:id/code", h.orderCode)
	buyer.POST("/orders/:id/confirm", h.confirm)
	buyer.POST("/orders/:id/cancel", h.cancel)
	buyer.POST("/orders/:id/complete", h.complete)

	admin := api.Group("/admin/shop", private, authRequired(svc), adminOnly(svc), func(c *gin.Context) {
		if !svc.CanManageShop(currentUser(c)) {
			respondError(c, service.Forbidden("此账号没有商城管理权限"))
			return
		}
		c.Next()
	})
	admin.GET("", h.dashboard)
	admin.GET("/orders", h.orders)
	admin.PUT("/brands/:id", h.brand)
	admin.PUT("/brands/sort", h.brandSort)
	admin.DELETE("/brands/:id", h.brandDelete)
	admin.PUT("/campaigns/:id", h.campaign)
	admin.PUT("/ads/:id", h.ad)
	admin.DELETE("/ads/:id", h.adDelete)
	admin.PUT("/products/:id", h.product)
	admin.POST("/products/:id/codes", h.codes)
	admin.POST("/products/:id/release", h.release)
	admin.GET("/orders/:id/shipping", h.shipping)
	admin.POST("/orders/:id/claim", h.claim)
	admin.POST("/orders/:id/release", h.releaseClaim)
	admin.POST("/orders/:id/takeover", h.takeover)
	admin.POST("/orders/:id/ship", h.ship)
	admin.POST("/orders/:id/cancel", h.refund)
}

func shopResponse(c *gin.Context, data any, err error) {
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, data)
}

// brandStat 曝光 beacon（波 P109）：kind 为 view（品牌详情页浏览）或 click
// （轮播/商品卡品牌入口点击）。前端不等响应，日聚合 upsert +1。
func (h *shopHandler) brandStat(c *gin.Context) {
	var body struct {
		Kind string `json:"kind"`
	}
	_ = c.ShouldBindJSON(&body)
	shopResponse(c, gin.H{"ok": true}, h.svc.RecordBrandStat(c.Param("id"), body.Kind))
}

func (h *shopHandler) catalog(c *gin.Context) {
	data, err := h.svc.ShopCatalog()
	if err != nil {
		respondError(c, err)
		return
	}
	// 商品含实时余量。前端在兑换后主动刷新，不能向它返回上一笔交易前的缓存。
	c.Header("Cache-Control", "no-store")
	respondOK(c, http.StatusOK, data)
}

func (h *shopHandler) me(c *gin.Context) {
	data, err := h.svc.MyShop(currentUser(c))
	shopResponse(c, data, err)
}

func (h *shopHandler) orderCode(c *gin.Context) {
	code, err := h.svc.ShopOrderCode(currentUser(c), c.Param("id"))
	shopResponse(c, gin.H{"code": code}, err)
}

func (h *shopHandler) frame(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	data, err := h.svc.ShopFrame(c.Param("userId"))
	shopResponse(c, data, err)
}

func (h *shopHandler) wearFrame(c *gin.Context) {
	var in struct {
		ProductID *string `json:"productId"`
	}
	if !bindJSON(c, &in) {
		return
	}
	if in.ProductID == nil {
		respondError(c, service.BadRequest("请选择头像框，卸下时传入空字符串"))
		return
	}
	data, err := h.svc.SetShopFrame(currentUser(c), *in.ProductID)
	shopResponse(c, data, err)
}

func (h *shopHandler) wishlist(c *gin.Context) {
	var in struct {
		Wished *bool `json:"wished"`
	}
	if !bindJSON(c, &in) {
		return
	}
	if in.Wished == nil {
		respondError(c, service.BadRequest("请指定心愿单状态"))
		return
	}
	err := h.svc.SetShopWish(currentUser(c), c.Param("id"), *in.Wished)
	shopResponse(c, gin.H{"ok": true}, err)
}

func (h *shopHandler) create(c *gin.Context) {
	var in service.ShopOrderInput
	if !bindJSON(c, &in) {
		return
	}
	data, err := h.svc.CreateShopOrder(currentUser(c), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) confirm(c *gin.Context) {
	var in service.ShopOrderInput
	if !bindJSON(c, &in) {
		return
	}
	data, err := h.svc.ConfirmShopOrder(currentUser(c), c.Param("id"), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) cancel(c *gin.Context) {
	data, err := h.svc.CancelShopOrder(currentUser(c), c.Param("id"))
	shopResponse(c, data, err)
}

func (h *shopHandler) complete(c *gin.Context) {
	data, err := h.svc.CompleteShopOrder(currentUser(c), c.Param("id"))
	shopResponse(c, data, err)
}

func (h *shopHandler) dashboard(c *gin.Context) {
	data, err := h.svc.ShopAdmin(currentUser(c))
	shopResponse(c, data, err)
}

func (h *shopHandler) orders(c *gin.Context) {
	data, err := h.svc.ShopAdminOrders(currentUser(c), c.Query("status"), queryInt(c, "limit", 50), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	orders, err := h.svc.ShopAdminClaims(currentUser(c), data.Orders)
	shopResponse(c, gin.H{"orders": orders, "total": data.Total}, err)
}

func (h *shopHandler) brand(c *gin.Context) {
	var in model.ShopBrand
	if !bindJSON(c, &in) {
		return
	}
	in.ID = c.Param("id")
	data, err := h.svc.SaveShopBrand(currentUser(c), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) brandDelete(c *gin.Context) {
	err := h.svc.DeleteShopBrand(currentUser(c), c.Param("id"))
	shopResponse(c, gin.H{"deleted": true}, err)
}

func (h *shopHandler) brandSort(c *gin.Context) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !bindJSON(c, &body) {
		return
	}
	err := h.svc.ReorderShopBrands(currentUser(c), body.IDs)
	shopResponse(c, gin.H{"sorted": len(body.IDs)}, err)
}

func (h *shopHandler) campaign(c *gin.Context) {
	var in model.ShopCampaign
	if !bindJSON(c, &in) {
		return
	}
	in.ID = c.Param("id")
	data, err := h.svc.SaveShopCampaign(currentUser(c), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) ads(c *gin.Context) {
	data, err := h.svc.ShopAds(c.Query("position"))
	shopResponse(c, data, err)
}

func (h *shopHandler) ad(c *gin.Context) {
	var in model.ShopAd
	if !bindJSON(c, &in) {
		return
	}
	in.ID = c.Param("id")
	data, err := h.svc.SaveShopAd(currentUser(c), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) adDelete(c *gin.Context) {
	err := h.svc.DeleteShopAd(currentUser(c), c.Param("id"))
	shopResponse(c, gin.H{"deleted": true}, err)
}

func (h *shopHandler) adStat(c *gin.Context) {
	var in struct {
		Kind string `json:"kind"`
	}
	if !bindJSON(c, &in) {
		return
	}
	err := h.svc.RecordAdStat(c.Param("id"), in.Kind)
	shopResponse(c, gin.H{"ok": true}, err)
}

func (h *shopHandler) product(c *gin.Context) {
	var in model.ShopProduct
	if !bindJSON(c, &in) {
		return
	}
	in.ID = c.Param("id")
	data, err := h.svc.SaveShopProduct(currentUser(c), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) codes(c *gin.Context) {
	var in struct {
		Codes []string `json:"codes"`
	}
	if !bindJSON(c, &in) {
		return
	}
	err := h.svc.AddShopCodes(currentUser(c), c.Param("id"), in.Codes)
	shopResponse(c, gin.H{"added": len(in.Codes)}, err)
}

func (h *shopHandler) release(c *gin.Context) {
	var in service.ShopReleaseInput
	if !bindJSON(c, &in) {
		return
	}
	data, err := h.svc.ReleaseShopStock(currentUser(c), c.Param("id"), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) claim(c *gin.Context) {
	id, err := h.svc.ClaimShopOrder(currentUser(c), c.Param("id"), nil)
	shopResponse(c, gin.H{"claimId": id}, err)
}

func (h *shopHandler) releaseClaim(c *gin.Context) {
	var in struct {
		ClaimID   string `json:"claimId"`
		Unshipped bool   `json:"unshipped"`
	}
	if !bindJSON(c, &in) {
		return
	}
	err := h.svc.ReleaseShopClaim(currentUser(c), c.Param("id"), in.ClaimID, in.Unshipped)
	shopResponse(c, gin.H{"ok": true}, err)
}

func (h *shopHandler) takeover(c *gin.Context) {
	var in service.ShopTakeover
	if !bindJSON(c, &in) {
		return
	}
	id, err := h.svc.ClaimShopOrder(currentUser(c), c.Param("id"), &in)
	shopResponse(c, gin.H{"claimId": id}, err)
}

func (h *shopHandler) shipping(c *gin.Context) {
	data, err := h.svc.ShopShipping(currentUser(c), c.Param("id"))
	shopResponse(c, data, err)
}

func (h *shopHandler) ship(c *gin.Context) {
	var in service.ShopDispatch
	if !bindJSON(c, &in) {
		return
	}
	data, err := h.svc.ShipShopOrder(currentUser(c), c.Param("id"), in)
	shopResponse(c, data, err)
}

func (h *shopHandler) refund(c *gin.Context) {
	var in struct {
		ClaimID string `json:"claimId"`
		Reason  string `json:"reason"`
	}
	if !bindJSON(c, &in) {
		return
	}
	data, err := h.svc.RefundShopOrder(currentUser(c), c.Param("id"), in.Reason, in.ClaimID)
	shopResponse(c, data, err)
}

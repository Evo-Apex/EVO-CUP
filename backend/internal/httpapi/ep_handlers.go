package httpapi

import (
	"net/http"
	"strconv"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

func registerEPRoutes(api *gin.RouterGroup, svc *service.Service) {
	private := api.Group("", authRequired(svc), func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Next()
	})
	admin := private.Group("/admin/ep", func(c *gin.Context) {
		if !svc.CanManageEP(currentUser(c)) {
			respondError(c, service.Forbidden("无权管理 EP"))
			return
		}
		c.Next()
	})
	history := func(c *gin.Context) {
		actor := currentUser(c)
		userID := c.Param("id")
		if userID == "" {
			userID = actor.ID
		}
		w, err := svc.EPHistory(actor, userID, queryInt(c, "limit", 30), queryInt(c, "offset", 0))
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, w)
	}
	private.GET("/me/ep", history)
	private.GET("/me/ep/balance", func(c *gin.Context) {
		balance, err := svc.EPBalance(currentUser(c))
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, balance)
	})
	admin.GET("/stats", func(c *gin.Context) {
		stats, err := svc.EPStats(currentUser(c))
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, stats)
	})
	admin.GET("/users", func(c *gin.Context) {
		items, err := svc.FindEPUsers(currentUser(c), c.Query("q"))
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, gin.H{"items": items})
	})
	admin.GET("/users/:id", history)
	admin.POST("/adjust", func(c *gin.Context) {
		var in service.EPAdjustment
		if !bindJSON(c, &in) {
			return
		}
		w, err := svc.AdjustEP(currentUser(c), in)
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, w)
	})
	admin.GET("/tournaments", func(c *gin.Context) {
		items, err := svc.EPEvents(currentUser(c))
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, gin.H{"items": items})
	})
	admin.GET("/tournaments/:id/preview", func(c *gin.Context) {
		var rate *float64
		if raw, ok := c.GetQuery("multiplier"); ok {
			n, err := strconv.ParseFloat(raw, 64)
			if err != nil {
				respondError(c, service.BadRequest("请填写正确的 EP 倍率"))
				return
			}
			rate = &n
		}
		p, err := svc.PreviewEP(currentUser(c), c.Param("id"), rate)
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, p)
	})
	admin.POST("/tournaments/:id/confirm", func(c *gin.Context) {
		var in service.EPConfirmation
		if !bindJSON(c, &in) {
			return
		}
		p, err := svc.ConfirmEP(currentUser(c), c.Param("id"), in)
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, p)
	})
}

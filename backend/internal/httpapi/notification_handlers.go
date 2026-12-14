package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// notificationHandler 暴露站内通知与审计日志读取。
type notificationHandler struct {
	svc *service.Service
}

// list 返回当前用户最近的通知与全部未读数：GET /api/notifications?limit=20
func (h *notificationHandler) list(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	res, err := h.svc.Notifications(user.ID, queryInt(c, "limit", 20))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

// markRead 标记单条通知已读：POST /api/notifications/:id/read
func (h *notificationHandler) markRead(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.MarkNotificationRead(user.ID, id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// markAllRead 一键全部已读：POST /api/notifications/read-all
func (h *notificationHandler) markAllRead(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	if err := h.svc.MarkAllNotificationsRead(user.ID); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// audit 返回最近的管理操作审计：GET /api/admin/audit?limit=50（仅管理员）
func (h *notificationHandler) audit(c *gin.Context) {
	// 与 summary / export / filtered 同键 audit.read（体检修补）：导航条目
	// 只是帘子——没有键闸门时任何 staff 直接打 API 就能读全量审计流水。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermAuditRead); err != nil {
		respondError(c, err)
		return
	}
	items, err := h.svc.AuditLogs(queryInt(c, "limit", 50))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

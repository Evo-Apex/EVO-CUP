package httpapi

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"strconv"
)

// notificationHandler 暴露站内通知与审计日志读取。
type notificationHandler struct {
	svc *service.Service
	// streamGuard 是 SSE 连接配额（波 P36，与赛事流同款）。零值可用。
	streamGuard streamGuard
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

// streamStats 是后台 SSE 在线面板（波 P38）：Hub 维度统计。
// GET /api/admin/stream-stats——15s 轮询，内存扫描零成本。
//
// 波 P47：接收者改指针——notices 本来就是 *notificationHandler，
// 值接收者在方法值求值时解引用拷贝，vet copylock 抓着 streamGuard
// 里的 sync.Mutex 叫。指针接收后零拷贝。
func (h *notificationHandler) streamStats(c *gin.Context) {
	stats := events.HubStats{}
	if h.svc.Hub != nil {
		stats = h.svc.Hub.Stats()
	}
	respondOK(c, http.StatusOK, gin.H{"hub": stats})
}

// cacheStats 是后台缓存面板（波 P39）：命中/未命中/熔断维度。
// GET /api/admin/cache-stats——15s 轮询，atomic 读零成本。
// 波 P47：同 streamStats 改指针接收者（copylock）。
func (h *notificationHandler) cacheStats(c *gin.Context) {
	stats := h.svc.Cache.Stats()
	respondOK(c, http.StatusOK, gin.H{"cache": stats})
}

// slowQueries 是后台慢查询面板（波 P47）：pg_stat_statements
// 按总耗时倒序 top-N。扩展没预加载时 enabled=false 优雅降级，
// 不 500——面板自己提示「没装」。
// GET /api/admin/slow-queries?limit=20
func (h *notificationHandler) slowQueries(c *gin.Context) {
	limit := 20
	if v := c.Query("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			limit = n
		}
	}
	rows, enabled, err := h.svc.TopSlowQueries(limit)
	if err != nil {
		respondError(c, err)
		return
	}
	if rows == nil {
		rows = []service.SlowQueryRow{}
	}
	respondOK(c, http.StatusOK, gin.H{"enabled": enabled, "items": rows, "limit": limit})
}

// stream 是当前用户的 SSE 通道：GET /api/me/stream（波 P36 通知推送）。
//
// 设计：复用赛事 SSE 的同一套 Hub / streamGuard / 心跳——频道键按用户
// 分（events.UserChannelKey），Service.Notify 落库后 publishUser 推
// "notification" 事件。前端的 60s 轮询保留为兜底：SSE 断开时
// EventSource 自动重连，重连间隙轮询补洞。
//
// 配额：streamGuard 以 "user" 为槽位键——单用户全部标签页共享 5 条
// 上限（浏览器同域连接数本来就少）；单 IP 对 "user" 槽同样 5 条，
// NAT 后多用户共享时挤占的是同一池，够用且防扫描。
func (h *notificationHandler) stream(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}

	token, ok := h.streamGuard.acquire("user", c.ClientIP())
	if !ok {
		respondError(c, service.E(http.StatusTooManyRequests, "sse_quota",
			"实时通知连接数已达上限（单 IP 最多 %d 条），请稍后再试", streamMaxPerIP))
		return
	}
	defer h.streamGuard.release(token)

	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		respondError(c, service.E(http.StatusInternalServerError, "sse_unsupported", "当前环境不支持 SSE"))
		return
	}

	header := c.Writer.Header()
	header.Set("Content-Type", "text/event-stream; charset=utf-8")
	header.Set("Cache-Control", "no-cache")
	header.Set("Connection", "keep-alive")
	header.Set("X-Accel-Buffering", "no")
	c.Writer.WriteHeader(http.StatusOK)
	_, _ = c.Writer.WriteString("retry: 3000\n\n")

	ch, cancel := h.svc.Hub.Subscribe(events.UserChannelKey(user.ID))
	defer cancel()

	// 开流先补一帧当前未读数：断线重连/刚登录的浏览器不用等下一条通知
	// 才知道红点数。
	if list, err := h.svc.Notifications(user.ID, 1); err == nil && list != nil {
		if payload, err := json.Marshal(gin.H{"unread": list.Unread}); err == nil {
			_, _ = c.Writer.WriteString("event: notification_count\n")
			_, _ = c.Writer.WriteString("data: " + string(payload) + "\n\n")
			flusher.Flush()
		}
	}

	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-c.Request.Context().Done():
			return
		case event, ok := <-ch:
			if !ok {
				return
			}
			payload, err := json.Marshal(event.Data)
			if err != nil {
				continue
			}
			if _, err := c.Writer.WriteString("event: " + event.Type + "\n"); err != nil {
				return
			}
			if _, err := c.Writer.WriteString("data: " + string(payload) + "\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-heartbeat.C:
			if _, err := c.Writer.WriteString(": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

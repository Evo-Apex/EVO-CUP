package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// chatHandler 是聊天频道（世界 / 战队 / 赛事）的 HTTP 入口。
//
// 房间解析、发言闸门（权限 / 禁言 / 频率 / 重复 / 词表）全在 service 层，
// handler 只做三件事：绑定参数、拼响应形状、把 Hub 的事件写成 SSE。
// 这样「谁能在这个房间说话」只有一份实现，后台脚本直接调 service 也不会绕过。
type chatHandler struct {
	svc *service.Service
}

// chatSendInput 是 POST /api/chat/messages 的请求体；roomId 对世界频道可省略。
type chatSendInput struct {
	Room   string `json:"room"`
	RoomID string `json:"roomId"`
	Body   string `json:"body"`
}

// chatMuteInput 是 POST /api/admin/chat/mutes 的请求体。
type chatMuteInput struct {
	UserID  string `json:"userId"`
	Minutes int    `json:"minutes"`
	Reason  string `json:"reason"`
}

// list 读历史：GET /api/chat/messages?room=&roomId=&before=&limit=
//
// nextBefore 是「下一页的游标」，直接取本页最后一条的 createdAt（RFC3339Nano）。
// 没有更多时返回空串：前端据此停止追加，不用再猜「是不是刚好 50 条」。
func (h *chatHandler) list(c *gin.Context) {
	before, err := service.ParseChatCursor(c.Query("before"))
	if err != nil {
		respondError(c, err)
		return
	}
	items, err := h.svc.ListChatMessages(currentUser(c), c.Query("room"), c.Query("roomId"), before, queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	nextBefore := ""
	if len(items) > 0 {
		nextBefore = items[len(items)-1].CreatedAt.UTC().Format(time.RFC3339Nano)
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "nextBefore": nextBefore})
}

// send 发消息：POST /api/chat/messages → 201 {message}。
//
// 用 201 而不是 200：前端按「消息已创建」处理，才能把乐观插入的临时消息替换成
// 带真实 ID 的那一条（撤回时要用这个 ID）。
func (h *chatHandler) send(c *gin.Context) {
	var in chatSendInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.SendChatMessage(currentUser(c), in.Room, in.RoomID, in.Body)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, gin.H{"message": view})
}

// state 返回「我能不能发言」：GET /api/chat/state?room=&roomId=
func (h *chatHandler) state(c *gin.Context) {
	muted, mutedUntil, canSend, err := h.svc.ChatState(currentUser(c), c.Query("room"), c.Query("roomId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{
		"muted":      muted,
		"mutedUntil": mutedUntil,
		"canSend":    canSend,
	})
}

// stream 是房间的 SSE 实时流：GET /api/chat/stream?room=&roomId=
//
// 结构与赛事实时流一致（先写头、再订阅、心跳兜住中间层），差异有两处：
//   - 握手后先发一条 event: ready，客户端才能区分「连上了但没人说话」与「压根没连上」；
//   - 心跳取 25 秒而不是 20 秒：聊天房间的连接数比单场赛事多得多，
//     心跳周期稍长能少一半的空包，25 秒仍远小于常见反代的 60 秒空闲超时。
func (h *chatHandler) stream(c *gin.Context) {
	// 先解析房间：房间不存在 / 无权读时应该拿一个正常的 JSON 错误，
	// 而不是先开一条 200 的事件流再把错误塞进 data 里（前端处理起来更麻烦）。
	room, roomID, err := h.svc.ResolveRoom(currentUser(c), c.Query("room"), c.Query("roomId"))
	if err != nil {
		respondError(c, err)
		return
	}
	if h.svc.Hub == nil {
		respondError(c, service.E(http.StatusServiceUnavailable, "sse_unsupported", "实时推送未启用"))
		return
	}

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

	// writeEvent 写一条 SSE 事件；返回 false 表示对端已断开，调用方应立刻退出。
	writeEvent := func(name string, payload any) bool {
		raw, err := json.Marshal(payload)
		if err != nil {
			return true
		}
		if _, err := c.Writer.WriteString("event: " + name + "\n"); err != nil {
			return false
		}
		if _, err := c.Writer.WriteString("data: " + string(raw) + "\n\n"); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if !writeEvent("ready", gin.H{
		"room":   string(room),
		"roomId": roomID,
		"at":     time.Now().UTC(),
	}) {
		return
	}

	ch, cancel := h.svc.Hub.Subscribe(service.ChatChannelKey(room, roomID))
	defer cancel()

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-c.Request.Context().Done():
			// 客户端关闭页面 / 网络断掉：直接退出，让 defer 释放订阅槽位。
			return
		case event, ok := <-ch:
			if !ok {
				return
			}
			if !writeEvent(chatSSEEventName(event), event.Data) {
				return
			}
		case <-heartbeat.C:
			if _, err := c.Writer.WriteString(": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

// chatSSEEventName 把 Hub 的事件名映射成 SSE 的事件名。
//
// Hub 里只有 chat.message / chat.deleted 两种，直接透传即可；
// 单独抽一个函数是为了将来加「有人被禁言」这类事件时只改这里，不动连接循环。
func chatSSEEventName(event events.Event) string {
	if event.Type == "" {
		return "chat.message"
	}
	return event.Type
}

// remove 撤回自己的消息：DELETE /api/chat/messages/:id
//
// 走 204 而不是回整条消息：客户端拿到 chat.deleted 事件后会自行从列表里摘掉，
// 这里再回一份 body 只是重复传输；而「撤回」在 UI 上是一次立即消失的乐观操作。
func (h *chatHandler) remove(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.DeleteChatMessage(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// ---------------------------------------------------------------------------
// 举报
// ---------------------------------------------------------------------------

// chatReportInput 是 POST /api/chat/messages/:id/report 的请求体。
// reason 只收白名单（abuse / politics / sexual / spam / other），校验在 service 层。
type chatReportInput struct {
	Reason string `json:"reason"`
	Note   string `json:"note"`
}

// report 举报一条消息：POST /api/chat/messages/:id/report {reason, note} → 201 {report}
//
// 用 201 而不是 200：举报是一条新记录，前端拿到带真实 ID 的行可以立刻把按钮切成
// 「已举报」并展示理由，闭环不需要再查一次列表。
//
// 审计只写「理由 + 被举报消息作者」，不抄正文：
// 被举报内容本身往往就是违规文本，留档的目的是复盘处理路径，不是再存一份脏话。
func (h *chatHandler) report(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in chatReportInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	view, err := h.svc.ReportChatMessage(actor, id, in.Reason, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	author := view.MessageAuthorName
	if author == "" {
		author = view.MessageAuthorID
	}
	h.svc.RecordAudit(actor, "chat.report", "chat_message", view.MessageID,
		"举报聊天消息，理由："+view.ReasonLabel+"；消息作者："+author)
	respondOK(c, http.StatusCreated, gin.H{"report": view})
}

// adminMessages 后台消息列表：GET /api/admin/chat/messages?roomType=&q=&limit=&offset=
//
// 含已删除记录（deleted 标记），便于复盘「谁撤回了什么」。
// 频道参数同时认 roomType 与 room：后台页面按 roomType 传，
// 但和 /api/chat/* 保持同一套参数名能让「复制一个链接换个前缀」直接可用。
func (h *chatHandler) adminMessages(c *gin.Context) {
	room := strings.TrimSpace(c.Query("roomType"))
	if room == "" {
		room = c.Query("room")
	}
	items, total, err := h.svc.AdminChatMessages(
		room,
		c.Query("q"),
		queryInt(c, "limit", 0),
		queryInt(c, "offset", 0),
	)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// adminDeleteMessage 后台删除任意消息：DELETE /api/admin/chat/messages/:id
func (h *chatHandler) adminDeleteMessage(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	actor := currentUser(c)
	if err := h.svc.AdminDeleteChatMessage(actor, id); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "chat.message.delete", "chat_message", id, "后台删除聊天消息 id="+id)
	noContent(c)
}

// adminMute 禁言/续期：POST /api/admin/chat/mutes {userId, minutes, reason}
func (h *chatHandler) adminMute(c *gin.Context) {
	var in chatMuteInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	mute, err := h.svc.AdminMuteUser(actor, in.UserID, in.Minutes, in.Reason)
	if err != nil {
		respondError(c, err)
		return
	}
	// 审计里写用户名而不是 ID：运营翻流水时「禁言了谁」要一眼看懂，
	// ID 只作为 targetID 留一份，方便反查。
	name := mute.UserID
	if mute.User != nil && mute.User.Username != "" {
		name = mute.User.Username
	}
	h.svc.RecordAudit(actor, "chat.mute", "user", mute.UserID,
		"禁言 "+name+" 至 "+mute.ExpiresAt.Format(time.RFC3339)+"；原因："+mute.Reason)
	respondOK(c, http.StatusOK, gin.H{"mute": mute})
}

// adminUnmute 解除禁言：DELETE /api/admin/chat/mutes/:userId
func (h *chatHandler) adminUnmute(c *gin.Context) {
	userID := c.Param("userId")
	if userID == "" {
		respondError(c, service.BadRequest("缺少路径参数 userId"))
		return
	}
	actor := currentUser(c)
	if err := h.svc.AdminUnmuteUser(actor, userID); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "chat.unmute", "user", userID, "解除禁言 userId="+userID)
	noContent(c)
}

// adminModerationEvents 屏蔽词命中留档：GET /api/admin/chat/moderation-events?limit=
func (h *chatHandler) adminModerationEvents(c *gin.Context) {
	items, err := h.svc.AdminChatModerationEvents(queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": len(items)})
}

// adminMutes 禁言名单：GET /api/admin/chat/mutes
func (h *chatHandler) adminMutes(c *gin.Context) {
	items, err := h.svc.AdminChatMutes()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": len(items)})
}

// ---------------------------------------------------------------------------
// 在线人数 / 未读数 / 后台词库
// ---------------------------------------------------------------------------

// chatAddBlockInput 是 POST /api/admin/chat/blocklist 的请求体。
type chatAddBlockInput struct {
	Word     string `json:"word"`
	Category string `json:"category"`
}

// presence 在线人数：GET /api/chat/presence?room=&roomId= → {online}
//
// 仍然先走 ResolveRoom：在线人数对匿名用户没有意义，而且房间不存在时
// 回一个 0 会让人以为「这个房间真的没人」。复用只读校验，匿名自然拿到 401。
func (h *chatHandler) presence(c *gin.Context) {
	room, roomID, err := h.svc.ResolveRoom(currentUser(c), c.Query("room"), c.Query("roomId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"online": h.svc.ChatPresence(string(room), roomID)})
}

// unread 未读数：GET /api/chat/unread?room=&roomId=&since= → {count}
//
// since 由前端回传「上次已读时间」（RFC3339）；不传就按 24 小时算。
// 解析失败要 400 而不是静默回落：红点数字不对是运营最常报的一类问题，
// 静默吞掉格式错误会让它永远查不出来。
func (h *chatHandler) unread(c *gin.Context) {
	since, err := service.ParseChatSince(c.Query("since"), time.Now())
	if err != nil {
		respondError(c, err)
		return
	}
	count, err := h.svc.ChatUnread(currentUser(c), c.Query("room"), c.Query("roomId"), since)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"count": count})
}

// adminBlocklist 后台词库全量：GET /api/admin/chat/blocklist
//
// 只读接口不再重复判 staff：路由组已挂 adminOnly，与后台其它列表接口一致。
func (h *chatHandler) adminBlocklist(c *gin.Context) {
	items, err := h.svc.AdminChatBlocklist()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": len(items)})
}

// adminAddBlock 新增屏蔽词：POST /api/admin/chat/blocklist {word, category} → 201 {item}
//
// 用 201 而不是 200：前端拿到带真实 ID 的行可以直接插进列表，
// 不必为了拿 ID 再整表刷新一次。
func (h *chatHandler) adminAddBlock(c *gin.Context) {
	var in chatAddBlockInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	item, err := h.svc.AdminAddChatBlock(actor, in.Word, in.Category)
	if err != nil {
		respondError(c, err)
		return
	}
	// 审计写词与分类本身：运营复盘「谁在什么时候把哪个词加进了词库」时，
	// 只记一个 targetID 还得回表才看得懂。
	h.svc.RecordAudit(actor, "chat.blocklist.add", "chat_blocklist", item.ID,
		"新增屏蔽词「"+item.Word+"」，分类："+item.Category)
	respondOK(c, http.StatusCreated, gin.H{"item": item})
}

// adminRemoveBlock 删除屏蔽词：DELETE /api/admin/chat/blocklist/:id
//
// 先读一次拿到词面再删：审计里写「删掉了「代练」」比写一个 uuid 有用得多；
// 顺便也让「删一个不存在的词」变成 404 而不是静默成功。
func (h *chatHandler) adminRemoveBlock(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	actor := currentUser(c)
	word := ""
	if items, err := h.svc.AdminChatBlocklist(); err == nil {
		for _, item := range items {
			if item.ID == id {
				word = item.Word
				break
			}
		}
	}
	if err := h.svc.AdminRemoveChatBlock(actor, id); err != nil {
		respondError(c, err)
		return
	}
	detail := "删除屏蔽词 id=" + id
	if word != "" {
		detail = "删除屏蔽词「" + word + "」"
	}
	h.svc.RecordAudit(actor, "chat.blocklist.remove", "chat_blocklist", id, detail)
	noContent(c)
}

// adminWordSuggestions 补词建议：GET /api/admin/chat/word-suggestions?limit= → {items, total}
//
// items 已经按命中次数倒序排好（同次数按词排序，保证刷新时顺序稳定），
// 前端直接渲染成「点一下就加进词库」的列表即可。
func (h *chatHandler) adminWordSuggestions(c *gin.Context) {
	items, err := h.svc.AdminChatWordSuggestions(queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": len(items)})
}

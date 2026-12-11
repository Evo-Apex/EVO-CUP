package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type tournamentHandler struct {
	svc *service.Service
	// streamGuard 是 SSE 连接配额（进程内）。零值可用：router 里
	// &tournamentHandler{svc: svc} 不带它，方法内部惰性建 map。
	streamGuard streamGuard
}

func (h *tournamentHandler) list(c *gin.Context) {
	// limit/offset 可选：不传时等价于旧行为（第一页 50 条），旧前端无需改动。
	// kind / mode 同理：不传等价于不筛，非法值由 service 返回 400。
	items, err := h.svc.ListTournamentsPage(
		c.Query("status"), c.Query("division"), c.Query("kind"), c.Query("mode"),
		queryInt(c, "limit", 0), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, gin.H{"items": items})
}

func (h *tournamentHandler) detail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	tournament, regs, err := h.svc.TournamentDetail(id, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"tournament": tournament, "registrations": regs})
}

// register 接收完整报名资料：{teamId, contactQq, lastRankScreenshotUrl, seasonBadges[], roster[]}。
func (h *tournamentHandler) register(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.RegistrationInput
	if !bindJSON(c, &in) {
		return
	}
	reg, err := h.svc.RegisterForTournamentWithDetails(currentUser(c), id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, reg)
}

func (h *tournamentHandler) withdraw(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.WithdrawFromTournament(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

func (h *tournamentHandler) checkin(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	reg, err := h.svc.CheckIn(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, reg)
}

func (h *tournamentHandler) roomCode(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	code, err := h.svc.RoomCode(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"roomCode": code})
}

func (h *tournamentHandler) registrations(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.Registrations(id)
	if err != nil {
		respondError(c, err)
		return
	}
	// 公开报名名单：QQ / 段位截图 / 徽章 / 阵容一律是空值，可安全地做 ETag 复用。
	respondPublicJSON(c, http.StatusOK, gin.H{"items": items})
}

func (h *tournamentHandler) standings(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	standings, err := h.svc.TournamentStandings(id)
	if err != nil {
		respondError(c, err)
		return
	}
	if standings == nil {
		respondPublicJSON(c, http.StatusOK, nil)
		return
	}
	respondPublicJSON(c, http.StatusOK, standings)
}

func (h *tournamentHandler) matches(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.ListMatches(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *tournamentHandler) create(c *gin.Context) {
	var in service.CreateTournamentInput
	if !bindJSON(c, &in) {
		return
	}
	tournament, err := h.svc.CreateTournament(currentUser(c).ID, in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "tournament.create", "tournament", tournament.ID,
		"创建赛事："+tournament.Title+"（"+tournament.Division+" / "+tournament.Status+"）")
	respondOK(c, http.StatusCreated, tournament)
}

func (h *tournamentHandler) update(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.TournamentPatch
	if !bindJSON(c, &in) {
		return
	}
	// Kind 决定「官方 / 社区」的展示与筛选口径，只在后台开放。
	// service.UpdateTournament 只拿得到 actorID、拿不到角色，所以这一层必须按角色挡；
	// 路由当前挂在 adminOnly（staff）下，这里是防路由被误挂或权限口径变化的兜底。
	if in.Kind != nil && !service.IsStaff(currentUser(c)) {
		respondError(c, service.Forbidden("只有管理员可以修改赛事来源（官方 / 社区）"))
		return
	}
	tournament, err := h.svc.UpdateTournament(currentUser(c).ID, id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	changes := describeTournamentPatch(in)
	if changes == "" {
		changes = "无字段变更"
	}
	h.svc.RecordAudit(currentUser(c), "tournament.update", "tournament", tournament.ID,
		"更新赛事："+tournament.Title+"；"+changes)
	if in.RoomCode != nil {
		h.svc.RecordAudit(currentUser(c), "tournament.room_code", "tournament", tournament.ID,
			"房间码改为「"+strings.TrimSpace(*in.RoomCode)+"」")
	}
	respondOK(c, http.StatusOK, tournament)
}

type createMatchInput struct {
	MapName string `json:"mapName"`
}

func (h *tournamentHandler) createMatch(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in createMatchInput
	if !bindJSON(c, &in) {
		return
	}
	match, err := h.svc.CreateMatch(currentUser(c).ID, id, in.MapName)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, match)
}

type submitResultsInput struct {
	Results []service.ResultInput `json:"results"`
}

func (h *tournamentHandler) submitResults(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in submitResultsInput
	if !bindJSON(c, &in) {
		return
	}
	standings, err := h.svc.SubmitResults(currentUser(c).ID, id, in.Results)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, standings)
}

func (h *tournamentHandler) deleteMatch(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.DeleteMatch(currentUser(c).ID, id); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// remove 删除赛事（DELETE /api/admin/tournaments/:id）。
//
// 只允许 draft / registering：进入签到之后成绩已经产生，硬删会让积分榜历史断档，
// 那种情况必须走「取消」。具体判定在 service.DeleteTournament 里，这里只做转发与审计。
func (h *tournamentHandler) remove(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	tournament, _, detailErr := h.svc.TournamentDetail(id, "")
	if err := h.svc.DeleteTournament(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	title := id
	if detailErr == nil && tournament != nil {
		title = tournament.Title
	}
	h.svc.RecordAudit(currentUser(c), "tournament.delete", "tournament", id,
		"删除赛事："+title)
	noContent(c)
}

// stream 是 SSE 实时积分榜通道：裁判录分后前端免刷新跳分。
func (h *tournamentHandler) stream(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, _, err := h.svc.TournamentDetail(id, "")
	if err != nil {
		respondError(c, err)
		return
	}
	canonicalID := view.ID

	// SSE 连接配额：先占位再开流。超限直接 429，不订阅、不写头、不占配额。
	// IP 取 c.ClientIP()：与限流中间件同源，是否采信 X-Forwarded-For 取决于
	// gin 的可信代理配置；即使被伪造，最多绕过「单 IP 5 条」，绕不过「单赛事 200 条」。
	token, ok := h.streamGuard.acquire(canonicalID, c.ClientIP())
	if !ok {
		respondError(c, service.E(http.StatusTooManyRequests, "sse_quota",
			"该赛事实时流连接数已达上限（单赛事最多 %d 条、单 IP 最多 %d 条），请稍后再试",
			streamMaxPerTournament, streamMaxPerIP))
		return
	}
	// defer 覆盖所有退出路径（客户端断开 / 写失败 / 心跳失败）；release 幂等，
	// 重复调用不会把计数减成负数。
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

	ch, cancel := h.svc.Hub.Subscribe(canonicalID)
	defer cancel()

	send := func(event events.Event) bool {
		payload, err := json.Marshal(event.Data)
		if err != nil {
			return true
		}
		if _, err := c.Writer.WriteString("event: " + event.Type + "\n"); err != nil {
			return false
		}
		if _, err := c.Writer.WriteString("data: " + string(payload) + "\n\n"); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if standings, err := h.svc.ComputeStandings(canonicalID); err == nil && standings != nil {
		if !send(events.Event{Type: "standings", TournamentID: canonicalID, At: time.Now().UTC(), Data: mustJSON(standings)}) {
			return
		}
	}
	if view, _, err := h.svc.TournamentDetail(canonicalID, ""); err == nil {
		if !send(events.Event{Type: "tournament", TournamentID: canonicalID, At: time.Now().UTC(), Data: mustJSON(view)}) {
			return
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
			if !send(event) {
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

func mustJSON(v any) json.RawMessage {
	raw, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage("null")
	}
	return raw
}

// describeTournamentPatch 把 PATCH 请求里出现的字段拼成一句可读的审计摘要。
func describeTournamentPatch(in service.TournamentPatch) string {
	parts := make([]string, 0, 8)
	if in.Status != nil {
		parts = append(parts, "状态→"+*in.Status)
	}
	if in.Division != nil {
		parts = append(parts, "组别→"+*in.Division)
	}
	if in.Kind != nil {
		parts = append(parts, "来源→"+*in.Kind)
	}
	if in.Mode != nil {
		parts = append(parts, "模式→"+*in.Mode)
	}
	if in.TeamSize != nil {
		parts = append(parts, fmt.Sprintf("每队人数→%d", *in.TeamSize))
	}
	if in.RoomCode != nil {
		parts = append(parts, "房间码已更新")
	}
	if in.TotalMatches != nil {
		parts = append(parts, fmt.Sprintf("总局数→%d", *in.TotalMatches))
	}
	if in.MatchPointThreshold != nil {
		parts = append(parts, fmt.Sprintf("赛点门槛→%d", *in.MatchPointThreshold))
	}
	return strings.Join(parts, "，")
}

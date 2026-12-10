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
}

func (h *tournamentHandler) list(c *gin.Context) {
	// limit/offset 可选：不传时等价于旧行为（第一页 50 条），旧前端无需改动。
	items, err := h.svc.ListTournamentsPage(c.Query("status"), c.Query("division"),
		queryInt(c, "limit", 0), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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
	respondOK(c, http.StatusOK, gin.H{"items": items})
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
		respondOK(c, http.StatusOK, nil)
		return
	}
	respondOK(c, http.StatusOK, standings)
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确：%v", err))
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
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
	parts := make([]string, 0, 5)
	if in.Status != nil {
		parts = append(parts, "状态→"+*in.Status)
	}
	if in.Division != nil {
		parts = append(parts, "组别→"+*in.Division)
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

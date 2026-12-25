package httpapi

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// mercenaryHandler 是雇佣兵租借的 HTTP 入口。
//
// 分工与 transferHandler 一致：这一层只做「取参数 → 调服务 → 回包」，
// 「谁有资格看」全部在 service/mercenary.go（队长判定、SWEEP 补扫、通知文案）。
type mercenaryHandler struct {
	svc *service.Service
}

// teamLoans 处理 GET /api/teams/:id/mercenary-loans。
//
// 需要登录（路由挂 authRequired）：租借记录里有「谁在你队里临时补位」，
// 属于战术安排，公开列出等于把「哪支队缺人」摆到所有潜在对手面前。
func (h *mercenaryHandler) teamLoans(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.TeamMercenaryLoans(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// mine 处理 GET /api/me/mercenary-loans：我作为雇佣兵被租借过的记录。
func (h *mercenaryHandler) mine(c *gin.Context) {
	items, err := h.svc.MyMercenaryLoans(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// teamContracts 处理 GET /api/teams/:id/mercenaries：本队的雇佣兵（待回复的邀请只有队长和后台工作人员看得到）。
func (h *mercenaryHandler) teamContracts(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.TeamMercenaryContracts(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// candidates 处理 GET /api/teams/:id/mercenary-candidates?q=&limit=&offset=：队长邀请雇佣兵时能挑的人。
// 波 P102：分页 + total（原写死 50 条截断）。
func (h *mercenaryHandler) candidates(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "50"))
	offset, _ := strconv.Atoi(c.DefaultQuery("offset", "0"))
	items, total, err := h.svc.MercenaryCandidates(currentUser(c), id, c.Query("q"), limit, offset)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total, "limit": limit, "offset": offset})
}

// market 处理 GET /api/mercenary-market?q=&limit=&offset=：佣兵市场，公开只读。
// 可接雇佣兵且没有战队的选手列在这里；邀请按钮由前端按队长身份打 invite 接口。
// 波 P102：limit/offset 分页 + total——原来写死 50 条，生产市场超 50 人后
// 低分段用户永远不显示（用户反馈「开了雇佣兵搜不到」）。
func (h *mercenaryHandler) market(c *gin.Context) {
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "50"))
	offset, _ := strconv.Atoi(c.DefaultQuery("offset", "0"))
	items, total, err := h.svc.MercenaryMarket(c.Query("q"), limit, offset)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total, "limit": limit, "offset": offset})
}

// invite 处理 POST /api/teams/:id/mercenaries：队长邀请一名选手当本队雇佣兵。
func (h *mercenaryHandler) invite(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.MercenaryInviteInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.InviteMercenary(currentUser(c), id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, view)
}

// myContracts 处理 GET /api/me/mercenary-contracts：我收到的邀请和我当雇佣兵的战队。
func (h *mercenaryHandler) myContracts(c *gin.Context) {
	items, err := h.svc.MyMercenaryContracts(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "limit": service.MaxMercenaryTeams})
}

// accept / decline / end 处理 POST /api/mercenary-contracts/:id/{accept,decline,end}。
func (h *mercenaryHandler) accept(c *gin.Context) {
	h.contractAction(c, h.svc.AcceptMercenaryContract)
}

func (h *mercenaryHandler) decline(c *gin.Context) {
	h.contractAction(c, h.svc.DeclineMercenaryContract)
}

func (h *mercenaryHandler) end(c *gin.Context) {
	h.contractAction(c, h.svc.EndMercenaryContract)
}

func (h *mercenaryHandler) contractAction(c *gin.Context, do func(*model.User, string) error) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := do(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}

// adminList 处理 GET /api/admin/mercenary-loans：后台全量租借流水（可带 limit）。
//
// 路由在 admin 组下（authRequired + adminOnly），这里不重复判权。
func (h *mercenaryHandler) adminList(c *gin.Context) {
	items, err := h.svc.AdminMercenaryLoans(queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// mercenaries 处理 GET /api/tournaments/:id/mercenaries：本场的雇佣兵租借（公开只读）。
//
// 用 respondPublicJSON 而不是 respondOK：列表只含队名 / 昵称 / EA ID，
// 与登录态无关、对所有访客一致，才能安全地做 ETag + 304；
// 这也是赛事详情页里唯一会被反复刷新的那块数据。
func (h *tournamentHandler) mercenaries(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	items, err := h.svc.TournamentMercenaries(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, gin.H{"items": items})
}

// ---- 回灌(2026-12-17):divisions 组别汇总(公开只读) ----
// divisions 处理 GET /api/tournaments/divisions：组别汇总（公开只读）。
//
// 为什么这个 handler 挂在本文件而不是 tournament_handlers.go：
// 本轮改动里那份文件归 lead 接线，为避免两个 agent 同时改同一文件，
// 方法定义在本文件、仍然落在 tournamentHandler 上；
// router.go 里按 tournaments.divisions 挂即可（不需要新的 handler 实例）。
//
// 用 respondPublicJSON 而不是 respondOK：汇总结果与登录态无关、
// 对所有访客都一致，才能安全地做 ETag + 304。
func (h *tournamentHandler) divisions(c *gin.Context) {
	items, err := h.svc.TournamentDivisions()
	if err != nil {
		respondError(c, err)
		return
	}
	respondPublicJSON(c, http.StatusOK, gin.H{"items": items})
}

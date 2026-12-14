package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// penaltyHandler 汇总「判罚总账」后台接口。
//
// 为什么把两件事放在一个 handler 里：它们是同一条治理链路的上下游 ——
// 举报处理会触发禁言，禁言又会在判罚总账里落一行；两组接口合并后，
// 路由那一段读起来就是「判罚时间线 / 举报队列」，而不是散在两个类型里。
//
// 鉴权是两层：路由组已挂 authRequired + adminOnly（由 lead 统一装配），
// 每个 handler 里 service 层再用 AuthorizeTournamentAdmin 兜一层 ——
// 服务层单独被调用（内部脚本、后续定时任务）时也不会漏判。
type penaltyHandler struct {
	svc *service.Service
}

// list 判罚时间线：GET /api/admin/penalties?type=&tournamentId=&limit=50&offset=0 → {items,total}
//
// 分页参数给默认值 50：前端首屏不带参数也必须拿到一页，
// 具体上限归一（200）在服务层做，handler 只负责把「没有」翻译成默认值。
func (h *penaltyHandler) list(c *gin.Context) {
	items, total, err := h.svc.AdminPenalties(service.PenaltyFilter{
		Type:         c.Query("type"),
		TournamentID: c.Query("tournamentId"),
		Limit:        queryInt(c, "limit", 50),
		Offset:       queryInt(c, "offset", 0),
	})
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// revoke 撤销判罚：POST /api/admin/penalties/:id/revoke → 200 {penalty}
//
// 已撤销回 409（服务层判）：这是一次没有意义的状态迁移，
// 静默成功会让运营以为「刚才那一下生效了」，而实际上什么都没改。
func (h *penaltyHandler) revoke(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	actor := currentUser(c)
	penalty, err := h.svc.AdminRevokePenalty(actor, id)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "penalty.revoke", "penalty", penalty.ID, describePenaltyRevoke(penalty))
	respondOK(c, http.StatusOK, gin.H{"penalty": penalty})
}

// describePenaltyRevoke 给审计详情拼一句人话。
//
// 审计表只存 targetID 时，运营翻流水还得回判罚表反查「这条是谁的、什么类型」；
// 把「类型 + 被处罚对象」直接写进 detail，一眼就能看懂。
func describePenaltyRevoke(penalty *service.PenaltyView) string {
	if penalty == nil {
		return ""
	}
	target := ""
	switch {
	case penalty.TeamName != "":
		target = "战队「" + penalty.TeamName + "」"
	case penalty.Username != "":
		target = "用户「" + penalty.Username + "」"
	}
	if penalty.TournamentTitle != "" {
		if target == "" {
			target = "赛事「" + penalty.TournamentTitle + "」"
		} else {
			target = target + " @ " + penalty.TournamentTitle
		}
	}
	if target == "" {
		target = "id=" + penalty.ID
	}
	return "撤销判罚：" + penalty.TypeLabel + "；对象：" + target
}

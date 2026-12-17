package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// organizerHandler 是「我的赛事」工作台接口：组织者（主播 / 爱好者）管理自己申请下来的赛事。
//
// 路由层只做「登录 + organizer / staff」的粗筛；具体某一场能不能改，由
// service.AuthorizeTournamentManage 按 t.CreatedBy 判定，越权一律 403。
// 这样路由即使被误挂到更大的权限组，服务层也不会放行别人的赛事。
type organizerHandler struct {
	svc *service.Service
}

// list 返回当前用户自己创建的赛事（含 draft，组织者需要看到还没过审完的场次）。
func (h *organizerHandler) list(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	items, err := h.svc.OrganizerTournaments(user.ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// update 更新自己办的赛事；status / 参赛门槛 / 计分参数由服务层拒绝（403）。
func (h *organizerHandler) update(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.TournamentPatch
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.UpdateOrganizerTournament(currentUser(c), id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	// 审计带上字段摘要：组织者自助改动不经过后台，事后追查只能靠这条记录。
	detail := "主办人更新赛事：" + view.Title
	if changes := describeTournamentPatch(in); changes != "" {
		detail += "；" + changes
	}
	h.svc.RecordAudit(currentUser(c), "organizer.tournament.update", "tournament", view.ID, detail)
	respondOK(c, http.StatusOK, view)
}

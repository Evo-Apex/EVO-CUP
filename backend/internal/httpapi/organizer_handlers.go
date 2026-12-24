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

// ---------------------------------------------------------------------------
// 波 P7：队长申办通道（create / 队伍管理 / 报名审核）
// ---------------------------------------------------------------------------

// create 是队长的申办入口：staff / organizer 全模式，队长只开娱乐与竞技场
// （服务层 CreateOrganizerTournament 内判），建完直接开报名。
func (h *organizerHandler) create(c *gin.Context) {
	var in service.CreateTournamentInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.CreateOrganizerTournament(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "organizer.tournament.create", "tournament", view.ID,
		"主办人申办赛事："+view.Title+"（"+view.Status+"）")
	respondOK(c, http.StatusCreated, view)
}

// registrations 读自己赛事的报名列表：?tournamentId= 指定场次，归属闸在服务层。
func (h *organizerHandler) registrations(c *gin.Context) {
	items, err := h.svc.OrganizerRegistrations(currentUser(c), c.Query("tournamentId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// reach（波 P63）：组织者端触达历史——收藏三档通知的统计 + 最近明细。
// 归属闸在 service 层（AuthorizeTournamentManage），与 update/registrations 同口径。
func (h *organizerHandler) reach(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	res, err := h.svc.TournamentReach(currentUser(c), id, 50)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

type organizerRegisterInput struct {
	TeamID string `json:"teamId"`
	Slot   string `json:"slot"`
}

// registerTeam 邀请队伍进自己赛事：归属闸 + 后台同一条核 + 被邀队长铃铛。
func (h *organizerHandler) registerTeam(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in organizerRegisterInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.OrganizerRegisterTeam(currentUser(c), id, in.TeamID, in.Slot)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, view)
}

type organizerRegActionInput struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Note   string `json:"note"`
}

// registrationAction 单条报名动作的队长通道。
func (h *organizerHandler) registrationAction(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in organizerRegActionInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.OrganizerRegistrationAction(currentUser(c), id, in.Action, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

type organizerRegBulkInput struct {
	IDs    []string `json:"ids"`
	Action string   `json:"action"`
	Note   string   `json:"note"`
}

// registrationBulkAction 批量报名动作的队长通道。
func (h *organizerHandler) registrationBulkAction(c *gin.Context) {
	var in organizerRegBulkInput
	if !bindJSON(c, &in) {
		return
	}
	applied, failed, err := h.svc.OrganizerRegistrationBulkAction(currentUser(c), in.IDs, in.Action, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": applied, "failed": failed})
}

type organizerBulkDeleteInput struct {
	IDs []string `json:"ids"`
}

// bulkDelete 移出 / 删除报名的队长通道：逐条归属校验后走后台批量核。
func (h *organizerHandler) bulkDelete(c *gin.Context) {
	var in organizerBulkDeleteInput
	if !bindJSON(c, &in) {
		return
	}
	results, err := h.svc.OrganizerBulkDeleteRegistrations(currentUser(c), in.IDs)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"results": results})
}

package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type teamHandler struct {
	svc *service.Service
}

func (h *teamHandler) create(c *gin.Context) {
	var in service.CreateTeamInput
	if !bindJSON(c, &in) {
		return
	}
	team, err := h.svc.CreateTeam(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, team)
}

func (h *teamHandler) list(c *gin.Context) {
	// 波 P100：吃 limit 查询参数（?limit=N，service 侧 clamp 缺省 12、上限 5000）。
	// 此前写死 ListTeams(0)——调用方传 ?limit=2 也回 12 条，P99 journey 踩过
	// （teams 全量进 roster selectedIds → 「正选最多 4 队」400）。不传参行为不变。
	//
	// 波 P103：加 offset 与 total——战队列表页从「一长串」改成前端分页
	// （Pagination 组件每页 50），调用方按 offset=(page-1)*limit 换算。
	limit, _ := strconv.Atoi(c.Query("limit"))
	offset, _ := strconv.Atoi(c.Query("offset"))
	if offset < 0 {
		offset = 0
	}
	teams, total, err := h.svc.ListTeams(limit, offset)
	if err != nil {
		respondError(c, err)
		return
	}
	// 公开名册不含邀请码（buildTeamView false），可以与登录态无关地做 ETag。
	respondPublicJSON(c, http.StatusOK, gin.H{"items": teams, "total": total})
}

func (h *teamHandler) mine(c *gin.Context) {
	teams, err := h.svc.MyTeams(currentUser(c).ID)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": teams})
}

func (h *teamHandler) detail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	team, err := h.svc.TeamDetail(id, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

// record 处理 GET /api/teams/:id/record：战队打过的比赛，谁都能看。
func (h *teamHandler) record(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	record, err := h.svc.TeamRecord(id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, record)
}

func (h *teamHandler) lookup(c *gin.Context) {
	// 路由是 /api/invite-codes/:code，邀请码在路径参数里；
	// 同时兼容旧的 ?code= 写法（早期前端与文档里出现过）。
	code := strings.TrimSpace(c.Param("code"))
	if code == "" {
		code = strings.TrimSpace(c.Query("code"))
	}
	team, err := h.svc.FindTeamByInviteCode(code)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

type joinTeamInput struct {
	Code string `json:"code"`
}

func (h *teamHandler) join(c *gin.Context) {
	var in joinTeamInput
	if !bindJSON(c, &in) {
		return
	}
	team, err := h.svc.JoinTeamByCode(currentUser(c).ID, in.Code)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

type memberRoleInput struct {
	Role string `json:"role"`
}

func (h *teamHandler) updateMemberRole(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	userID, ok := pathID(c, "userId")
	if !ok {
		return
	}
	var in memberRoleInput
	if !bindJSON(c, &in) {
		return
	}
	team, err := h.svc.UpdateMemberRole(currentUser(c).ID, teamID, userID, in.Role)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, team)
}

// update 处理 PATCH /api/teams/:id：队长改队名 / 标签 / 简介 / 队徽。
//
// 权限、字段校验、唯一性全在 service.UpdateTeam 里（那里才拿得到事务），
// 这一层只负责绑定 JSON、把改动写进审计、回最新视图。
func (h *teamHandler) update(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.UpdateTeamInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	team, err := h.svc.UpdateTeam(actor, teamID, in)
	if err != nil {
		respondError(c, err)
		return
	}
	// 审计旁路：只记「改了哪几项」。队名/简介是用户自由文本，
	// 原样抄进审计表既占体积，又会让审计页变成另一个内容展示口。
	h.svc.RecordAudit(actor, "team.update", "team", team.ID, describeTeamEdit(in))
	respondOK(c, http.StatusOK, team)
}

// describeTeamEdit 生成战队资料改动的字段摘要，供审计 Detail 使用。
func describeTeamEdit(in service.UpdateTeamInput) string {
	fields := make([]string, 0, 4)
	if in.Name != nil {
		fields = append(fields, "队名")
	}
	if in.Tag != nil {
		fields = append(fields, "标签")
	}
	if in.LogoURL != nil {
		fields = append(fields, "队徽")
	}
	if in.Description != nil {
		fields = append(fields, "简介")
	}
	if len(fields) == 0 {
		return "无字段变更"
	}
	return "修改战队资料：" + strings.Join(fields, "、")
}

func (h *teamHandler) removeMember(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	userID, ok := pathID(c, "userId")
	if !ok {
		return
	}
	if err := h.svc.RemoveTeamMember(currentUser(c).ID, teamID, userID); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// leave 处理 POST /api/teams/:id/leave：队员主动退出战队。
//
// 权限、事务与「队长必须先转让」全在 service.LeaveTeam 里
// （锁内要重读成员才判得准），这一层只绑定路径、写审计、回 204。
func (h *teamHandler) leave(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	actor := currentUser(c)
	if err := h.svc.LeaveTeam(actor, teamID); err != nil {
		respondError(c, err)
		return
	}
	// 审计旁路：退出不落一条流水的话，「这人为什么忽然不在队里了」
	// 就只剩队长的记忆，而成员变动会直接影响报名名单。
	h.svc.RecordAudit(actor, "team.leave", "team", teamID, "主动退出战队")
	noContent(c)
}

// dissolveTeamInput 是 POST /api/teams/:id/dissolve 的入参。
//
// confirmName 不是普通字段，它是「再打一遍队名」这道防误点闸门：
// 少了它，注销就是一次误触即不可撤销的删除。
type dissolveTeamInput struct {
	ConfirmName string `json:"confirmName"`
}

// dissolve 处理 POST /api/teams/:id/dissolve：队长注销整支战队。
//
// 权限、确认队名、未结束报名的拦截、以及事务里逐张清子表都在
// service.DissolveTeam 里；这一层只负责绑定、写审计、回 204。
func (h *teamHandler) dissolve(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in dissolveTeamInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	if err := h.svc.DissolveTeam(actor, teamID, in.ConfirmName); err != nil {
		respondError(c, err)
		return
	}
	// 队伍删掉之后，这条审计是唯一还能回答「它为什么没了」的记录：
	// 把队长确认过的队名一起记下来（此时库里已经查不到 teamID 了）。
	h.svc.RecordAudit(actor, "team.dissolve", "team", teamID,
		"队长注销战队；确认队名："+strings.TrimSpace(in.ConfirmName))
	noContent(c)
}

type inviteMemberInput struct {
	UserID string `json:"userId"`
}

// invite 是「队长从战队页直接邀请某人」的入口（不要求对方挂 LFT）。
func (h *teamHandler) invite(c *gin.Context) {
	teamID, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in inviteMemberInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	view, err := h.svc.InviteToTeam(actor, teamID, in.UserID)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "team.invite", "team", teamID, "邀请玩家入队："+in.UserID)
	respondOK(c, http.StatusCreated, view)
}

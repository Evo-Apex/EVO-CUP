package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// adminHandler 是管理后台的联动接口（全部走 authRequired + adminOnly）。
type adminHandler struct {
	svc *service.Service
}

// stats 返回后台看板计数。
func (h *adminHandler) stats(c *gin.Context) {
	res, err := h.svc.AdminStats()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

// playerStats 返回用户成绩管理列表（波 P20）：队级 MatchResult 聚合到人，
// tournamentId 空 = 全部赛事，q 匹配用户名 / 昵称 / 队名 / 缩写。
func (h *adminHandler) playerStats(c *gin.Context) {
	res, err := h.svc.AdminPlayerStats(
		c.Query("tournamentId"),
		c.Query("q"),
		queryInt(c, "page", 1),
		queryInt(c, "limit", 50),
		c.Query("sort"),
	)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

// matchResults 对局视图（波 P20.1）：范围内队级成绩扁平列表，带局号/队名/赛事名 + 成绩行 ID。
func (h *adminHandler) matchResults(c *gin.Context) {
	rows, err := h.svc.AdminMatchResults(c.Query("tournamentId"), c.Query("q"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, rows)
}

// updateMatchResult 改一条队级成绩：名次 + 击杀，积分按赛事规则重算，刷新积分榜。
func (h *adminHandler) updateMatchResult(c *gin.Context) {
	id := c.Param("id")
	var in service.AdminUpdateMatchResultInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, err)
		return
	}
	if err := h.svc.AdminUpdateMatchResult(currentUser(c), id, in); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "match_result.update", "match_result", id,
		fmt.Sprintf("改分：名次 %d 击杀 %d", in.Placement, in.Kills))
	respondOK(c, http.StatusOK, map[string]any{"ok": true})
}

// teamStats 战队视图（波 P20.1）：范围内每支队的聚合成绩。
func (h *adminHandler) teamStats(c *gin.Context) {
	rows, err := h.svc.AdminTeamStats(c.Query("tournamentId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, rows)
}

// legendStats 常用传奇统计（波 P21）：范围内传奇被选次数 + 场均名次 + 夺冠率 + 总击杀。
func (h *adminHandler) legendStats(c *gin.Context) {
	rows, err := h.svc.AdminLegendStats(c.Query("tournamentId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, rows)
}

// users 返回用户列表，q 支持用户名/邮箱/EA ID 模糊匹配。
func (h *adminHandler) users(c *gin.Context) {
	// 服务端分页：limit / offset 翻页，role 过滤角色，回包带 total 与角色分布
	// （头计数用全量口径，不随当前页变）。用户再多也不会被单页上限卡死。
	items, total, roleCounts, err := h.svc.AdminUsers(
		c.Query("q"),
		queryInt(c, "limit", 100),
		queryInt(c, "offset", 0),
		c.Query("role"),
	)
	if err != nil {
		respondError(c, err)
		return
	}
	// 数据看板一格一查（波 P103.2 五格）：佣兵市场开放 + 已通过审核 + 自由人。
	mercCount, _ := h.svc.MercenaryOpenCount()
	approvedCount, _ := h.svc.ApprovedPlayerCount()
	freelanceCount, _ := h.svc.FreelanceCount()
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total, "roleCounts": roleCounts, "mercenaryCount": mercCount, "approvedCount": approvedCount, "freelanceCount": freelanceCount})
}

// suspendUser 停用账号：POST /api/admin/users/:id/suspend（v33 · C9）。
// 停用即踢出语义：下一次请求 403 account_suspended。
func (h *adminHandler) suspendUser(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.SetUserSuspended(currentUser(c), id, true)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// resumeUser 恢复账号：POST /api/admin/users/:id/resume（v33 · C9）。
func (h *adminHandler) resumeUser(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.SetUserSuspended(currentUser(c), id, false)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// updateUser 编辑用户资料（PATCH /api/admin/users/:id）。
//
// 入参用 AdminUserPatch 的全量可选语义：只有出现在 body 里的字段才写库。
// 角色是其中一项，但权限更高 —— service 层会拦下「maintainer 改角色」「改自己」
// 与「把最后一名超管降级」三种情况，handler 只负责绑定与审计。
func (h *adminHandler) updateUser(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.AdminUserPatch
	if !bindJSON(c, &in) {
		return
	}
	user, err := h.svc.AdminUpdateUser(currentUser(c), id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "user.update", "user", user.ID, describeUserPatch(in, user))
	respondOK(c, http.StatusOK, user)
}

// describeUserPatch 把「改了哪些字段」写成一句人话，审计里能直接看懂。
// 只写字段名不写值：邮箱、段位这类资料不适合整段抄进审计流水。
func describeUserPatch(in service.AdminUserPatch, saved *service.AdminUserView) string {
	fields := make([]string, 0, 5)
	if in.Username != nil {
		fields = append(fields, "用户名")
	}
	if in.Email != nil {
		fields = append(fields, "邮箱")
	}
	if in.EAID != nil {
		fields = append(fields, "EA ID")
	}
	if in.RankTier != nil {
		fields = append(fields, "段位")
	}
	detail := "更新用户资料：" + saved.Username
	if len(fields) > 0 {
		detail += "；" + strings.Join(fields, "、")
	}
	if in.Role != nil {
		detail += "；角色改为 " + string(saved.Role) + "（" + saved.RoleLabel + "）"
	}
	return detail
}

// deleteUser 删除用户（DELETE /api/admin/users/:id，仅超管）。
func (h *adminHandler) deleteUser(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.AdminDeleteUser(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "user.delete", "user", id, "删除用户："+id)
	noContent(c)
}

// setPasswordInput 是 PATCH /api/admin/users/:id/password 的入参。
//
// 字段名与自助改密不同：这里只有一个 password（后台不需要、也不该知道
// 用户当前的密码），前端表单也只填一个「新密码」。
type setPasswordInput struct {
	Password string `json:"password"`
}

// setPassword 后台替用户重置登录密码：PATCH /api/admin/users/:id/password
//
// 回 200 + {ok:true}：这条接口只换登录凭据，回一份用户资料会让前端
// 误以为资料字段也被动了；新密码本身永远不回显。
//
// 权限与审计都在服务层（service.AdminSetPassword 里的 users.password
// 闸门 + user.password 审计 + 通知本人）：那里同时被后台脚本调用，
// 闸门与留痕不能只长在 handler 上。handler 只负责绑定与回包。
func (h *adminHandler) setPassword(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in setPasswordInput
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.AdminSetPassword(currentUser(c), id, in.Password); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}

// teams 返回战队列表（含成员）。verify 可选：all / none / pending / approved / rejected。
func (h *adminHandler) teams(c *gin.Context) {
	items, total, err := h.svc.AdminTeams(c.Query("q"), c.Query("verify"), queryInt(c, "limit", 100), queryInt(c, "offset", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// registrations 返回报名列表；省略 tournamentId 时取最近 10 场赛事。
// 波 P23：带 tournamentId 时额外带名单公布元信息（公布开关旁的读数）。
func (h *adminHandler) registrations(c *gin.Context) {
	tournamentID := c.Query("tournamentId")
	items, err := h.svc.AdminRegistrations(tournamentID)
	if err != nil {
		respondError(c, err)
		return
	}
	body := gin.H{"items": items}
	if strings.TrimSpace(tournamentID) != "" {
		published, count, avgElo, metaErr := h.svc.AdminRegistrationMeta(tournamentID)
		if metaErr == nil {
			body["published"] = published
			body["count"] = count
			body["avgElo"] = avgElo
		}
	}
	respondOK(c, http.StatusOK, body)
}

// rosterPublishInput 是 POST /api/admin/tournaments/:id/roster-publish 的入参。
type rosterPublishInput struct {
	Published bool `json:"published"`
}

// rosterPublish 是后台「公布名单 / 撤回公布」开关（波 P23）：
// 圈完名单按公布，名单 + 候补对外可见；撤回则回到只露摘要的池子状态。
func (h *adminHandler) rosterPublish(c *gin.Context) {
	var in rosterPublishInput
	if !bindJSON(c, &in) {
		return
	}
	t, err := h.svc.SetRosterPublished(currentUser(c), c.Param("id"), in.Published)
	if err != nil {
		respondError(c, err)
		return
	}
	action := "撤回名单公布"
	if in.Published {
		action = "公布名单"
	}
	detail := action + "：" + t.Title
	if t.RosterPublishedAt != nil {
		detail += "（" + t.RosterPublishedAt.Format(time.RFC3339) + "）"
	}
	h.svc.RecordAudit(currentUser(c), "tournament.roster_publish", "tournament", t.ID, detail)
	publishedAt := ""
	if t.RosterPublishedAt != nil {
		publishedAt = t.RosterPublishedAt.Format(time.RFC3339)
	}
	respondOK(c, http.StatusOK, gin.H{
		"rosterPublished":   t.RosterPublishedAt != nil,
		"rosterPublishedAt": publishedAt,
	})
}

// adminRegisterTeamInput 是 POST /api/admin/tournaments/:id/registrations 的入参。
type adminRegisterTeamInput struct {
	TeamID string `json:"teamId"`
	// Slot 是赛位：main 正赛（默认）/ substitute 替补。老调用方不传即正赛。
	Slot string `json:"slot"`
}

// adminRegisterTeam 是后台手动添加战队：运营从战队搜索里点一支，直接放进本场报名。
func (h *adminHandler) adminRegisterTeam(c *gin.Context) {
	var in adminRegisterTeamInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.AdminRegisterTeam(currentUser(c), c.Param("id"), in.TeamID, in.Slot)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// tournaments 返回全量赛事（含草稿/取消），供管理后台使用。
func (h *adminHandler) tournaments(c *gin.Context) {
	items, err := h.svc.AdminTournaments()
	if err != nil {
		respondError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	if h.svc.RequirePermissionForUser(currentUser(c), service.PermTournamentsUpdate) != nil {
		for _, item := range items {
			item.CaptainQQGroup = ""
		}
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// registrationActionInput 是 POST /api/admin/registrations/:id/actions 的入参。
// note 是可选的「给队长的说明」，会原样带进站内通知，所以要原样进审计。
type registrationActionInput struct {
	Action string `json:"action"`
	Note   string `json:"note"`
}

// registrationAction 调整单条报名的状态：取消资格 / 移出报名 / 恢复。
//
// 三种动作共用一个入口：它们的前置条件、名额处理与通知口径完全一致，
// 拆成三个路由只会让「谁能做什么」散落在三处。动作取值与状态机在 service 层校验，
// handler 只负责绑定、审计与回包。
func (h *adminHandler) registrationAction(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in registrationActionInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.AdminRegistrationAction(currentUser(c), id, in.Action, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "registration.action", "registration", id,
		describeRegistrationAction(in, view))
	respondOK(c, http.StatusOK, view)
}

// describeRegistrationAction 把一次报名调整写成一句人话：动作中文 + 队伍名 + 备注。
// 只写队伍名字不写 ID，审计日志是给运营复查用的，一串 uuid 看不出来是谁。
func describeRegistrationAction(in registrationActionInput, view *service.AdminRegistrationView) string {
	label := service.RegistrationActionLabel(
		service.RegistrationAction(strings.ToLower(strings.TrimSpace(in.Action))))
	detail := label
	if view != nil && view.Team != nil && view.Team.Name != "" {
		detail += "：" + view.Team.Name
	}
	if view != nil && view.TournamentTitle != "" {
		detail += "（" + view.TournamentTitle + "）"
	}
	if note := strings.TrimSpace(in.Note); note != "" {
		detail += "；备注：" + note
	}
	return detail
}

// ---- 回灌八：admins / adminsStats ----

// admins 返回管理员名单：AdminAccess 口径过滤 + 等级分降序（v33 · C9）。
//
// 顶部计数卡另走 GET /api/admin/admins/stats —— 拆开是因为名单带
// q / limit 筛选，计数卡必须始终数全量。
//
// 两个 handler 都过页面级闸门（RequirePageAccess /admin/admins）：
// admins 页的「按人开放」开关在这落地——超管在别人的权限抽屉里关掉
// 这个页面后，那个人即使角色闸门全过，名单与计数卡也 403。
func (h *adminHandler) admins(c *gin.Context) {
	if err := h.svc.RequirePageAccess(currentUser(c), "/admin/admins"); err != nil {
		respondError(c, err)
		return
	}
	items, err := h.svc.AdminAdmins(c.Query("q"), queryInt(c, "limit", 200))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminsStats 是管理员页四张计数卡（超管/维护员/自建 staff 角色/30 天未登录）。

// adminsStats 是管理员页四张计数卡（超管/维护员/自建 staff 角色/30 天未登录）。
func (h *adminHandler) adminsStats(c *gin.Context) {
	if err := h.svc.RequirePageAccess(currentUser(c), "/admin/admins"); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, h.svc.AdminAdminsStats())
}

// suspendUser 停用账号：POST /api/admin/users/:id/suspend（v33 · C9）。
// 停用即踢出语义：下一次请求 403 account_suspended。

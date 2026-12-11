package httpapi

import (
	"net/http"
	"strings"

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

// users 返回用户列表，q 支持用户名/邮箱/EA ID 模糊匹配。
func (h *adminHandler) users(c *gin.Context) {
	items, err := h.svc.AdminUsers(c.Query("q"), queryInt(c, "limit", 100))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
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
	if in.RankRP != nil {
		fields = append(fields, "段位分")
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

// teams 返回战队列表（含成员）。
func (h *adminHandler) teams(c *gin.Context) {
	items, err := h.svc.AdminTeams(c.Query("q"), queryInt(c, "limit", 100))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// registrations 返回报名列表；省略 tournamentId 时取最近 10 场赛事。
func (h *adminHandler) registrations(c *gin.Context) {
	items, err := h.svc.AdminRegistrations(c.Query("tournamentId"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// tournaments 返回全量赛事（含草稿/取消），供管理后台使用。
func (h *adminHandler) tournaments(c *gin.Context) {
	items, err := h.svc.AdminTournaments()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

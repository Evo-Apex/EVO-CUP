package httpapi

import (
	"net/http"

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

type updateRoleInput struct {
	Role string `json:"role"`
}

// updateUserRole 调整用户角色，不能把自己降级。
func (h *adminHandler) updateUserRole(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in updateRoleInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	user, err := h.svc.AdminUpdateUserRole(currentUser(c), id, in.Role)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "user.role", "user", user.ID,
		"角色改为 "+string(user.Role)+"："+user.Username)
	respondOK(c, http.StatusOK, user)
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

package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// permissionHandler 是「我的能力」的唯一入口。
//
// EVO 剥除记录：原文件还挂着后台矩阵三件套（GET/PATCH /api/admin/permissions）
// 与按人覆盖三件套（GET/PUT/DELETE /api/admin/users/:id/permissions），
// 连同「权限矩阵」页与「管理员」页一起剥除——矩阵的管理面没了，
// 但 /api/me/permissions 这条读面留着：后台导航显隐、用户页密码闸门、
// 队长权限（captain.*）都靠它，服务层 RequirePermissionForUser 族
// 与它共用同一套判定，不会出现「按钮亮着、接口 403」的半残。
type permissionHandler struct {
	svc *service.Service
}

// currentRole 取当前登录用户的角色字符串；未登录返回空串。
//
// 空串交给 service.RequirePermission 统一回 401「请先登录」：
// handler 里不再各自判 nil，避免某条接口漏判后把 nil 当成「最高权限」。
func currentRole(c *gin.Context) string {
	if user := currentUser(c); user != nil {
		return string(user.Role)
	}
	return ""
}

// me 返回当前登录用户实际拥有的权限键：GET /api/me/permissions
//
// 回包 {permissions: ["backup.read", ...]}：
//   - 只回「有」的键，不回全矩阵 —— 前端按钮显隐只看 has(key)，不需要知道别人；
//   - 普通玩家回空数组（不是 null）：前端对 permissions 直接 forEach / includes。
//
// user 感知（PermissionKeysForUser 而不是 ForRole）：个人覆盖在这里落地 ——
// 库里遗留的覆盖行会直接出现在这串键里，前端的后台导航与按钮跟着走；
// 服务端粗闸（RequirePermissionForUser 族）也是同一套判定。
func (h *permissionHandler) me(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	keys := h.svc.PermissionKeysForUser(user)
	// 商城权限不加入通用权限目录，避免 admin 自动继承资金与发货权限。
	if h.svc.CanManageEP(user) {
		keys = append(keys, "ep.manage")
	}
	if h.svc.CanManageShop(user) {
		keys = append(keys, "shop.manage")
	}
	respondOK(c, http.StatusOK, gin.H{
		"permissions": keys,
		// rank 与 AuthorizeTargetRank 同一张表：用户页改密码闸门据此
		// 灰掉「目标等级高于本账号」的行，不让人对着 403 猜原因。
		"rank": h.svc.RoleRankForUser(user),
	})
}

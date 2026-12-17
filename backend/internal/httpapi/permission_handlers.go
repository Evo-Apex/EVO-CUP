package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// permissionHandler 是「角色权限矩阵」的三个入口：我的能力、后台矩阵、改一格。
//
// 为什么单独一个 handler 类型：三条路径的鉴权级别彼此不同 ——
// /api/me/permissions 只要登录（普通玩家也要能知道自己能做什么），
// /api/admin/permissions 要后台准入（自定义 base=admin/maintainer 的角色也算 staff），
// PATCH 还要 permissions.manage；塞进 adminHandler 会让「我的权限」这种
// 登录即读的接口混进后台类型里。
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
// 为什么不回中文名与分组：那是后台权限页才要的元数据，
// 登录即读的接口越窄越好，能力清单里多带几十个中文名只是白给流量。
//
// user 感知（PermissionKeysForUser 而不是 ForRole）：个人覆盖在这里落地 ——
// 管理员被单独开的格会直接出现在这串键里，前端的后台导航与按钮跟着走；
// 服务端粗闸（RequirePermissionForUser 族）也是同一套判定，
// 不会出现「按钮亮着、接口 403」的半残。
func (h *permissionHandler) me(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	respondOK(c, http.StatusOK, gin.H{
		"permissions": h.svc.PermissionKeysForUser(user),
	})
}

// permissionMatrixResponse 是后台矩阵页的完整响应。
//
// roles 是角色定义（内置 + 自建）：带 label / base，前端能在表头直接显示
// 中文名与「继承自谁」；不再是一串裸 key，自建角色也不会只显示 key。
// permissions 是 catalog（key / label / group），matrix 是 role → key → bool。

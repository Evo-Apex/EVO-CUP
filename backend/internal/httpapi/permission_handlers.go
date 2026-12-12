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
func (h *permissionHandler) me(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	respondOK(c, http.StatusOK, gin.H{
		"permissions": h.svc.PermissionKeysForRole(string(user.Role)),
	})
}

// permissionMatrixResponse 是后台矩阵页的完整响应。
//
// roles 是角色定义（内置 + 自建）：带 label / base，前端能在表头直接显示
// 中文名与「继承自谁」；不再是一串裸 key，自建角色也不会只显示 key。
// permissions 是 catalog（key / label / group），matrix 是 role → key → bool。
type permissionMatrixResponse struct {
	Roles       []*service.RoleView        `json:"roles"`
	Permissions []service.PermissionInfo   `json:"permissions"`
	Matrix      map[string]map[string]bool `json:"matrix"`
}

// matrix 返回完整权限矩阵：GET /api/admin/permissions
//
// 回 {roles, permissions, matrix} 一次性给全：
// 权限页要渲染「N 角色 × M 键」的整张表格，逐格发请求是 N×M 次往返；
// 一次给全还能保证「表头顺序」与「矩阵列顺序」来自同一批角色。
//
// 权限：adminAccess（路由层已有 adminOnly，这里再兜一道服务层判定）：
// 自建 base=admin/maintainer 的角色也能进后台，但 player 一律 403。
func (h *permissionHandler) matrix(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	if !h.svc.AdminAccess(string(user.Role)) {
		respondError(c, service.Forbidden("仅管理员可执行此操作"))
		return
	}
	roles, matrix, err := h.svc.RoleMatrix()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, permissionMatrixResponse{
		Roles:       roles,
		Permissions: service.PermissionCatalog(),
		Matrix:      matrix,
	})
}

// permissionUpdateInput 是 PATCH /api/admin/permissions 的入参。
//
// allowed 用指针：false 是有意义的取值（撤销一格），
// 值语义下「没传 allowed」和「传了 false」长得一模一样，
// 一次漏字段就会把「什么也没改」变成「把这格权限撤掉」。
type permissionUpdateInput struct {
	Role       string `json:"role"`
	Permission string `json:"permission"`
	Allowed    *bool  `json:"allowed"`
}

// update 修改一格权限：PATCH /api/admin/permissions → {role, permission, allowed, matrix}
//
// 回包带上更新后的整张矩阵：权限页改完直接用它重绘，
// 不必再发 GET /api/admin/permissions 拉一次（改一格 → 再拉全表的往返纯属浪费）。
//
// 校验（角色 / 键 / 权限）全部在服务层：handler 只负责把 JSON 转成参数，
// 这样内部脚本直接调 SetRolePermission 时走的是同一套校验。
// 自建角色的名字来自 roles 表，服务层按「内置或自建」解析，不再只认五级枚举。
func (h *permissionHandler) update(c *gin.Context) {
	var in permissionUpdateInput
	if !bindJSON(c, &in) {
		return
	}
	if in.Allowed == nil {
		respondError(c, service.BadRequest("allowed 必填"))
		return
	}
	if err := h.svc.SetRolePermission(currentUser(c), in.Role, in.Permission, *in.Allowed); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{
		"role":       in.Role,
		"permission": in.Permission,
		"allowed":    *in.Allowed,
		"matrix":     h.svc.PermissionMatrix(),
	})
}

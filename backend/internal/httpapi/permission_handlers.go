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

// permissionMatrixResponse 是后台矩阵页的完整响应。
//
// roles 是角色定义（内置 + 自建）：带 label / base，前端能在表头直接显示
// 中文名与「继承自谁」；不再是一串裸 key，自建角色也不会只显示 key。
// permissions 是 catalog（key / label / group），matrix 是 role → key → bool。

// ---- fixup2: permissionHandler.matrix ----

// matrix 返回完整权限矩阵：GET /api/admin/permissions
//
// 回 {roles, permissions, matrix} 一次性给全：
// 权限页要渲染「N 角色 × M 键」的整张表格，逐格发请求是 N×M 次往返；
// 一次给全还能保证「表头顺序」与「矩阵列顺序」来自同一批角色。
//
// 权限：permissions.manage（从 adminAccess 收紧）。为什么收：维护员有
// users.manage 就能进 admins 页，「能打开权限结构看整张矩阵」也必须是
// 权利 —— 看得到矩阵的人就推断得出谁能改谁。权限页的导航项本来就挂在
// permissions.manage 下，收紧后没有人被误伤；nil 用户由闸门回 401，
// 不再单独判。
func (h *permissionHandler) matrix(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermPermissionsManage); err != nil {
		respondError(c, err)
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

// ---- fixup2: permissionHandler.update ----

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

// ---------------------------------------------------------------------------
// 按管理员个人的权限覆盖（admins 页抽屉）：看 / 存 / 清
// ---------------------------------------------------------------------------
//
// 三条路径挂在 permissionHandler 上而不是 adminHandler：它们与矩阵接口
// 消费的是同一份权限结构（角色生效列 × 覆盖格），闸门也同为
// permissions.manage —— 只是基准从「一个角色」换成「一个人」。
// 路由由 lead 在 router.go 接线：
//
//	GET    /api/admin/users/:id/permissions  → 抽屉回包（含 locked）
//	PUT    /api/admin/users/:id/permissions  {permissions:{k:bool}} → 同形状
//	DELETE /api/admin/users/:id/permissions  → 同形状（覆盖清零）

// userPermissionsInput 是 PUT /api/admin/users/:id/permissions 的入参。
//
// permissions 是完整目标矩阵 {key: bool}：抽屉里勾完一次全量提交，
// 差集语义（见 service.userPermissionDiff）—— 与角色生效列相同的格
// 清成无覆盖行，所以「整份角色列」提交上去等价于 reset。
type userPermissionsInput struct {
	Permissions map[string]bool `json:"permissions"`
}

// userPermsDetail 返回某个人的个人权限抽屉：GET /api/admin/users/:id/permissions
//
// 回包 {user, rolePermissions, overrides, effective, locked, overrideCount}：
// 三个矩阵 + 稀疏覆盖一次给全，抽屉改完直接用 PUT 的回包重绘。
// 目标不存在 404；目标 role 恰为 admin 时 locked=true（超管列只读）。

// ---- fixup2: permissionHandler.userPermsDetail ----

// userPermsDetail 返回某个人的个人权限抽屉：GET /api/admin/users/:id/permissions
//
// 回包 {user, rolePermissions, overrides, effective, locked, overrideCount}：
// 三个矩阵 + 稀疏覆盖一次给全，抽屉改完直接用 PUT 的回包重绘。
// 目标不存在 404；目标 role 恰为 admin 时 locked=true（超管列只读）。
func (h *permissionHandler) userPermsDetail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.UserPermissionsDetail(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// userPermsSet 整矩阵保存某人的个人覆盖：PUT /api/admin/users/:id/permissions
//
// 回包与 detail 同形状：抽屉保存完直接重绘，不用再拉一次。
// 超管列只读 → 服务层回 409「超管列只读」，handler 不重复判。

// ---- fixup2: permissionHandler.userPermsReset ----

// userPermsReset 清掉某人的全部覆盖、回到角色生效列：
// DELETE /api/admin/users/:id/permissions
func (h *permissionHandler) userPermsReset(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	view, err := h.svc.ResetUserPermissions(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// ---- fixup2: permissionHandler.userPermsSet ----

// userPermsSet 整矩阵保存某人的个人覆盖：PUT /api/admin/users/:id/permissions
//
// 回包与 detail 同形状：抽屉保存完直接重绘，不用再拉一次。
// 超管列只读 → 服务层回 409「超管列只读」，handler 不重复判。
func (h *permissionHandler) userPermsSet(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in userPermissionsInput
	if !bindJSON(c, &in) {
		return
	}
	if in.Permissions == nil {
		respondError(c, service.BadRequest("permissions 必填"))
		return
	}
	view, err := h.svc.SetUserPermissions(currentUser(c), id, in.Permissions)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// userPermsReset 清掉某人的全部覆盖、回到角色生效列：

// ---- fixup3: permissionMatrixResponse ----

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
// 权限：permissions.manage（从 adminAccess 收紧）。为什么收：维护员有
// users.manage 就能进 admins 页，「能打开权限结构看整张矩阵」也必须是
// 权利 —— 看得到矩阵的人就推断得出谁能改谁。权限页的导航项本来就挂在
// permissions.manage 下，收紧后没有人被误伤；nil 用户由闸门回 401，
// 不再单独判。

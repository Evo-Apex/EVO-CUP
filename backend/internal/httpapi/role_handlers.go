package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// roleHandler 是「自定义角色」的后台入口：列表、新建、改名、删除。
//
// 为什么单独一个 handler 类型：它管理的是「角色本身」而不是某一格权限，
// 与 permissionHandler（矩阵）边界不同：这里要 roles.manage，矩阵要
// permissions.manage。两组接口都挂在 /api/admin 下，由 lead 在 router.go 接线：
//
//	GET    /api/admin/roles        → {items:[{key,label,base,builtin,description}]}
//	POST   /api/admin/roles        {key,label,base,description}
//	PATCH  /api/admin/roles/:key   {label,base,description}
//	DELETE /api/admin/roles/:key
//
// 鉴权是两层：路由组已有 authRequired + adminOnly（adminAccess 的中间件
// 由 lead 换成 service.AdminAccess 后自建 staff 角色也能进），
// handler 里再兜一道不重复判 —— 参数与权限校验统一在服务层。
//
// 另外一条只读预设挂在同一组下（由 lead 接线）：
//
//	GET /api/admin/role-templates → {items:[{key,label,description,permissions}]}
type roleHandler struct {
	svc *service.Service
}

// templates 返回三套「新建角色」的只读预设：GET /api/admin/role-templates
//
// 只要 staff（与角色列表同口径）：它只把三组固定的权限键读出来，
// 不含任何用户 / 站点数据；真正「能建角色」仍由 POST /api/admin/roles
// 的 roles.manage 把关。这也让「看得见预设、却建不了角色」的角色
// 不会被预设接口拦住 —— 那是两个不同的能力。
//
// 不写库、不分页：预设是代码里的一份常量，三个对象一次全回。
func (h *roleHandler) templates(c *gin.Context) {
	respondOK(c, http.StatusOK, gin.H{"items": service.RoleTemplates()})
}

// list 返回全部角色：GET /api/admin/roles → {items}
//
// 内置角色也返回：后台角色页是一张完整的表，前端不该再维护一份
// 「内置五角色」的本地字典 —— 两边各存一份中文名，迟早会漂移。
func (h *roleHandler) list(c *gin.Context) {
	items, err := h.svc.ListRoles()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// roleCreateInput 是 POST /api/admin/roles 的入参。
type roleCreateInput struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Base        string `json:"base"`
	Description string `json:"description"`
}

// create 新建自建角色：POST /api/admin/roles
//
// 校验与唯一性检查全在服务层：handler 只负责转参数，
// 内部脚本直接调 CreateRole 时走同一套「key 2-32、base 五级、label 2-32」。
func (h *roleHandler) create(c *gin.Context) {
	var in roleCreateInput
	if !bindJSON(c, &in) {
		return
	}
	role, err := h.svc.CreateRole(currentUser(c), in.Key, in.Label, in.Base, in.Description)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, role)
}

// roleUpdateInput 是 PATCH /api/admin/roles/:key 的入参。
//
// 三个字段都是指针：只改传了的。「没传 base」不能被解释成
// 「把继承改成空 → 默认 player」，否则一次改名就会把角色权限悄悄砍到底。
type roleUpdateInput struct {
	Label       *string `json:"label"`
	Base        *string `json:"base"`
	Description *string `json:"description"`
}

// update 修改自建角色的名称 / 继承 / 说明：PATCH /api/admin/roles/:key
//
// 内置角色由服务层回 400：它们的名称与能力边界是代码里的产品口径，
// 允许改名会出现「后台显示管理维护员、代码按 admin 判定」的分裂。
func (h *roleHandler) update(c *gin.Context) {
	key, ok := pathID(c, "key")
	if !ok {
		return
	}
	var in roleUpdateInput
	if !bindJSON(c, &in) {
		return
	}
	role, err := h.svc.UpdateRole(currentUser(c), key, in.Label, in.Base, in.Description)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, role)
}

// remove 删除自建角色：DELETE /api/admin/roles/:key → 204
//
// 内置角色 400、仍有用户使用时 409：这两条在服务层判定，
// handler 不重复实现「角色能不能删」的规则。
func (h *roleHandler) remove(c *gin.Context) {
	key, ok := pathID(c, "key")
	if !ok {
		return
	}
	if err := h.svc.DeleteRole(currentUser(c), key); err != nil {
		respondError(c, err)
		return
	}
	noContent(c)
}

// detail 返回单个角色的抽屉数据：GET /api/admin/roles/:key
//
// v33 · C5：回 {role, basePermissions, permissions} ——
// role 带 rank / overrideCount / userCount，两份矩阵让抽屉同时画得出
// 「默认基准」与「当前生效」。
//
// 闸门从 adminAccess 收紧到 permissions.manage（与矩阵接口同款）：
// 抽屉暴露的是 basePermissions / permissions 两份完整结构，维护员
// 「进得了 admins 页、看得到名单」不该顺带看得到权限结构 ——
// 看也是权利。服务层 RoleDetail 内部的 AdminAccess 判定保留
// （纵深：内部脚本直调仍有底），handler 这道是新增的收紧。
func (h *roleHandler) detail(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermPermissionsManage); err != nil {
		respondError(c, err)
		return
	}
	key, ok := pathID(c, "key")
	if !ok {
		return
	}
	view, err := h.svc.RoleDetail(currentUser(c), key)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// rolePermissionsInput 是 PUT /api/admin/roles/:key/permissions 的入参。
//
// permissions 是完整目标矩阵 {key: bool}：抽屉里勾完一次全量提交，
// 差集语义（见 service.rolePermissionDiff）—— 与默认相同的格清成无覆盖。
type rolePermissionsInput struct {
	Permissions map[string]bool `json:"permissions"`
}

// setPermissions 整矩阵保存某角色覆盖：PUT /api/admin/roles/:key/permissions
//
// 回包与 detail 同形状：抽屉保存完直接重绘，不用再拉一次。
func (h *roleHandler) setPermissions(c *gin.Context) {
	key, ok := pathID(c, "key")
	if !ok {
		return
	}
	var in rolePermissionsInput
	if !bindJSON(c, &in) {
		return
	}
	if in.Permissions == nil {
		respondError(c, service.BadRequest("permissions 必填"))
		return
	}
	view, err := h.svc.BulkSetRolePermissions(currentUser(c), key, in.Permissions)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// resetPermissions 清掉某角色全部覆盖、回到默认矩阵：
// DELETE /api/admin/roles/:key/permissions
func (h *roleHandler) resetPermissions(c *gin.Context) {
	key, ok := pathID(c, "key")
	if !ok {
		return
	}
	view, err := h.svc.ResetRolePermissions(currentUser(c), key)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

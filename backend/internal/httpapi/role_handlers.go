package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// roleHandler 是「角色定义」的入口：列表、详情、模板、写面。
//
// EVO 剥除记录（波 P34 修复注）：合并主线时这批方法随 EVO 树被剥过一轮，
// 1521302 回灌了大半；波 P34 对照 8199f6b 逐方法补齐（templates 是最后
// 一条漏网的）。路由注册见 router.go 的权限矩阵管理面段落。
type roleHandler struct {
	svc *service.Service
}

// templates 返回三套「新建角色」的只读预设：GET /api/admin/role-templates
// → {items:[{key,label,description,base,permissions}]}。
// 波 P34 修复回灌：EVO 合并把方法连同路由一起剥了，前端有兜底字典所以
// 页面没炸，但兜底永远比接口旧——补回接口，兜底留作旧环境兼容。
func (h *roleHandler) templates(c *gin.Context) {
	respondOK(c, http.StatusOK, gin.H{"items": service.RoleTemplates()})
}

// list 返回全部角色：GET /api/admin/roles → {items}
//
// 内置角色也返回：用户页的角色下拉是一张完整的表，前端不该再维护一份
// 「内置五角色」的本地字典 —— 两边各存一份中文名，迟早会漂移。
func (h *roleHandler) list(c *gin.Context) {
	items, err := h.svc.ListRoles()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// ---- fixup2: roleHandler.resetPermissions ----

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

// ---- fixup2: roleHandler.setPermissions ----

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

// ---- fixup3: rolePermissionsInput ----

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

// ---- 回灌(2026-12-17):93ca3e8 合并丢的 create/update/remove 三件套 ----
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

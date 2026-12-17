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

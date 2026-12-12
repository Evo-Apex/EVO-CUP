package httpapi

import (
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// adminBulkHandler 汇总后台的两个「批量 / 代建」入口：批量删除、代建账号。
//
// 为什么不塞进 adminHandler：那三件事（用户/战队/赛事）与这两个是不同维度 ——
// 一个按资源名分发、一个只碰 users，单独一类能让路由那一段读起来就是
// 「批量删除」「代建用户」两条，而不是又长了三行的大杂烩。
//
// 鉴权是两层：路由组已挂 authRequired + adminOnly（由 lead 统一装配），
// 每个 handler 里再调服务层兜一层 —— 服务层被内部脚本单独调用时也不会漏判。
type adminBulkHandler struct {
	svc *service.Service
}

// bulkDeleteInput 是 POST /api/admin/bulk-delete 的入参。
//
// resource 用字符串而不是枚举：非法值要回一句「只能是 users / teams / tournaments」，
// 让前端能把这句原样提示给运营，而不是 "bind error"。
type bulkDeleteInput struct {
	Resource string   `json:"resource"`
	IDs      []string `json:"ids"`
}

// bulkDelete 批量删除用户 / 战队 / 赛事：POST /api/admin/bulk-delete
//
// 回包固定 200 + {results, deleted, failed}，哪怕全部失败：
// 批量动作的语义是「逐条尽量处理」，failed 里每条都带中文原因。
// 若整批失败还回 4xx，前端只能把整批当错误重试，而已经成功的条目
// 第二次删除会全部变成「不存在」。只有参数/权限错误才走 respondError。
func (h *adminBulkHandler) bulkDelete(c *gin.Context) {
	actor := currentUser(c)
	if err := service.AuthorizeTournamentAdmin(actor); err != nil {
		respondError(c, err)
		return
	}
	var in bulkDeleteInput
	if !bindJSON(c, &in) {
		return
	}
	results, err := h.svc.BulkDelete(actor, in.Resource, in.IDs)
	if err != nil {
		respondError(c, err)
		return
	}
	deleted, failed := countBulkResults(results)
	// 整批只写一条审计：100 条逐条写会把审计表刷成噪声，
	// 运营反而找不到「谁在什么时候批量删了 37 条战队」这条线索。
	// targetType 用归一后的资源名：审计按它筛选，存 "user" 与 "users" 会被拆成两个维度。
	resource := service.BulkResourceName(in.Resource)
	h.svc.RecordAudit(actor, "admin.bulk_delete", resource, "",
		describeBulkDelete(resource, deleted, failed))
	respondOK(c, http.StatusOK, gin.H{
		"results": results,
		"deleted": deleted,
		"failed":  failed,
	})
}

// countBulkResults 统计一批结果里的成功 / 失败条数。
// 单独抽成纯函数：handler 的回包字段与审计文案都要用它，两处必须完全一致。
func countBulkResults(results []service.BulkResult) (deleted, failed int) {
	for _, item := range results {
		if item.OK {
			deleted++
			continue
		}
		failed++
	}
	return deleted, failed
}

// describeBulkDelete 把一次批量删除写成一句人话：资源中文名 + 成功/失败条数。
//
// 不把失败条目的 id 塞进 detail：detail 有长度上限，100 个 uuid 会把
// 「删了什么 + 几条失败」这条真正有用的信息挤掉；要查是哪些条失败，看响应体即可。
func describeBulkDelete(resource string, deleted, failed int) string {
	return fmt.Sprintf("批量删除%s：成功 %d 条，失败 %d 条",
		service.BulkResourceLabel(resource), deleted, failed)
}

// createUser 由 staff 代建账号：POST /api/admin/users → 201 User。
//
// 返回 AdminUserView 而不是 model.User：后台用户列表/编辑读的是同一套投影
// （roleLabel / rankTierLabel），代建成功后前端可以直接把返回插进列表，
// 不必再发一次 GET 去补中文标签。
func (h *adminBulkHandler) createUser(c *gin.Context) {
	actor := currentUser(c)
	if err := service.AuthorizeTournamentAdmin(actor); err != nil {
		respondError(c, err)
		return
	}
	var in service.AdminCreateUserInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.CreateUserByAdmin(actor, in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "user.create", "user", view.ID,
		"代建用户："+view.Username+"（"+view.RoleLabel+"）")
	respondOK(c, http.StatusCreated, view)
}

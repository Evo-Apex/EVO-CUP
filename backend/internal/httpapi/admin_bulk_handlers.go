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
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	var in bulkDeleteInput
	if !bindJSON(c, &in) {
		return
	}
	// 批量删除按资源要求对应的 manage 权限：用户 / 战队 / 赛事 / 资讯 / 反馈
	// 各有各的键，报名没有独立键、落到 tournaments.manage（见 service.BulkManagePermission）。
	// 先解析 body 再判定：资源名来自请求体，只有解析出来才知道要查哪个键；
	// 非法资源名在这里拿不到键，跳过闸门、交给服务层回那句 400。
	if permission, ok := service.BulkManagePermission(in.Resource); ok {
		// user 感知闸门：/me/permissions 已经按「角色列叠个人覆盖」回键，
		// 这里必须用同一套判定，否则个人被开了格的按钮亮着、批量接口 403。
		// 全仓库 handler 侧这批 currentRole 切换都是同一条理由。
		if err := h.svc.RequirePermissionForUser(currentUser(c), permission); err != nil {
			respondError(c, err)
			return
		}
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
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 代建账号要 users.manage（体检修补）：对照停用 / 恢复走的是同一把键，
	// 这里此前只过枚举守卫——任何 staff（含自建）都能建号，导航却按
	// users.manage 显隐用户页。补齐后「建号」与「管号」同闸。
	if err := h.svc.RequirePermissionForUser(actor, service.PermUsersManage); err != nil {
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

// ---------------------------------------------------------------------------
// 批量撤销判罚 + 审计汇总 / 导出
// ---------------------------------------------------------------------------
//
// 为什么这三条挂在 adminBulkHandler 而不是新开一个类型：
// 它们都是后台的「成批 / 汇总」整理动作 —— 一次处理一批判罚、一次汇总一批审计、
// 一次导出一批流水，与批量删除共享同一个 Service 入口与同一套「逐条尽量处理」语义；
// 审计检索（adminExtraHandler）反而是单条式的分页查询，职责不同。

// bulkRevokeInput 是 POST /api/admin/bulk-revoke 的入参。
//
// resource 用字符串而不是枚举：非法值要回一句「只能是 penalties」，
// 让前端能把这句原样提示给运营，而不是 "bind error"。
type bulkRevokeInput struct {
	Resource string   `json:"resource"`
	IDs      []string `json:"ids"`
}

// bulkRevoke 批量撤销判罚：POST /api/admin/bulk-revoke → {results, revoked, failed}
//
// 回包固定 200 + {results, revoked, failed}，哪怕全部失败：
// 与批量删除同一个取舍 —— 批量动作的语义是「逐条尽量处理」，
// failed 里每条都带中文原因（「该判罚已经撤销」也在其中）。
// 若整批失败还回 4xx，前端只能把整批当错误重试一次，而已经撤销成功的条目
// 第二次会全部变成 409。
func (h *adminBulkHandler) bulkRevoke(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 撤销判罚等于替申诉人改判：要 appeals.manage（与申诉处置同一个键），
	// 而不是「任何 staff 都能撤」。闸门放在解析 body 之前：
	// 权限是这次请求的固定属性，不该等 body 解析完才判。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermAppealsManage); err != nil {
		respondError(c, err)
		return
	}
	var in bulkRevokeInput
	if !bindJSON(c, &in) {
		return
	}
	results, err := h.svc.BulkRevokePenalties(actor, in.Resource, in.IDs)
	if err != nil {
		respondError(c, err)
		return
	}
	revoked, failed := countBulkResults(results)
	// 整批只写一条审计：100 条逐条写会把审计表刷成噪声，
	// 运营反而找不到「谁在什么时候批量撤销了 37 条判罚」这条线索。
	// targetType 用 "penalty"（单数）：单条撤销写的就是单数（见 penaltyHandler.revoke），
	// 两者落在同一个筛选维度下，才能在判罚详情里看到它的撤销史。
	h.svc.RecordAudit(actor, "admin.bulk_revoke", "penalty", "",
		describeBulkRevoke(in.Resource, revoked, failed))
	respondOK(c, http.StatusOK, gin.H{
		"results": results,
		"revoked": revoked,
		"failed":  failed,
	})
}

// describeBulkRevoke 把一次批量撤销写成一句人话：资源中文名 + 成功/失败条数。
//
// 不把失败条目的 id 塞进 detail：detail 有长度上限，100 个 uuid 会把
// 「撤了什么 + 几条失败」这条真正有用的信息挤掉；要查是哪些条失败，看响应体即可。
func describeBulkRevoke(resource string, revoked, failed int) string {
	return fmt.Sprintf("批量撤销%s：成功 %d 条，失败 %d 条",
		service.BulkRevokeResourceLabel(resource), revoked, failed)
}

// bulkApproveInput 是 POST /api/admin/bulk-approve 的入参。
//
// resource 用字符串而不是枚举：非法值要回一句「只能是 appeals」，
// 让前端能把这句原样提示给运营，而不是 "bind error"。
type bulkApproveInput struct {
	Resource string   `json:"resource"`
	IDs      []string `json:"ids"`
}

// bulkApprove 批量通过申诉：POST /api/admin/bulk-approve → {results, approved, failed}
//
// 回包固定 200 + {results, approved, failed}，哪怕全部失败：
// 与批量删除 / 批量撤销同一取舍 —— 批量动作的语义是「逐条尽量处理」，
// failed 里每条都带中文原因（「该申诉已处理」「该判罚已经撤销」也在其中）。
// 若整批失败还回 4xx，前端只能把整批当错误重试，而已经通过的条目
// 第二次会全部变成 409。
func (h *adminBulkHandler) bulkApprove(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 批量通过申诉是「改判罚结论」：要 appeals.manage（与单条审核同一个键），
	// 否则任何 staff 都能一次通过 100 条申诉。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermAppealsManage); err != nil {
		respondError(c, err)
		return
	}
	var in bulkApproveInput
	if !bindJSON(c, &in) {
		return
	}
	results, err := h.svc.BulkApprove(actor, in.Resource, in.IDs)
	if err != nil {
		respondError(c, err)
		return
	}
	approved, failed := countBulkResults(results)
	// 整批只写一条审计：100 条逐条写会把审计表刷成噪声，
	// 运营反而找不到「谁在什么时候批量通过了 37 条申诉」这条线索。
	// targetType 用 "appeal"（单数）：单条审核写的就是单数（见 appealHandler.review），
	// 两者落在同一个筛选维度下，才能在申诉详情里看到它的处理史。
	h.svc.RecordAudit(actor, "admin.bulk_approve", "appeal", "",
		describeBulkApprove(in.Resource, approved, failed))
	respondOK(c, http.StatusOK, gin.H{
		"results":  results,
		"approved": approved,
		"failed":   failed,
	})
}

// describeBulkApprove 把一次批量通过写成一句人话：资源中文名 + 成功/失败条数。
//
// 不把失败条目的 id 塞进 detail：detail 有长度上限，100 个 uuid 会把
// 「通过了什么 + 几条失败」这条真正有用的信息挤掉；要查是哪些条失败，看响应体即可。
func describeBulkApprove(resource string, approved, failed int) string {
	return fmt.Sprintf("批量通过%s：成功 %d 条，失败 %d 条",
		service.BulkApproveResourceLabel(resource), approved, failed)
}

// auditSummary 返回审计汇总：GET /api/admin/audit/summary?days=7&limit=10
//
// 回包里的 days / limit 是「真正生效的值」（服务层归一后的结果），
// 前端用它渲染「最近 7 天 / Top 10」的标题，才不会出现
// 「按 500 请求、实际只回 50 条」这种对不上的错位。
func (h *adminBulkHandler) auditSummary(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 审计汇总能看到「谁在什么时候做了什么」：要 audit.read，
	// 与「后台随便谁都能看」区分开（默认 maintainer 有、organizer 没有）。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermAuditRead); err != nil {
		respondError(c, err)
		return
	}
	summary, err := h.svc.AdminAuditSummary(actor, queryInt(c, "days", 0), queryInt(c, "limit", 0))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, summary)
}

// auditExportCSV 导出审计流水：GET /api/admin/audit/export.csv?days=30
//
// 直接回 text/csv 而不是 JSON 包一层：运营要的是能双击打开的表格文件。
// 被截断时额外写一个 X-Audit-Export-Truncated 头：悄悄只导前 20000 行
// 会让「按这份文件对账」的人误以为数据就这么多，而实际上后面还有。
func (h *adminBulkHandler) auditExportCSV(c *gin.Context) {
	actor := currentUser(c)
	if err := h.svc.RequireAdminAccess(actor); err != nil {
		respondError(c, err)
		return
	}
	// 导出是「把整份操作流水带走」：要 audit.export，比查看更窄
	// （默认只有 admin 有 —— 审计 CSV 里有操作人、对象与时间线）。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermAuditExport); err != nil {
		respondError(c, err)
		return
	}
	// sensitive=1（v33 · E-5）只导敏感动作：与页面「敏感操作」chip 同口径。
	export, err := h.svc.AdminAuditExportCSV(
		actor,
		queryInt(c, "days", 0),
		c.Query("sensitive") == "1",
	)
	if err != nil {
		respondError(c, err)
		return
	}
	header := c.Writer.Header()
	header.Set("Content-Type", "text/csv; charset=utf-8")
	// filename 只由「窗口天数 + 日期」拼装（服务层 auditCSVFilename），
	// 不含用户输入，因此这里直接拼接不会引入响应头注入。
	header.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, export.Filename))
	// 审计流水是「发生过的事实」，但仍可能补录/清理：导出结果不进任何缓存。
	header.Set("Cache-Control", "no-store")
	if export.Truncated {
		header.Set("X-Audit-Export-Truncated", "1")
	}
	c.Data(http.StatusOK, "text/csv; charset=utf-8", []byte(export.CSV))
}

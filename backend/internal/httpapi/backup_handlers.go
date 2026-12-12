package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// backupHandler 汇总后台的「整库备份导出」与「从备份恢复」。
//
// 为什么单独一个 handler 类型：导出是 GET + 整库 JSON、恢复是 POST + 最大 20 MB
// 的 body，两者鉴权级别也不同（导出 staff、恢复超管）——
// 塞进 adminBulkHandler 会让那个类型同时管「逐条批量动作」与「整库快照」两件事。
type backupHandler struct {
	svc *service.Service
}

// export 导出整库快照：GET /api/admin/backup
//
// 这个接口故意不套统一的 {data: ...} 信封：备份文件要能被原样贴回恢复接口的
// data 字段，条件就是它顶层就是 {version, exportedAt, tables}。
// 套一层信封会让「下载 → 改几行 → 恢复」多一次前端解包，而下载场景里
// 前端通常走的是 raw fetch（把响应直接存成 .json），不是会 unwrap 的 api helper；
// 恢复端也兼容「整包 {data: ...} 被贴回来」的情况（见 service.unwrapBackupEnvelope）。
//
// 响应带 Content-Disposition: attachment —— 浏览器会直接存成文件，
// 而不是把它渲染成一屏 JSON 让人「另存为」。
func (h *backupHandler) export(c *gin.Context) {
	backup, err := h.svc.ExportBackup(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	header := c.Writer.Header()
	// 备份含用户邮箱与全部战队关系：不进任何缓存，也不让代理留存。
	header.Set("Cache-Control", "no-store")
	// filename 只由导出时间拼装（服务层 BackupFilename），不含用户输入，
	// 因此这里直接拼接不会引入响应头注入。
	header.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`,
		service.BackupFilename(backup.ExportedAt)))
	c.JSON(http.StatusOK, backup)
}

// restoreInput 是 POST /api/admin/restore 的入参。
//
// data 用 json.RawMessage 而不是解成结构体：handler 不该知道九张表的形状，
// 表名白名单 / 缺 id / 版本这些校验全部在服务层；handler 只负责把字节转交，
// 这样「新增一张表」不需要同时改 handler 的 DTO。
//
// 注意：data 是一个完整的备份对象（与 GET /api/admin/backup 的响应体同构），
// 不是 {tables: ...} 的再包一层 —— 让「导出的那份文件」可以直接被贴回来。
// 服务层另外兼容「整包 {data: ...} 被贴回来」（见 service.unwrapBackupEnvelope）。
type restoreInput struct {
	Mode string          `json:"mode"`
	Data json.RawMessage `json:"data"`
}

// restore 从备份合并恢复：POST /api/admin/restore → {inserted, skipped, note}
//
// 回 200 + 逐表计数（而不是 204）：恢复最需要确认的就是「每张表补了几条、跳过几条」，
// 运营据此判断「是不是真的少了一批报名」；note 里会提示「用户需重置密码」。
//
// 请求体上限：恢复是唯一允许超过 1 MB 的 JSON 接口（见 service.MaxRestoreJSONBytes）。
// 全局 bodyLimit 目前对所有 JSON 统一 1 MB，接线时需要在那一层对
// /api/admin/restore 单独放行到 20 MB，否则这条接口在 1 MB 就会被 413 挡掉。
func (h *backupHandler) restore(c *gin.Context) {
	var in restoreInput
	if !bindJSON(c, &in) {
		return
	}
	actor := currentUser(c)
	result, err := h.svc.RestoreBackup(actor, in.Mode, in.Data)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "backup.restore", "backup", "", describeRestore(result))
	respondOK(c, http.StatusOK, result)
}

// describeRestore 把一次恢复写成一句人话：新建多少条、跳过多少条。
//
// 逐表明细不进 detail：detail 有 500 字上限，九张表的名目会把这条审计撑爆，
// 而「一共补了多少」是事后一眼要看的那句话；逐表数字在响应体里。
func describeRestore(result *service.RestoreResult) string {
	inserted, skipped := 0, 0
	for _, count := range result.Inserted {
		inserted += count
	}
	for _, count := range result.Skipped {
		skipped += count
	}
	return fmt.Sprintf("从备份恢复：新建 %d 条，跳过 %d 条", inserted, skipped)
}

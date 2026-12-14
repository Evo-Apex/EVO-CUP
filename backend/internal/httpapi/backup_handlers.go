package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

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

// export 导出备份快照：GET /api/admin/backup?tables=&tournamentId=&from=&to=
//
// 默认整库、可选部分表：
//  1. 不带任何参数 → 十四张表全站快照（{version, exportedAt, tables}）；
//  2. tables=teams,users（逗号分隔、白名单十四张表）→ 只导这几张表，
//     每个选中表整表导出；未选中的表回空数组 []（前端按固定表格渲染，
//     缺键会让那一格显示成空白），恢复时那几张表按缺表跳过。
//  3. tournamentId → 只导这场赛事及其报名 / 对局 / 成绩 / 队伍（含相关队伍）；
//  4. from / to（RFC3339）→ 按各表 created_at 裁剪（team_members 跟随战队）；
//     旧口径保留兼容，前端已经不再用；同时给多个参数时的优先级见
//     service.normalizeBackupFilter（tables > tournamentId > from/to）。
//
// 空 tables（?tables=）等于「没有指定表」，走整库导出 —— 这是清空筛选框后
// 最自然的形状，而不是「导出零张表」的空文件。
//
// 裁剪快照的 JSON 形状是「表数组直接放在顶层」（见 service.PartialBackupExport）：
// 平铺形态正是恢复端支持的第三种导入形态，「下载 → 改几行 → 贴回去」不用再拆一层。
//
// 这个接口故意不套统一的 {data: ...} 信封：备份文件要能被原样贴回恢复接口的
// data 字段，条件就是它顶层就是 {version, exportedAt, tables}（或裁剪后的平铺表）。
// 套一层信封会让「下载 → 改几行 → 恢复」多一次前端解包，而下载场景里
// 前端通常走的是 raw fetch（把响应直接存成 .json），不是会 unwrap 的 api helper；
// 恢复端也兼容「整包 {data: ...} 被贴回来」的情况（见 service.unwrapBackupEnvelope）。
//
// 响应带 Content-Disposition: attachment —— 浏览器会直接存成文件，
// 而不是把它渲染成一屏 JSON 让人「另存为」。
func (h *backupHandler) export(c *gin.Context) {
	actor := currentUser(c)
	// 备份里含全部用户邮箱、战队关系与用户的密码哈希：下载本身也要 backup.read，
	// 不能只靠「staff」放行 —— maintainer 默认没有下载权（见 service/permission.go
	// 的默认矩阵）。闸门放在任何查询之前：没权限的请求不该让服务器先读十四张表。
	//
	// 注意：文件现在与数据库转储同级（含可离线爆破的凭据哈希），
	// 拿到它的人必须能直接登录全部账号 —— 下载后的保管责任由运营承担。
	//
	// user 感知闸门：backup.read 这格被个人覆盖打开时这里也要放行，
	// 与 /me/permissions 的判定同源（本文件三处 currentRole 切换同一理由）。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermBackupRead); err != nil {
		respondError(c, err)
		return
	}
	filter := service.BackupFilter{
		Tables:       c.Query("tables"),
		TournamentID: c.Query("tournamentId"),
		From:         c.Query("from"),
		To:           c.Query("to"),
	}
	if filter.Empty() {
		backup, err := h.svc.ExportBackup(actor)
		if err != nil {
			respondError(c, err)
			return
		}
		writeBackupDownload(c, backup, backup.ExportedAt)
		return
	}

	partial, err := h.svc.ExportBackupFiltered(actor, filter)
	if err != nil {
		respondError(c, err)
		return
	}
	writeBackupDownload(c, partial, partial.ExportedAt)
}

// estimate 预估备份规模：GET /api/admin/backup/estimate?tables=
//
// 只读统计、不导出内容：运营点「下载」前先看「这次大概多少行」，
// 再决定整库导出还是按表导出；tables 的语义与导出完全一致
// （逗号分隔、空 = 十四张表全估、未知表 400，见 service.backupEstimateTableKeys）。
//
// 权限与下载同口径（backup.read）：行数本身也是「库里有多少用户 / 赛事」，
// 只有 staff 的人不该在这里读到它。
//
// 回 200 + {items:[{table,label,rows}],totalRows}：每张表给中文名与行数，
// totalRows 由服务层加好，前端不再自己求和。
func (h *backupHandler) estimate(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermBackupRead); err != nil {
		respondError(c, err)
		return
	}
	estimate, err := h.svc.EstimateBackup(currentUser(c), c.Query("tables"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, estimate)
}

// writeBackupDownload 统一写备份下载的响应头（不缓存、直接存文件）。
//
// filename 只由导出时间拼装（服务层 BackupFilename），不含用户输入，
// 因此这里直接拼接不会引入响应头注入；备份含用户邮箱与全部战队关系，
// 不进任何缓存，也不让代理留存。
func writeBackupDownload(c *gin.Context, payload any, exportedAt time.Time) {
	header := c.Writer.Header()
	header.Set("Cache-Control", "no-store")
	header.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`,
		service.BackupFilename(exportedAt)))
	c.JSON(http.StatusOK, payload)
}

// restoreInput 是 POST /api/admin/restore 的入参。
//
// data 用 json.RawMessage 而不是解成结构体：handler 不该知道十四张表的形状，
// 表名白名单 / 缺 id / 版本这些校验全部在服务层；handler 只负责把字节转交，
// 这样「新增一张表」不需要同时改 handler 的 DTO。
//
// 注意：data 是一个完整的备份对象（与 GET /api/admin/backup 的响应体同构），
// 不是 {tables: ...} 的再包一层 —— 让「导出的那份文件」可以直接被贴回来。
// 服务层另外兼容「整包 {data: ...} 被贴回来」（见 service.unwrapBackupEnvelope）。
type restoreInput struct {
	Mode string          `json:"mode"`
	Data json.RawMessage `json:"data"`
	// DryRun 是恢复的试运行：只返回每张表的差异，不写库、不发通知、不写审计。
	DryRun bool `json:"dryRun"`
}

// restore 从备份合并恢复：POST /api/admin/restore → {inserted, skipped, note}
//
// 恢复现在会写回用户原来的密码哈希（v2 备份）：backup.restore 这一格权限
// 等于「能替换任意账号的登录凭据」—— 它与「批量删用户」同级，不是普通 staff 动作。
// 旧备份（v1，没有哈希）仍会给新建账号生成随机密码，note 里会说明。
//
// dryRun=true 时只回 {differences}（见 service.PreviewRestoreBackup）：
// 运营先在预览里看「会补几条、跳过几条」，确认后再真正恢复。
// dryRun 不写审计：审计本身也是一次数据库写入，写了就违背「不写库」的承诺。
//
// 回 200 + 逐表计数（而不是 204）：恢复最需要确认的就是「每张表补了几条、跳过几条」，
// 运营据此判断「是不是真的少了一批报名」；note 只在旧备份（没有 passwordHash）
// 里出现，提示那批账号需由管理员在后台逐个重置后才能登录。
//
// 请求体上限：恢复是唯一允许超过 1 MB 的 JSON 接口（见 service.MaxRestoreJSONBytes）。
// 全局 bodyLimit 目前对所有 JSON 统一 1 MB，接线时需要在那一层对
// /api/admin/restore 单独放行到 20 MB，否则这条接口在 1 MB 就会被 413 挡掉。
func (h *backupHandler) restore(c *gin.Context) {
	actor := currentUser(c)
	// 恢复是唯一能写穿整库的后台动作（还会给用户发通知 / 写审计）：
	// 先过 backup.restore 闸门，再解析最多 20 MB 的 body ——
	// 没权限的人不该先让服务器把 20 MB 缓冲进内存再来拒绝。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermBackupRestore); err != nil {
		respondError(c, err)
		return
	}
	var in restoreInput
	if !bindJSON(c, &in) {
		return
	}

	if in.DryRun {
		preview, err := h.svc.PreviewRestoreBackup(actor, in.Mode, in.Data)
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, preview)
		return
	}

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
// 逐表明细不进 detail：detail 有 500 字上限，十四张表的名目会把这条审计撑爆，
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

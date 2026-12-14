package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// settingsHandler 是站点设置的读口 + 写口。
//
//   - GET /api/admin/settings：要 settings.manage（后台设置页）；
//   - PATCH /api/admin/settings：备份开关 / 保留天数，同一格权限。
//
// 为什么不并进 adminHandler：设置是一组独立演化的键（以后可能有 SMTP、
// 第三方对接），单独一个类型让路由那段读起来最清楚。
type settingsHandler struct {
	svc *service.Service
}

// admin 读后台设置：GET /api/admin/settings → {backupDaily, backupKeep}
func (h *settingsHandler) admin(c *gin.Context) {
	out, err := h.svc.AdminSettings(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

// settingsUpdateInput 是 PATCH /api/admin/settings 的入参。
//
// 两个字段都用指针：「没传」和「传了零值」必须能区分开 ——
// 没传 backupDaily 表示不动开关，传 false 才是「关掉每日备份」。
type settingsUpdateInput struct {
	BackupDaily *bool `json:"backupDaily"`
	BackupKeep  *int  `json:"backupKeep"`
}

// update 保存站点设置：PATCH /api/admin/settings → {backupDaily, backupKeep}
//
// 回包是「保存后的完整设置」而不是 204：
// 前端保存完要立刻重绘（保留天数可能被服务端归一过），
// 回 204 会让它再发一次 GET，而两次请求之间还可能被别人改掉。
//
// 权限（settings.manage）、天数校验、审计都在服务层：
// handler 只做「JSON 形状 → SettingsInput」的翻译。
func (h *settingsHandler) update(c *gin.Context) {
	var in settingsUpdateInput
	if !bindJSON(c, &in) {
		return
	}
	out, err := h.svc.UpdateSettings(currentUser(c), service.SettingsInput{
		BackupDaily: in.BackupDaily,
		BackupKeep:  in.BackupKeep,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}
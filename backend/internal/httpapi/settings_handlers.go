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

// ---- 回灌七：settings public（皮肤引导投影） ----

// public 读公开设置：GET /api/public/settings → {evoDomains, evoLock}
//
// 显式 no-store：evoLock 是「现在能不能进 EVO」的开关，
// 前端在后台点完「锁定」再刷新前台页面时必须立刻看到新值；
// 让浏览器 / 中间代理按启发式缓存几秒，会造成「后台已经锁了、前台还能进」的错觉。
//
// 回包里只有这两个键：公开接口是白名单投影，任何密钥都不会出现在这里。
func (h *settingsHandler) public(c *gin.Context) {
	out, err := h.svc.PublicSettings()
	if err != nil {
		respondError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	respondOK(c, http.StatusOK, out)
}

// ---- 回灌十：设计设置（主题面） ----

// theme 读设计设置：GET /api/admin/settings/theme → {defaultSkin, disabledSkins, evoDomains, evoLock}
//
// 闸门是 theme.manage 而不是 settings.manage：备份与主题分开授权——
// 矩阵里可以只给超管「换皮」而不给「站点设置」，反之亦然。
func (h *settingsHandler) theme(c *gin.Context) {
	out, err := h.svc.ThemeSettings(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

// themeSettingsInput 是 PATCH /api/admin/settings/theme 的入参。
// 全指针：没传 = 不动，传了零值才是真改（与备份面同一套语义）。
type themeSettingsInput struct {
	DefaultSkin   *string   `json:"defaultSkin"`
	DisabledSkins *[]string `json:"disabledSkins"`
	EVODomains    *[]string `json:"evoDomains"`
	EVOLock       *bool     `json:"evoLock"`
}

// updateTheme 保存设计设置：PATCH /api/admin/settings/theme。
//
// 回包是保存后的完整视图：前端保存完立刻重绘，不再补一次 GET。
// 校验（皮肤白名单 / 屏蔽子集 / 默认主题不自屏蔽 / 域名格式）全在服务层。
func (h *settingsHandler) updateTheme(c *gin.Context) {
	var in themeSettingsInput
	if !bindJSON(c, &in) {
		return
	}
	out, err := h.svc.UpdateThemeSettings(currentUser(c), service.ThemeSettingsInput{
		DefaultSkin:   in.DefaultSkin,
		DisabledSkins: in.DisabledSkins,
		EVODomains:    in.EVODomains,
		EVOLock:       in.EVOLock,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

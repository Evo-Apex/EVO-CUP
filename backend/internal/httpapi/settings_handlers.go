package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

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

// siteRead 是 /site 别名组的读口：别名是开给只拿 theme.manage 的合作方 / 主播的
// （见 router 注释），写口 update 本来就在 handler 里按字段判权（主题字段看
// theme.manage、备份字段看 settings.manage）。读口若只认 settings.manage，
// 被授了 theme 的合作方写得了却读不到现值——半残。读口跟写口同口径：
// 有 settings.manage 回备份设置，只有 theme 回设计设置。
func (h *settingsHandler) siteRead(c *gin.Context) {
	user := currentUser(c)
	perms := h.svc.PermissionsForUser(user)
	if !perms[service.PermSettingsManage] && perms[service.PermThemeManage] {
		out, err := h.svc.ThemeSettings(user)
		if err != nil {
			respondError(c, err)
			return
		}
		respondOK(c, http.StatusOK, out)
		return
	}
	h.admin(c)
}

// domainListInput 让 evoDomains 同时接受 JSON 数组与逗号分隔字符串。
//
// 为什么要兼容两种：这是唯一一个「多值」设置 —— 后台既可能用 chip 输入
// （数组），也可能用一行输入框（字符串）；两种都收，前端换控件不需要改接口。
// 空字符串按「清空列表」处理（[]），而不是按「没传」处理（nil）。
type domainListInput []string

func (d *domainListInput) UnmarshalJSON(raw []byte) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		*d = nil
		return nil
	}
	var list []string
	if err := json.Unmarshal(trimmed, &list); err == nil {
		*d = list
		return nil
	}
	var single string
	if err := json.Unmarshal(trimmed, &single); err != nil {
		return fmt.Errorf("evoDomains 只能是字符串数组或逗号分隔的字符串")
	}
	if strings.TrimSpace(single) == "" {
		*d = []string{}
		return nil
	}
	*d = strings.Split(single, ",")
	return nil
}

// settingsUpdateInput 是 PATCH /api/admin/settings 的入参。
//
// 两组字段都用指针 / 可空类型：「没传」和「传了零值」必须能区分开。
// 两组字段的权限不同：EVO 要 theme.manage，备份要 settings.manage。
type settingsUpdateInput struct {
	EVODomains  *domainListInput `json:"evoDomains"`
	EVOLock     *bool            `json:"evoLock"`
	BackupDaily *bool            `json:"backupDaily"`
	BackupKeep  *int             `json:"backupKeep"`
	// CasualVoteThreshold 是娱乐赛投票办赛线（波 P10），权限 casualVotes.manage。
	CasualVoteThreshold *int `json:"casualVoteThreshold"`
}

// update 保存站点设置：PATCH /api/admin/settings → {evoDomains, evoLock, backupDaily, backupKeep}
//
// 回包是「保存后的完整设置」而不是 204：前端保存完立刻重绘两张卡。
// 权限（EVO 要 theme.manage、备份要 settings.manage）、域名 / 天数校验、审计全在服务层。
func (h *settingsHandler) update(c *gin.Context) {
	var in settingsUpdateInput
	if !bindJSON(c, &in) {
		return
	}
	input := service.SettingsInput{
		EVOLock:             in.EVOLock,
		BackupDaily:         in.BackupDaily,
		BackupKeep:          in.BackupKeep,
		CasualVoteThreshold: in.CasualVoteThreshold,
	}
	if in.EVODomains != nil {
		list := []string(*in.EVODomains)
		input.EVODomains = &list
	}
	out, err := h.svc.UpdateSettings(currentUser(c), input)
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
	DefaultSkin   *string              `json:"defaultSkin"`
	DisabledSkins *[]string            `json:"disabledSkins"`
	EVODomains    *[]string            `json:"evoDomains"`
	EVOLock       *bool                `json:"evoLock"`
	RoleAccess    *map[string][]string `json:"roleAccess"`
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
		RoleAccess:    in.RoleAccess,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

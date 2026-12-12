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

// settingsHandler 是站点设置的两个读口 + 一个写口。
//
// 三个接口读的是同一份数据（EVO 域名 / 锁定 + 自动备份开关 / 保留天数），
// 差别只在级别人：
//   - GET /api/public/settings 未登录可读（前台「EVO 入口」靠它显隐），
//     只回 evoDomains / evoLock；
//   - GET /api/admin/settings 要 theme.manage（后台设置页，含备份的只读值）；
//   - PATCH /api/admin/settings：EVO 字段要 theme.manage，备份字段要
//     settings.manage（默认只有 admin）。
//
// 为什么不并进 adminHandler：公开读接口和后台写接口混在一个类型里，
// 路由那段就会读成「admin.settings 同时也服务匿名访问」，接线时最容易挂错中间件。
type settingsHandler struct {
	svc *service.Service
}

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

// admin 读后台设置：GET /api/admin/settings → {evoDomains, evoLock, backupDaily, backupKeep}
//
// 比公开接口多两个备份字段：后台页要把当前的「每日备份开关 / 保留天数」
// 填进表单；公开接口对匿名开放，绝不透出备份配置。
// 读口只要 theme.manage：前端把备份卡按「读得到、改不了」处理。
func (h *settingsHandler) admin(c *gin.Context) {
	out, err := h.svc.AdminSettings(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

// domainListInput 让 evoDomains 同时接受 JSON 数组与逗号分隔字符串。
//
// 为什么要兼容两种：这是唯一一个「多值」设置 —— 后台既可能用 chip 输入
// （数组），也可能用一行输入框（字符串）；两种都收，前端换控件不需要改接口。
// 空字符串按「清空列表」处理（[]），而不是按「没传」处理（nil）：
// 运营把输入框删空再保存，语义就是「一个域名都不留」。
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
// 两组字段都用指针 / 可空类型：「没传」和「传了零值」必须能区分开 ——
// 没传 evoDomains 表示不改域名，传 [] 表示清空；
// 没传 evoLock 表示不动开关，传 false 才是「解锁」；
// 备份开关同理：没传表示不动，传 false 才是「关掉每日备份」。
//
// 两组字段的权限不同：EVO 要 theme.manage，备份要 settings.manage；
// 一次 PATCH 可以只带其中一组（见 service.UpdateSettings）。
type settingsUpdateInput struct {
	EVODomains  *domainListInput `json:"evoDomains"`
	EVOLock     *bool            `json:"evoLock"`
	BackupDaily *bool            `json:"backupDaily"`
	BackupKeep  *int             `json:"backupKeep"`
}

// update 保存站点设置：PATCH /api/admin/settings → {evoDomains, evoLock, backupDaily, backupKeep}
//
// 回包是「保存后的完整设置」而不是 204：
// 前端保存完要立刻重绘两张卡（域名可能被去空白 / 去重 / 小写化过，
// 备份保留天数也可能被服务端归一），回 204 会让它再发一次 GET，
// 而两次请求之间还可能被别人改掉。
//
// 权限（EVO 要 theme.manage、备份要 settings.manage）、域名 / 天数校验、审计
// 都在服务层：handler 只做「JSON 形状 → SettingsInput」的翻译，
// 内部脚本直接调 UpdateSettings 时走的是同一套规则。
func (h *settingsHandler) update(c *gin.Context) {
	var in settingsUpdateInput
	if !bindJSON(c, &in) {
		return
	}
	input := service.SettingsInput{
		EVOLock:     in.EVOLock,
		BackupDaily: in.BackupDaily,
		BackupKeep:  in.BackupKeep,
	}
	if in.EVODomains != nil {
		input.EVODomains = []string(*in.EVODomains)
	}
	out, err := h.svc.UpdateSettings(currentUser(c), input)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, out)
}

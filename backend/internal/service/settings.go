package service

import (
	"fmt"
	"strconv"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"strings"
	"unicode/utf8"
)

// 本文件是「站点设置」的读写口：每日自动备份的开关与保留天数
// （键的定义与备份执行本体在 backup.go）。
//
// 为什么用键值表（model.Setting）而不是给站点设置单开一张宽表：
// 站点级配置是「一个开关 + 一个天数」的碎配置，宽表每加一项都要迁移；
// 键值表里只放「确实被读过 / 写过的键」，缺键就是默认值，
// 升级新增配置时不会出现「旧库少一列 → 读设置直接报错」。
//
// 设置表以后可能放第三方密钥（SMTP、支付这类），所以投影是白名单，
// 而不是「把整张表发给前端」。

// AdminSettingsView 是后台设置页的响应。
//
// BackupDaily / BackupKeep 永远带上（false / 7 是默认值）：
// 后台页要把「关闭」「保留 7 天」直接渲染出来，缺键会让那一格显示空白。
type AdminSettingsView struct {
	BackupDaily bool `json:"backupDaily"`
	BackupKeep  int  `json:"backupKeep"`
}

// SettingsInput 是 UpdateSettings 的入参。
//
// 两个字段都用指针：「没传」和「传了零值」必须能区分开 ——
// 没传 backupDaily 表示不动开关，传 false 才是「关掉每日备份」。
type SettingsInput struct {
	BackupDaily *bool
	BackupKeep  *int
}

// AdminSettings 读取后台设置（要 settings.manage）。
func (s *Service) AdminSettings(actor *model.User) (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if err := s.RequirePermissionForUser(actor, PermSettingsManage); err != nil {
		return empty, err
	}
	return s.adminSettings()
}

// adminSettings 读出备份两个键（不含权限闸门，供 AdminSettings 与 UpdateSettings 复用）。
func (s *Service) adminSettings() (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if s == nil || s.DB == nil {
		return empty, databaseUnavailable()
	}
	var rows []model.Setting
	if err := s.DB.Where("key IN ?", []string{SettingBackupDaily, SettingBackupKeep}).
		Find(&rows).Error; err != nil {
		return empty, ErrFromDB(err, "读取站点设置失败")
	}
	return adminSettingsFromRows(rows), nil
}

// UpdateSettings 更新站点设置（要 settings.manage）。
//
// 校验顺序有意是「空输入 → 权限 → 保留天数 → 数据库」：
// 参数格式错误不该依赖数据库是否可用，否则单测里永远测不到 400；
// 而数据库不可用也不该在「角色不合法」之前报出来。
//
// backupDaily 缺省不改：PATCH 的语义是「只改我传的字段」，
// 用零值 false 覆盖会把「只想改保留天数」的一次保存顺手把备份关掉。
func (s *Service) UpdateSettings(actor *model.User, in SettingsInput) (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if in.BackupDaily == nil && in.BackupKeep == nil {
		return empty, BadRequest("没有要更新的设置")
	}
	if err := s.RequirePermissionForUser(actor, PermSettingsManage); err != nil {
		return empty, err
	}

	keep := 0
	if in.BackupKeep != nil {
		normalized, err := normalizeBackupKeep(*in.BackupKeep)
		if err != nil {
			return empty, err
		}
		keep = normalized
	}
	if s.DB == nil {
		return empty, databaseUnavailable()
	}

	current, err := s.adminSettings()
	if err != nil {
		return empty, err
	}

	now := time.Now().UTC()
	rows := make([]*model.Setting, 0, 2)
	if in.BackupDaily != nil {
		current.BackupDaily = *in.BackupDaily
		rows = append(rows, &model.Setting{
			Key:       SettingBackupDaily,
			Value:     strconv.FormatBool(*in.BackupDaily),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}
	if in.BackupKeep != nil {
		current.BackupKeep = keep
		rows = append(rows, &model.Setting{
			Key:       SettingBackupKeep,
			Value:     strconv.Itoa(keep),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}

	// 本次请求的几条键在同一个事务里写：开关与保留天数是「同一次保存」，
	// 只成功一条会让后台显示一个需要人工排查的半状态。
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		for _, row := range rows {
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "key"}},
				DoUpdates: clause.AssignmentColumns([]string{"value", "updated_by", "updated_at"}),
			}).Create(row).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return empty, ErrFromDB(err, "保存站点设置失败")
	}

	// 写审计：改的是「站点级设置」，事后必须能回答「谁把备份策略改成了什么」。
	s.RecordAudit(actor, "settings.update", "setting", "", describeSettings(current))
	return current, nil
}

// adminSettingsFromRows 把设置行投影成后台视图（纯函数）。
//
// 备份键缺省时回 false / 7（与 tick 的默认语义一致）：
// 首次部署库里一行都没有，后台页要直接显示「关闭 / 保留 7 天」，
// 而不是让前端自己猜一个默认值。
func adminSettingsFromRows(rows []model.Setting) AdminSettingsView {
	out := AdminSettingsView{BackupKeep: backupKeepDefault}
	for _, row := range rows {
		switch row.Key {
		case SettingBackupDaily:
			out.BackupDaily = parseBackupDaily(row.Value)
		case SettingBackupKeep:
			out.BackupKeep = parseBackupKeep(row.Value)
		}
	}
	return out
}

// describeSettings 把一次设置更新写成一句人话（审计 detail）。
func describeSettings(settings AdminSettingsView) string {
	daily := "关闭"
	if settings.BackupDaily {
		daily = "开启"
	}
	return fmt.Sprintf("更新站点设置：自动备份%s，保留 %d 天", daily, settings.BackupKeep)
}

// ---- 回灌九：PublicSettings ----

// PublicSettings 读取公开设置（未登录也允许）。
//
// 只查两个键，且缺键 = 默认值：首次部署时库里一行都没有，
// 这里必须回 {evoDomains: [], evoLock: false}，而不是 404 或 500。
//
// 读路径是「尽力解析」：库里被手工改脏的域名直接跳过，
// 不能让一个手写错的行把公开接口变成 500 —— 那会连带前台首页一起挂。
func (s *Service) PublicSettings() (PublicSettings, error) {
	if s == nil || s.DB == nil {
		return PublicSettings{EVODomains: []string{}}, databaseUnavailable()
	}
	var rows []model.Setting
	if err := s.DB.Where("key IN ?", []string{SettingEVODomains, SettingEVOLock, SettingThemeDefaultSkin, SettingThemeDisabledSkins}).
		Find(&rows).Error; err != nil {
		return PublicSettings{EVODomains: []string{}}, ErrFromDB(err, "读取站点设置失败")
	}
	return settingsFromRows(rows), nil
}

// ---- 回灌九b：PublicSettings 支撑 ----

// PublicSettings 是公开设置投影：只有 EVO 域名与锁定开关。
//
// 字段名与前端契约一致（evoDomains / evoLock）：这是后台设置页与
// 前台「EVO 入口」共用的同一份形状，两处各拍一套字段名迟早会对不上。
//
// 备份开关 / 保留天数不在这里：公开接口对匿名访问开放，
// 自动备份属于后台运维配置，只该出现在 AdminSettingsView。
type PublicSettings struct {
	EVODomains []string `json:"evoDomains"`
	EVOLock    bool     `json:"evoLock"`
	// DefaultSkin 是首访用户的默认皮肤（空串 = 未设置，前端回落 evo）。
	DefaultSkin string `json:"defaultSkin"`
	// DisabledSkins 是被后台屏蔽的皮肤：切换器里不再出现，已选中的会被换走。
	DisabledSkins []string `json:"disabledSkins"`
}

const (
	// SettingEVODomains 是 EVO 域名白名单（逗号分隔，支持 *. 通配前缀）。
	SettingEVODomains = "evo.domains"
	// SettingEVOLock 是 EVO 锁定开关（"true" / "false"）。
	SettingEVOLock = "evo.lock"

	// SettingThemeDefaultSkin 是首访默认皮肤键（apex / ember / evo，空 = 未设置）。
	SettingThemeDefaultSkin = "theme.defaultSkin"
	// SettingThemeDisabledSkins 是被屏蔽的皮肤键（逗号分隔子集）。
	SettingThemeDisabledSkins = "theme.disabledSkins"

	// evoDomainMaxCount 是域名列表上限。
	//
	// 为什么是 50：EVO 侧是按域名反查站点配置的，几十条已经覆盖
	// 「主域名 + 各赛事子域名」的实际规模；再往上加，运营也维护不动。
	evoDomainMaxCount = 50
	// evoDomainMaxLen 是单个域名的字符上限（与 DNS 全名上限同量级）。
	evoDomainMaxLen = 120
)

// settingsFromRows 把设置行投影成公开视图。
//
// 只认白名单里的两个键（switch 而不是「遍历整张表」）：
// 设置表以后可能放第三方密钥，公共接口不能因为「多了一行」开始漏数据。
// 备份开关 / 保留天数有意不认：它们只属于后台视图（AdminSettingsView）。
func settingsFromRows(rows []model.Setting) PublicSettings {
	out := PublicSettings{
		EVODomains:    []string{},
		DisabledSkins: []string{},
	}
	for _, row := range rows {
		switch row.Key {
		case SettingEVODomains:
			out.EVODomains = parseEVODomains(row.Value)
		case SettingEVOLock:
			out.EVOLock = parseEVOLock(row.Value)
		case SettingThemeDefaultSkin:
			out.DefaultSkin = strings.TrimSpace(row.Value)
		case SettingThemeDisabledSkins:
			out.DisabledSkins = parseSkinList(row.Value)
		}
	}
	return out
}

// adminSettingsFromRows 把设置行投影成后台视图：公开块 + 自动备份配置（纯函数）。
//
// 备份键缺省时回 false / 7（与 tick 的默认语义一致）：
// 首次部署库里一行都没有，后台页要直接显示「关闭 / 保留 7 天」，
// 而不是让前端自己猜一个默认值。

// ---- fixup: parseEVODomains ----

func parseEVODomains(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	seen := make(map[string]bool, len(parts))
	for _, part := range parts {
		domain := strings.ToLower(strings.TrimSpace(part))
		if domain == "" || !isValidEVODomain(domain) || utf8.RuneCountInString(domain) > evoDomainMaxLen {
			continue
		}
		if seen[domain] {
			continue
		}
		seen[domain] = true
		out = append(out, domain)
		if len(out) >= evoDomainMaxCount {
			break
		}
	}
	return out
}

// parseEVOLock 解析锁定开关。
//
// 容忍 "TRUE" / "1" / "t"（strconv.ParseBool 的语法）：
// 运维手工 update 一行时经常写成大写；
// 空串与不确定的脏值一律按 false（不锁）处理，避免把公开设置读成 500。

// ---- fixup: parseEVOLock ----

func parseEVOLock(raw string) bool {
	locked, err := strconv.ParseBool(strings.TrimSpace(raw))
	return err == nil && locked
}

// describeSettings 把一次设置更新写成一句人话（审计 detail）。
//
// 不把 50 个域名全塞进 detail：auditDetailMax 是 500 字符，
// 一条 50 项的域名列表会把「锁定开关 / 备份策略」这些真正要看的信息挤掉；
// 前 5 个 + 总数已经足够让运营认出「这是哪一次改动」。
//
// 备份开关与保留天数总是写进去：一次 PATCH 可能只改备份（EVO 那半句
// 显示的是「没动过的当前值」），审计里必须能看出这次到底改了哪一半。

// ---- fixup: isValidEVODomain ----

func isValidEVODomain(domain string) bool {
	host := domain
	if strings.HasPrefix(host, "*.") {
		host = host[2:]
		if host == "" {
			// "*." 通配符后面必须有域名，否则就是一个匹配一切的规则。
			return false
		}
	}
	if host == "" {
		return false
	}
	for _, r := range host {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= '0' && r <= '9':
		case r == '.', r == '-':
		default:
			return false
		}
	}
	return true
}

// parseEVODomains 是「读」路径的域名解析：逗号分隔 → 去空、去重、跳过脏项。
//
// 为什么不能复用 normalizeEVODomains：写路径遇到一个非法项要整批 400，
// 读路径不能因为库里有两条手写错的脏数据就把公开设置整个 500 ——
// 读要「能用多少用多少」，写要「要么全对要么全不改」。

// ---- 回灌十：设计设置（主题面） ----

// ThemeSettingsView 是「设计设置」的读写投影：主题三件 + EVO 分站两件。
//
// 主题与 EVO 域名放同一个视图：后台「设计设置」一页管完门面，
// 公开接口只投影 DefaultSkin / DisabledSkins 两个前台要用的键。
type ThemeSettingsView struct {
	DefaultSkin   string   `json:"defaultSkin"`
	DisabledSkins []string `json:"disabledSkins"`
	EVODomains    []string `json:"evoDomains"`
	EVOLock       bool     `json:"evoLock"`
}

// ThemeSettingsInput 是 UpdateThemeSettings 的入参。
// 全指针语义与 SettingsInput 一致：没传 = 不动，传了零值才是真改。
type ThemeSettingsInput struct {
	DefaultSkin   *string
	DisabledSkins *[]string
	EVODomains    *[]string
	EVOLock       *bool
}

// themeSkins 是皮肤白名单：与前端 preferences.ts 的 ALL_SKINS 同一份口径。
var themeSkins = []string{"apex", "ember", "evo"}

// ThemeSettings 读设计设置（要 theme.manage）。
func (s *Service) ThemeSettings(actor *model.User) (ThemeSettingsView, error) {
	empty := ThemeSettingsView{DisabledSkins: []string{}, EVODomains: []string{}}
	if err := s.RequirePermissionForUser(actor, PermThemeManage); err != nil {
		return empty, err
	}
	return s.themeSettings()
}

// themeSettings 是 ThemeSettings 的无闸门版（供写路径复用）。
func (s *Service) themeSettings() (ThemeSettingsView, error) {
	empty := ThemeSettingsView{DisabledSkins: []string{}, EVODomains: []string{}}
	if s == nil || s.DB == nil {
		return empty, databaseUnavailable()
	}
	var rows []model.Setting
	if err := s.DB.Where("key IN ?", []string{
		SettingEVODomains, SettingEVOLock, SettingThemeDefaultSkin, SettingThemeDisabledSkins,
	}).Find(&rows).Error; err != nil {
		return empty, ErrFromDB(err, "读取设计设置失败")
	}
	pub := settingsFromRows(rows)
	return ThemeSettingsView{
		DefaultSkin:   pub.DefaultSkin,
		DisabledSkins: pub.DisabledSkins,
		EVODomains:    pub.EVODomains,
		EVOLock:       pub.EVOLock,
	}, nil
}

// UpdateThemeSettings 保存设计设置（要 theme.manage）。
//
// 校验顺序：空输入 → 权限 → 各字段格式 → 库。写路径「要么全对要么全不改」：
// 屏蔽列表里出现默认主题属于自相矛盾，整笔 400，不做静默取舍。
func (s *Service) UpdateThemeSettings(actor *model.User, in ThemeSettingsInput) (ThemeSettingsView, error) {
	empty := ThemeSettingsView{DisabledSkins: []string{}, EVODomains: []string{}}
	if in.DefaultSkin == nil && in.DisabledSkins == nil && in.EVODomains == nil && in.EVOLock == nil {
		return empty, BadRequest("没有要更新的设计设置")
	}
	if err := s.RequirePermissionForUser(actor, PermThemeManage); err != nil {
		return empty, err
	}

	current, err := s.themeSettings()
	if err != nil {
		return empty, err
	}

	now := time.Now().UTC()
	rows := make([]*model.Setting, 0, 4)
	detail := make([]string, 0, 4)

	if in.DefaultSkin != nil {
		skin := strings.ToLower(strings.TrimSpace(*in.DefaultSkin))
		if !isThemeSkin(skin) {
			return empty, BadRequest("默认主题必须是 apex / ember / evo 之一")
		}
		current.DefaultSkin = skin
		rows = append(rows, &model.Setting{Key: SettingThemeDefaultSkin, Value: skin, UpdatedBy: actor.ID, UpdatedAt: now})
		detail = append(detail, "defaultSkin="+skin)
	}
	if in.DisabledSkins != nil {
		list, err2 := normalizeThemeSkinList(*in.DisabledSkins)
		if err2 != nil {
			return empty, err2
		}
		for _, sk := range list {
			if sk == current.DefaultSkin && current.DefaultSkin != "" {
				return empty, BadRequest("默认主题 %s 不能同时被屏蔽", sk)
			}
		}
		current.DisabledSkins = list
		rows = append(rows, &model.Setting{Key: SettingThemeDisabledSkins, Value: strings.Join(list, ","), UpdatedBy: actor.ID, UpdatedAt: now})
		detail = append(detail, "disabledSkins=["+strings.Join(list, ",")+"]")
	}
	if in.EVODomains != nil {
		list := make([]string, 0, len(*in.EVODomains))
		for _, raw := range *in.EVODomains {
			domain := strings.ToLower(strings.TrimSpace(raw))
			if domain == "" {
				continue
			}
			if len(domain) > evoDomainMaxLen || !isValidEVODomain(domain) {
				return empty, BadRequest("EVO 域名格式不合法：%s", domain)
			}
			if len(list) >= evoDomainMaxCount {
				return empty, BadRequest("EVO 域名最多 %d 条", evoDomainMaxCount)
			}
			list = append(list, domain)
		}
		current.EVODomains = list
		rows = append(rows, &model.Setting{Key: SettingEVODomains, Value: strings.Join(list, ","), UpdatedBy: actor.ID, UpdatedAt: now})
		detail = append(detail, "evoDomains=["+strings.Join(list, ",")+"]")
	}
	if in.EVOLock != nil {
		current.EVOLock = *in.EVOLock
		rows = append(rows, &model.Setting{Key: SettingEVOLock, Value: strconv.FormatBool(*in.EVOLock), UpdatedBy: actor.ID, UpdatedAt: now})
		detail = append(detail, "evoLock="+strconv.FormatBool(*in.EVOLock))
	}

	if s.DB == nil {
		return empty, databaseUnavailable()
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		for _, row := range rows {
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "key"}},
				DoUpdates: clause.AssignmentColumns([]string{"value", "updated_by", "updated_at"}),
			}).Create(row).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return empty, ErrFromDB(err, "保存设计设置失败")
	}

	s.RecordAudit(actor, "settings.theme", "setting", "", strings.Join(detail, " "))
	return current, nil
}

// isThemeSkin 是皮肤白名单判定。
func isThemeSkin(value string) bool {
	for _, sk := range themeSkins {
		if sk == value {
			return true
		}
	}
	return false
}

// normalizeThemeSkinList 把屏蔽列表归一：去空、去重、白名单外整批 400。
func normalizeThemeSkinList(raw []string) ([]string, error) {
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		sk := strings.ToLower(strings.TrimSpace(item))
		if sk == "" {
			continue
		}
		if !isThemeSkin(sk) {
			return nil, BadRequest("未知主题：%s", sk)
		}
		if seen[sk] {
			continue
		}
		seen[sk] = true
		out = append(out, sk)
	}
	return out, nil
}

// parseSkinList 是读路径的屏蔽列表解析：逗号 / 空白分隔，脏项跳过不炸。
func parseSkinList(value string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, item := range strings.FieldsFunc(value, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n'
	}) {
		sk := strings.ToLower(strings.TrimSpace(item))
		if sk == "" || !isThemeSkin(sk) || seen[sk] {
			continue
		}
		seen[sk] = true
		out = append(out, sk)
	}
	return out
}

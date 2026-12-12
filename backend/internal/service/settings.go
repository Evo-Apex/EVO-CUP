package service

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「站点设置」的读写口：EVO 域名列表 / EVO 锁定开关，
// 以及每日自动备份的开关与保留天数（备份的执行在 backup.go）。
//
// 为什么用键值表（model.Setting）而不是给站点设置单开一张宽表：
// 站点级配置是「一个开关 + 一条列表」的碎配置，宽表每加一项都要迁移；
// 键值表里只放「确实被读过 / 写过的键」，缺键就是默认值，
// 升级新增配置时不会出现「旧库少一列 → 读设置直接报错」。
//
// 两组设置的权限不同：EVO 域名 / 锁定是外观（theme.manage），
// 自动备份是通用运维设置（settings.manage）—— 换肤的运营不必能
// 打开「每天往卷里写整库快照」，管备份的人也不必能改玩家从哪进来。
//
// 公开边界：只有 PublicSettings 里的两个键会透出到 /api/public/settings。
// 备份开关 / 保留天数只在 AdminSettingsView 里，公开接口看不到。
// 设置表以后可能放第三方密钥（SMTP、支付、EVO 对接 token），
// 所以两处投影都是白名单，而不是「把整张表发给前端」。

const (
	// SettingEVODomains 是 EVO 域名白名单（逗号分隔，支持 *. 通配前缀）。
	SettingEVODomains = "evo.domains"
	// SettingEVOLock 是 EVO 锁定开关（"true" / "false"）。
	SettingEVOLock = "evo.lock"

	// evoDomainMaxCount 是域名列表上限。
	//
	// 为什么是 50：EVO 侧是按域名反查站点配置的，几十条已经覆盖
	// 「主域名 + 各赛事子域名」的实际规模；再往上加，运营也维护不动。
	evoDomainMaxCount = 50
	// evoDomainMaxLen 是单个域名的字符上限（与 DNS 全名上限同量级）。
	evoDomainMaxLen = 120
)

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
}

// AdminSettingsView 是后台设置页的完整响应：公开投影 + 自动备份配置。
//
// 为什么不再复用 PublicSettings：公开接口（/api/public/settings）与后台
// 读的是同一个函数时，给后台加两个字段就等于把备份开关也发给匿名用户；
// 用嵌一个公开块的方式，公开 / 后台两个形状的差异一眼可见。
//
// backupDaily / backupKeep 永远带上（false / 7 是默认值）：
// 后台页要把「关闭」「保留 7 天」直接渲染出来，缺键会让那一格显示空白。
type AdminSettingsView struct {
	PublicSettings
	BackupDaily bool `json:"backupDaily"`
	BackupKeep  int  `json:"backupKeep"`
}

// SettingsInput 是 UpdateSettings 的入参。
//
// EVODomains 用 nil 表示「这次不改」，非 nil（含空切片）表示「整体替换」：
//   - nil → 不碰库里那条键；
//   - [] → 清空列表（前端点「清空」要能表达出来）。
//
// 用切片而不是「再加一个 bool 开关」：三个字段（值 + 是否修改）
// 会让每个调用点都要记得同时传，漏一个就把「清空」变成「不改」。
//
// EVOLock 用指针同理：false 是有意义的取值，值语义下「没传」和
// 「传了 false」在 Go 里长得一模一样，一次漏字段就会把锁定悄悄关掉。
//
// BackupDaily / BackupKeep 同样用指针：自动备份默认就是 false，
// 值语义下「没传」和「传了 false」无法区分；nil 表示这次不动它。
// 两组字段的权限不同：EVO 要 theme.manage、备份要 settings.manage，
// 一次 PATCH 可以只带其中一组。
type SettingsInput struct {
	EVODomains  []string
	EVOLock     *bool
	BackupDaily *bool
	BackupKeep  *int
}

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
	if err := s.DB.Where("key IN ?", []string{SettingEVODomains, SettingEVOLock}).
		Find(&rows).Error; err != nil {
		return PublicSettings{EVODomains: []string{}}, ErrFromDB(err, "读取站点设置失败")
	}
	return settingsFromRows(rows), nil
}

// AdminSettings 读取后台设置（要 theme.manage）。
//
// 形状是公开投影 + 备份配置：后台设置页要在同一张表单里渲染
//   - EVO 域名 / 锁定（theme.manage 管写）；
//   - 自动备份开关 / 保留天数（settings.manage 管写）。
//
// 读口只要求 theme.manage：能看「EVO 入口配了哪些域名」的人，
// 与能改它的人应当是同一批外观运营；没有 settings.manage 的人
// 仍能看到备份开关的当前值（只读），而不是整页 403。
//
// 公开页 / 公开接口仍只走 PublicSettings：备份配置只出现在这里。
func (s *Service) AdminSettings(actor *model.User) (AdminSettingsView, error) {
	empty := AdminSettingsView{
		PublicSettings: PublicSettings{EVODomains: []string{}},
		BackupKeep:     backupKeepDefault,
	}
	if err := s.RequirePermission(roleString(actor), PermThemeManage); err != nil {
		return empty, err
	}
	return s.adminSettings()
}

// adminSettings 读出后台设置的四个键（不含权限闸门，供 AdminSettings 与 UpdateSettings 复用）。
//
// 四个键一次 IN 查完：后台设置页只发一轮请求，拆成「域名一次、备份一次」
// 会让两张卡各自 loading、各自 403，还会读到两个不同时刻的快照。
func (s *Service) adminSettings() (AdminSettingsView, error) {
	empty := AdminSettingsView{
		PublicSettings: PublicSettings{EVODomains: []string{}},
		BackupKeep:     backupKeepDefault,
	}
	if s == nil || s.DB == nil {
		return empty, databaseUnavailable()
	}
	var rows []model.Setting
	if err := s.DB.Where("key IN ?", []string{
		SettingEVODomains, SettingEVOLock, SettingBackupDaily, SettingBackupKeep,
	}).Find(&rows).Error; err != nil {
		return empty, ErrFromDB(err, "读取站点设置失败")
	}
	return adminSettingsFromRows(rows), nil
}

// UpdateSettings 更新站点设置：EVO 字段要 theme.manage，备份字段要 settings.manage。
//
// 为什么按字段分组鉴权：域名 / 皮肤与自动备份是两类职责 ——
// 换肤的运营不必能打开「每天往卷里写整库快照」，管备份的运维也不必
// 能改「玩家从哪个域名进来」。一次 PATCH 只带一组字段时只查那一组；
// 两组都带时两组都要有（整请求要么全成、要么全不改，见下）。
//
// 校验顺序有意是「空输入 → 权限 → 域名格式 / 保留天数 → 数据库」：
// 空输入不知道该问哪个权限（theme / settings），先回 400；
// 权限之后，参数格式错误不该依赖数据库是否可用，否则单测里永远测不到 400；
// 而数据库不可用也不该在「角色不合法」之前报出来。
//
// lock / backupDaily 缺省不改：PATCH 的语义是「只改我传的字段」，
// 用零值 false 覆盖会把「只想改域名」的一次保存顺手把锁定 / 备份关掉。
func (s *Service) UpdateSettings(actor *model.User, in SettingsInput) (AdminSettingsView, error) {
	empty := AdminSettingsView{
		PublicSettings: PublicSettings{EVODomains: []string{}},
		BackupKeep:     backupKeepDefault,
	}
	wantsTheme := in.EVODomains != nil || in.EVOLock != nil
	wantsBackup := in.BackupDaily != nil || in.BackupKeep != nil
	if !wantsTheme && !wantsBackup {
		return empty, BadRequest("没有要更新的设置")
	}
	if wantsTheme {
		if err := s.RequirePermission(roleString(actor), PermThemeManage); err != nil {
			return empty, err
		}
	}
	if wantsBackup {
		if err := s.RequirePermission(roleString(actor), PermSettingsManage); err != nil {
			return empty, err
		}
	}

	var domains []string
	if in.EVODomains != nil {
		normalized, err := normalizeEVODomains(in.EVODomains)
		if err != nil {
			return empty, err
		}
		domains = normalized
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
	rows := make([]*model.Setting, 0, 4)
	if domains != nil {
		current.EVODomains = domains
		rows = append(rows, &model.Setting{
			Key:       SettingEVODomains,
			Value:     strings.Join(domains, ","),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}
	if in.EVOLock != nil {
		current.EVOLock = *in.EVOLock
		rows = append(rows, &model.Setting{
			Key:       SettingEVOLock,
			Value:     strconv.FormatBool(*in.EVOLock),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}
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

	// 本次请求的几条键在同一个事务里写：域名与锁定、备份开关与保留天数
	// 分别是「同一次保存」，只成功一条会让后台显示一个需要人工排查的半状态。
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

	// 写审计：改的是「站点级入口 / 自动备份」，事后必须能回答
	// 「谁把 EVO 域名或备份策略改成了什么」。
	s.RecordAudit(actor, "settings.update", "setting", "", describeSettings(current))
	return current, nil
}

// settingsFromRows 把设置行投影成公开视图。
//
// 只认白名单里的两个键（switch 而不是「遍历整张表」）：
// 设置表以后可能放第三方密钥，公共接口不能因为「多了一行」开始漏数据。
// 备份开关 / 保留天数有意不认：它们只属于后台视图（AdminSettingsView）。
func settingsFromRows(rows []model.Setting) PublicSettings {
	out := PublicSettings{EVODomains: []string{}}
	for _, row := range rows {
		switch row.Key {
		case SettingEVODomains:
			out.EVODomains = parseEVODomains(row.Value)
		case SettingEVOLock:
			out.EVOLock = parseEVOLock(row.Value)
		}
	}
	return out
}

// adminSettingsFromRows 把设置行投影成后台视图：公开块 + 自动备份配置（纯函数）。
//
// 备份键缺省时回 false / 7（与 tick 的默认语义一致）：
// 首次部署库里一行都没有，后台页要直接显示「关闭 / 保留 7 天」，
// 而不是让前端自己猜一个默认值。
func adminSettingsFromRows(rows []model.Setting) AdminSettingsView {
	out := AdminSettingsView{
		PublicSettings: settingsFromRows(rows),
		BackupKeep:     backupKeepDefault,
	}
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

// normalizeEVODomains 校验并归一「写入」的域名列表。
//
// 规则（写路径要报错，不能像读路径那样静默跳过）：
//   - 去首尾空白、转小写：域名大小写不敏感，"APEX.GG" 存成 "apex.gg"；
//   - 空串丢弃：前端从输入框拆出来的空段不值得报错；
//   - 只允许小写字母 / 数字 / 点 / 中划线，通配符只能是 *. 前缀；
//   - 单个 1–120 字符，去重后最多 50 个。
//
// 为什么写路径要严格：写进来的是「会被前台信任的域名白名单」，
// 放过一个 "apex.gg/evil" 或 "*" 就等于把 EVO 入口放大到任意站点；
// 而读路径只服务展示，宁可宽松地跳过脏项，也不要把公开页拖挂。
func normalizeEVODomains(domains []string) ([]string, error) {
	out := make([]string, 0, len(domains))
	seen := make(map[string]bool, len(domains))
	for _, raw := range domains {
		domain := strings.ToLower(strings.TrimSpace(raw))
		if domain == "" {
			continue
		}
		if err := validateEVODomain(domain); err != nil {
			return nil, err
		}
		if seen[domain] {
			continue
		}
		seen[domain] = true
		out = append(out, domain)
	}
	// 去重之后再数一次：前端重复贴同一批域名不该被「数量上限」误伤。
	if len(out) > evoDomainMaxCount {
		return nil, BadRequest("EVO 域名最多 %d 个", evoDomainMaxCount)
	}
	return out, nil
}

// validateEVODomain 校验单个已归一的域名。
func validateEVODomain(domain string) error {
	if utf8.RuneCountInString(domain) > evoDomainMaxLen {
		// 报错里回显截断后的值：120 字符的域名整串塞进提示会把真正的原因挤掉。
		return BadRequest("EVO 域名「%s」太长（最多 %d 个字符）",
			clipRunes(domain, 32), evoDomainMaxLen)
	}
	if !isValidEVODomain(domain) {
		return BadRequest("EVO 域名「%s」只能包含小写字母、数字、点、中划线，通配符只能是 *. 前缀",
			clipRunes(domain, 32))
	}
	return nil
}

// isValidEVODomain 判断域名是否只含允许字符（含 *. 前缀）。
//
// 有意不校验「标签不能为空 / 不能以 - 开头」这些 DNS 细则：
// 运营填的是「EVO 侧已配置的域名」，规则越细越容易把合法写法误判成 400；
// 这里只挡掉真正的注入面（/、空格、大写、逗号、通配符位置）。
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
func describeSettings(settings AdminSettingsView) string {
	lock := "关闭"
	if settings.EVOLock {
		lock = "开启"
	}
	daily := "关闭"
	if settings.BackupDaily {
		daily = "开启"
	}
	return fmt.Sprintf("更新站点设置：EVO 域名 %d 个（%s），锁定%s；自动备份%s，保留 %d 天",
		len(settings.EVODomains), previewEVODomains(settings.EVODomains), lock, daily, settings.BackupKeep)
}

// previewEVODomains 是审计文案里的域名预览（最多 5 个）。
func previewEVODomains(domains []string) string {
	const previewMax = 5
	if len(domains) == 0 {
		return "空"
	}
	if len(domains) <= previewMax {
		return strings.Join(domains, "、")
	}
	return strings.Join(domains[:previewMax], "、") + fmt.Sprintf(" 等 %d 个", len(domains))
}

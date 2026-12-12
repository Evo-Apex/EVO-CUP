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

// 本文件是「站点设置」的读写口：目前只有 EVO 域名列表与 EVO 锁定开关。
//
// 为什么用键值表（model.Setting）而不是给站点设置单开一张宽表：
// 站点级配置是「一个开关 + 一条列表」的碎配置，宽表每加一项都要迁移；
// 键值表里只放「确实被读过 / 写过的键」，缺键就是默认值，
// 升级新增配置时不会出现「旧库少一列 → 读设置直接报错」。
//
// 公开边界：只有本文件里列出的两个键会被透出到 /api/public/settings。
// 设置表以后可能放第三方密钥（SMTP、支付、EVO 对接 token），
// 所以 PublicSettings 是白名单投影，而不是「把整张表发给前端」。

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
type PublicSettings struct {
	EVODomains []string `json:"evoDomains"`
	EVOLock    bool     `json:"evoLock"`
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
type SettingsInput struct {
	EVODomains []string
	EVOLock    *bool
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

// AdminSettings 读取后台设置（staff）。
//
// 形状与公开接口一致：后台设置页与公开页读的是同一份数据，
// 差别只在「谁能读到」—— 后台多一层 staff 闸门，
// 公开页则只透出 EVO 域名与锁定开关（不含任何密钥）。
func (s *Service) AdminSettings(actor *model.User) (PublicSettings, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return PublicSettings{EVODomains: []string{}}, err
	}
	return s.PublicSettings()
}

// UpdateSettings 更新站点设置：只有拿到 settings.manage 的角色可以改。
//
// 校验顺序有意是「权限 → 空输入 → 域名格式 → 数据库」：
// 参数格式错误不该依赖数据库是否可用，否则单测里永远测不到那句 400；
// 而数据库不可用也不该在「角色不合法」之前报出来。
//
// lock 缺省不改：PATCH 的语义是「只改我传的字段」，用零值 false
// 覆盖会把「只想改域名」的一次保存顺手把锁定关掉。
func (s *Service) UpdateSettings(actor *model.User, in SettingsInput) (PublicSettings, error) {
	if err := s.RequirePermission(roleString(actor), PermSettingsManage); err != nil {
		return PublicSettings{}, err
	}
	if in.EVODomains == nil && in.EVOLock == nil {
		return PublicSettings{}, BadRequest("没有要更新的设置")
	}

	var domains []string
	if in.EVODomains != nil {
		normalized, err := normalizeEVODomains(in.EVODomains)
		if err != nil {
			return PublicSettings{}, err
		}
		domains = normalized
	}
	if s.DB == nil {
		return PublicSettings{}, databaseUnavailable()
	}

	current, err := s.PublicSettings()
	if err != nil {
		return PublicSettings{}, err
	}

	now := time.Now().UTC()
	rows := make([]*model.Setting, 0, 2)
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

	// 两条键在同一个事务里写：域名与锁定是同一次保存，
	// 只成功一条会让「改了域名但锁定没变」变成一个需要人工排查的半状态。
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
		return PublicSettings{}, ErrFromDB(err, "保存站点设置失败")
	}

	// 写审计：改的是「站点级入口」，事后必须能回答「谁把 EVO 域名改成了什么」。
	s.RecordAudit(actor, "settings.update", "setting", "", describeSettings(current))
	return current, nil
}

// settingsFromRows 把设置行投影成公开视图。
//
// 只认白名单里的两个键（switch 而不是「遍历整张表」）：
// 设置表以后可能放第三方密钥，公共接口不能因为「多了一行」开始漏数据。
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
// 一条 50 项的域名列表会把「锁定开关」这条真正要看的信息挤掉；
// 前 5 个 + 总数已经足够让运营认出「这是哪一次改动」。
func describeSettings(settings PublicSettings) string {
	lock := "关闭"
	if settings.EVOLock {
		lock = "开启"
	}
	return fmt.Sprintf("更新站点设置：EVO 域名 %d 个（%s），锁定%s",
		len(settings.EVODomains), previewEVODomains(settings.EVODomains), lock)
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

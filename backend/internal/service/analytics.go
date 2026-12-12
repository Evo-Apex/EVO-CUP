package service

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

const (
	analyticsPathMax     = 256
	analyticsReferrerMax = 256
	analyticsSessionMax  = 64
	analyticsDaysDefault = 14
	analyticsDaysMax     = 90
	analyticsTopLimit    = 10
	// analyticsUAMax 与 users 里 UA 列的长度对齐（models.go 的 varchar(280)）：
	// 超长的 UA 入库会被数据库直接拒绝，整条埋点就白丢了。
	analyticsUAMax = 280
	// analyticsReferrerHostMax 与 referrer_host 列（varchar(120)）对齐。
	analyticsReferrerHostMax = 120
	// analyticsRegionMax 与 region 列（varchar(16)）对齐。
	analyticsRegionMax = 16
	// analyticsRegionUnknown 是「推不出地区」的统一取值。
	//
	// 为什么不写空串：空串会被看成「这条事件没采到地区」，
	// 看板上就分不清「真的没有数据」和「访客来自未知地区」，
	// 统计总览（pageviews）与地区分布之和会对不上，运营会怀疑数据坏了。
	analyticsRegionUnknown = "unknown"
	// 设备三分类，与 regions/devices 两张榜的取值一一对应。
	analyticsDeviceMobile  = "mobile"
	analyticsDeviceTablet  = "tablet"
	analyticsDeviceDesktop = "desktop"
)

// languageRegion 是「只有语言、没有地区子标签」时的兜底映射。
//
// Accept-Language 里的 zh-CN 已经带了国家码，那是首选；
// 但浏览器经常只发 "en"、"ja"，没有子标签就退到语言 → 常用地区这一步。
// 刻意只收最常见、映射没有争议的几个，其余一律 unknown ——
// 把 "en" 记成 GB 之类的猜测比 unknown 更伤数据分析的可信度。
var languageRegion = map[string]string{
	"zh": "CN",
	"en": "US",
	"ja": "JP",
	"ko": "KR",
	"ru": "RU",
}

// AnalyticsTrackInput 是上报入参（无需登录，登录时顺带记 userId）。
type AnalyticsTrackInput struct {
	Path      string `json:"path"`
	Referrer  string `json:"referrer"`
	SessionID string `json:"sessionId"`
}

// AnalyticsTrackMeta 是一次上报里从 HTTP 请求抽出来的环境信息。
//
// 为什么把「服务层需要的字段」单独成一个结构，而不是在服务层直接吃 *gin.Context：
// service 包不能依赖 gin（否则业务层就没法脱离 HTTP 做单测），
// handler 只负责把 header 抄成字符串，脱敏与推断这些纯逻辑全部留在服务层。
type AnalyticsTrackMeta struct {
	// IP 是原始客户端 IP：可能是 X-Forwarded-For 的逗号列表，也可能带端口 / 方括号。
	IP string
	// Country 是 CDN 直接给的国家码（CF-IPCountry / X-Vercel-IP-Country）。
	Country string
	// AcceptLanguage 是浏览器语言偏好，国家码缺失时用它推断地区。
	AcceptLanguage string
	UserAgent      string
	// Referrer 是 Referer 头；前端 body 里的 referrer 优先（SPA 跳转时更准）。
	Referrer string
}

// AnalyticsTotals 是看板顶部的计数卡。
type AnalyticsTotals struct {
	Pageviews     int64 `json:"pageviews"`
	Sessions      int64 `json:"sessions"`
	Visitors      int64 `json:"visitors"`
	Registrations int64 `json:"registrations"`
	Users         int64 `json:"users"`
	HallPosts     int64 `json:"hallPosts"`
	Feedback      int64 `json:"feedback"`
}

// AnalyticsDaily 是每日趋势的一行（缺失日期补 0）。
type AnalyticsDaily struct {
	Date      string `json:"date"`
	Pageviews int64  `json:"pageviews"`
	Sessions  int64  `json:"sessions"`
}

// AnalyticsTopPage 是热门路径的一行。
type AnalyticsTopPage struct {
	Path  string `json:"path"`
	Views int64  `json:"views"`
}

// AnalyticsTopReferrer 是来源域名的一行（原样保留 referrer 全串的口径）。
type AnalyticsTopReferrer struct {
	Referrer string `json:"referrer"`
	Views    int64  `json:"views"`
}

// AnalyticsRegionCount 是地区分布的一行：region 是两位国家码，推不出来时是 unknown。
type AnalyticsRegionCount struct {
	Region string `json:"region"`
	Count  int64  `json:"count"`
}

// AnalyticsDeviceCount 是设备分布的一行：mobile / tablet / desktop。
type AnalyticsDeviceCount struct {
	Device string `json:"device"`
	Count  int64  `json:"count"`
}

// AnalyticsReferrerHostCount 是来源站点的一行（只保留 host，去掉 www 与路径）。
type AnalyticsReferrerHostCount struct {
	Host  string `json:"host"`
	Count int64  `json:"count"`
}

// AnalyticsIPCount 是来访 IP 段的一行：ip 已脱敏（1.2.*.* / 前 4 组::），不是原地址。
type AnalyticsIPCount struct {
	IP    string `json:"ip"`
	Count int64  `json:"count"`
}

// AnalyticsFunnel 是「浏览 → 会话 → 注册」三段转化漏斗。
//
// 为什么单独成一块，而不是让前端从 totals 里各取一个：漏斗图是一次读三段、
// 中间还要算段间转化率，散在 totals 里前端就得自己拼三个字段名 ——
// 一旦有人改了 totals 里的键名，漏斗会静默画成 0。三个数与 totals 完全同源
// （同一次窗口查询、同一个起点），这里只是把它们摆在一起，不多查一次库。
//
// 为什么 registrations 仍按 users.created_at 计数：这是「新注册账号数」，
// 不是「报名赛事数」（后者在 totals 里没有、也不该混进漏斗：一个人可以报名 3 场）。
type AnalyticsFunnel struct {
	Pageviews     int64 `json:"pageviews"`
	Sessions      int64 `json:"sessions"`
	Registrations int64 `json:"registrations"`
}

// AnalyticsRegionPage 是「地区 × 路径」的一行：某个国家码下最热的页面。
//
// 为什么两个维度合在一行而不是两张表：看板要回答的是「某个地区的人在看什么」，
// 拆成「地区榜 + 路径榜」只能各自回答一半，前端还得在页面里做笛卡尔积。
type AnalyticsRegionPage struct {
	Region string `json:"region"`
	Path   string `json:"path"`
	Count  int64  `json:"count"`
}

// AnalyticsReport 是后台流量看板的完整响应。
//
// 新增的 Regions / Devices / Referrers / IPs / Funnel / RegionPages 是
// 「在原汇总上追加的榜单与漏斗」，原有的 Totals / Daily / TopPages / TopReferrers
// 一个字段都没动：老前端的图表读的还是旧字段，新增的只是多出来给新卡片用。
type AnalyticsReport struct {
	Days         int                          `json:"days"`
	Totals       AnalyticsTotals              `json:"totals"`
	Daily        []AnalyticsDaily             `json:"daily"`
	TopPages     []AnalyticsTopPage           `json:"topPages"`
	TopReferrers []AnalyticsTopReferrer       `json:"topReferrers"`
	Regions      []AnalyticsRegionCount       `json:"regions"`
	Devices      []AnalyticsDeviceCount       `json:"devices"`
	Referrers    []AnalyticsReferrerHostCount `json:"referrers"`
	IPs          []AnalyticsIPCount           `json:"ips"`
	Funnel       AnalyticsFunnel              `json:"funnel"`
	RegionPages  []AnalyticsRegionPage        `json:"regionPages"`
}

// TrackAnalytics 记录一次浏览事件；user 为 nil 表示匿名。
//
// 脱敏与推断都在这里做，而不是在 handler 里：
// 埋点是「谁都能打」的公开接口，原始 IP / 完整 Referer 一旦落库就再也回收不了，
// 所以从入口就把 IP 折成网段、Referer 折成 host、UA 截到列宽。
func (s *Service) TrackAnalytics(user *model.User, in AnalyticsTrackInput, meta AnalyticsTrackMeta) error {
	path := strings.TrimSpace(in.Path)
	if path == "" {
		return BadRequest("缺少 path")
	}
	// body 里的 referrer 优先：SPA 内部跳转时它记录的是「上一个路由」，
	// 比浏览器发来的 Referer 头（往往只有入口页那一次）更贴近真实来源。
	referrer := strings.TrimSpace(in.Referrer)
	if referrer == "" {
		referrer = strings.TrimSpace(meta.Referrer)
	}
	event := &model.AnalyticsEvent{
		ID:           uuid.NewString(),
		Path:         clipRunes(path, analyticsPathMax),
		Referrer:     clipRunes(referrer, analyticsReferrerMax),
		ReferrerHost: clipRunes(referrerHostOf(referrer), analyticsReferrerHostMax),
		SessionID:    clipRunes(strings.TrimSpace(in.SessionID), analyticsSessionMax),
		IP:           maskIP(meta.IP),
		Region:       clipRunes(regionFromRequest(meta.Country, meta.AcceptLanguage), analyticsRegionMax),
		UserAgent:    clipRunes(strings.TrimSpace(meta.UserAgent), analyticsUAMax),
		Device:       deviceFromUA(meta.UserAgent),
	}
	if user != nil && user.ID != "" {
		id := user.ID
		event.UserID = &id
	}
	if err := s.DB.Create(event).Error; err != nil {
		return ErrFromDB(err, "记录埋点失败")
	}
	return nil
}

// maskIP 把客户端 IP 脱敏成「够看地区、看不出是谁」的形态：
//
//	IPv4 → 1.2.*.*（只留前两段，最后两段抹掉）
//	IPv6 → 前 4 组 + "::"（留 64 位前缀，后半段统一折成 ::，明确不是真实地址）
//
// 解析不了的值（空串 / "unknown" / 代理塞进来的垃圾串）一律返回空串：
// 宁可不存，也不把原文落库 —— 埋点是公开可打的接口，存原文等于开放 IP 采集。
func maskIP(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	// X-Forwarded-For 是逗号列表，第一个才是真实客户端（后面都是代理链）。
	if idx := strings.IndexByte(value, ','); idx >= 0 {
		value = strings.TrimSpace(value[:idx])
	}
	value = stripIPPort(value)
	ip := net.ParseIP(value)
	if ip == nil {
		return ""
	}
	if v4 := ip.To4(); v4 != nil {
		return fmt.Sprintf("%d.%d.*.*", v4[0], v4[1])
	}
	v16 := ip.To16()
	if v16 == nil {
		return ""
	}
	groups := make([]string, 0, 4)
	for i := 0; i < 4; i++ {
		groups = append(groups, fmt.Sprintf("%x", binary.BigEndian.Uint16(v16[i*2:i*2+2])))
	}
	return strings.Join(groups, ":") + "::"
}

// stripIPPort 去掉 IP 里的端口与 IPv6 方括号。
//
// 为什么不直接 SplitHostPort：它对「没有端口的裸 IPv6」会报错，
// 而这里只有「出现且只出现一个冒号」时才可能是 host:port 形态（IPv4 / 域名），
// 冒号多于一个就一定是 IPv6 字面量，绝不能按端口切。
func stripIPPort(value string) string {
	if strings.HasPrefix(value, "[") {
		if end := strings.IndexByte(value, ']'); end > 0 {
			return value[1:end]
		}
		return ""
	}
	if strings.Count(value, ":") == 1 {
		if host, _, err := net.SplitHostPort(value); err == nil {
			return strings.Trim(host, "[]")
		}
	}
	return value
}

// regionFromRequest 推断访客所在地区（两位国家码），按可信度从高到低：
//
//  1. CDN 头 CF-IPCountry / X-Vercel-IP-Country：直接由边缘节点按出口 IP 判，最准；
//  2. Accept-Language 的区域子标签：zh-CN 的 CN、en-GB 的 GB 都是明确的国家码；
//  3. 只有语言时退到常用地区映射（zh → CN、ja → JP ...）。
//
// 都推不出来时统一回 "unknown"（见 analyticsRegionUnknown 的注释）。
func regionFromRequest(country, acceptLanguage string) string {
	if code := normalizeRegionCode(country); code != "" {
		return code
	}
	for _, candidate := range strings.Split(acceptLanguage, ",") {
		tag := strings.TrimSpace(candidate)
		// 去掉 q 权重：zh-CN,zh;q=0.9 里 , 分条后第二项是 "zh;q=0.9"。
		if idx := strings.IndexByte(tag, ';'); idx >= 0 {
			tag = strings.TrimSpace(tag[:idx])
		}
		tag = strings.ReplaceAll(tag, "_", "-")
		parts := strings.Split(tag, "-")
		lang := strings.ToLower(strings.TrimSpace(parts[0]))
		if lang == "" || lang == "*" {
			continue
		}
		// 区域子标签优先：en-US 的 US 比「en → US」的兜底更可信。
		for _, sub := range parts[1:] {
			if code := normalizeRegionCode(sub); code != "" {
				return code
			}
		}
		if code, ok := languageRegion[lang]; ok {
			return code
		}
	}
	return analyticsRegionUnknown
}

// normalizeRegionCode 校验两位国家码：只收 A-Z，CF 的「未知」标记 XX 当没给。
func normalizeRegionCode(raw string) string {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if len(code) != 2 || code == "XX" {
		return ""
	}
	for _, ch := range code {
		if ch < 'A' || ch > 'Z' {
			return ""
		}
	}
	return code
}

// deviceFromUA 按 User-Agent 判断设备类型，永远返回 mobile / tablet / desktop 之一。
//
// 判断顺序是「先平板、再手机、最后桌面」：
// Android 平板的 UA 里同时有 android 和 mobile 的很少（但有），
// iPad / Kindle 这类明确平板的必须排在 android 之前，否则会被判成手机。
// 空 UA 与爬虫一律记 desktop —— 它们是「非移动端」这个统计维度的合理落点。
func deviceFromUA(raw string) string {
	ua := strings.ToLower(raw)
	switch {
	case ua == "":
		return analyticsDeviceDesktop
	case strings.Contains(ua, "ipad"),
		strings.Contains(ua, "tablet"),
		strings.Contains(ua, "kindle"),
		strings.Contains(ua, "silk/"),
		strings.Contains(ua, "playbook"):
		return analyticsDeviceTablet
	case strings.Contains(ua, "android") && !strings.Contains(ua, "mobile"):
		// Android 平板经常不带 Mobile 字样，靠这一条兜住。
		return analyticsDeviceTablet
	case strings.Contains(ua, "mobile"),
		strings.Contains(ua, "iphone"),
		strings.Contains(ua, "ipod"),
		strings.Contains(ua, "windows phone"),
		strings.Contains(ua, "blackberry"):
		return analyticsDeviceMobile
	default:
		return analyticsDeviceDesktop
	}
}

// referrerHostOf 从 referrer 里解析出 host，去掉 www. 与端口，统一小写。
//
// 为什么不用 url.Parse 一把梭：前端的 referrer 经常是「没写协议的域名 + 路径」
// （tieba.baidu.com/p/xxx），url.Parse 会把它当成纯 path，host 是空的，
// 这时补一个 "//" 再解析一次才能拿到 host。
// 非 http(s) 的 scheme（android-app://、chrome://）直接丢弃 —— 那不是站点来源。
func referrerHostOf(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if idx := strings.Index(value, "://"); idx > 0 {
		scheme := strings.ToLower(value[:idx])
		if scheme != "http" && scheme != "https" {
			return ""
		}
	}
	host := ""
	if parsed, err := url.Parse(value); err == nil {
		host = parsed.Hostname()
	}
	if host == "" {
		if parsed, err := url.Parse("//" + strings.TrimPrefix(value, "//")); err == nil {
			host = parsed.Hostname()
		}
	}
	host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	host = strings.TrimPrefix(host, "www.")
	// 没有点号又不是 localhost 的「host」基本是垃圾值（unknown、about、null），
	// 记进来源榜只会挤掉真实站点，直接当没有。
	if host != "" && host != "localhost" && !strings.Contains(host, ".") {
		return ""
	}
	return clipRunes(host, analyticsReferrerHostMax)
}

// AnalyticsReport 汇总最近 days 天的流量（默认 14 天，上限 90 天）。
func (s *Service) AnalyticsReport(days int) (*AnalyticsReport, error) {
	if days <= 0 {
		days = analyticsDaysDefault
	}
	if days > analyticsDaysMax {
		days = analyticsDaysMax
	}
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	start := today.AddDate(0, 0, -(days - 1))

	report := &AnalyticsReport{
		Days:         days,
		Daily:        make([]AnalyticsDaily, 0, days),
		TopPages:     make([]AnalyticsTopPage, 0, analyticsTopLimit),
		TopReferrers: make([]AnalyticsTopReferrer, 0, analyticsTopLimit),
		Regions:      make([]AnalyticsRegionCount, 0, analyticsTopLimit),
		Devices:      make([]AnalyticsDeviceCount, 0, analyticsTopLimit),
		Referrers:    make([]AnalyticsReferrerHostCount, 0, analyticsTopLimit),
		IPs:          make([]AnalyticsIPCount, 0, analyticsTopLimit),
		RegionPages:  make([]AnalyticsRegionPage, 0, analyticsTopLimit),
	}

	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Where("created_at >= ?", start).Count(&report.Totals.Pageviews).Error; err != nil {
		return nil, err
	}
	sessions, err := s.analyticsDistinctCount(start, "COUNT(DISTINCT NULLIF(session_id, ''))")
	if err != nil {
		return nil, err
	}
	report.Totals.Sessions = sessions
	visitors, err := s.analyticsDistinctCount(start,
		"COUNT(DISTINCT COALESCE(user_id::text, NULLIF(session_id, '')))")
	if err != nil {
		return nil, err
	}
	report.Totals.Visitors = visitors

	if err := s.DB.Model(&model.User{}).
		Where("created_at >= ?", start).Count(&report.Totals.Registrations).Error; err != nil {
		return nil, err
	}
	// 漏斗三段与 totals 同源：三个数刚刚都查过了，这里只是摆到一起，
	// 不再各查一次 —— 多查一次就有「漏斗和计数卡对不上」的机会。
	report.Funnel = AnalyticsFunnel{
		Pageviews:     report.Totals.Pageviews,
		Sessions:      report.Totals.Sessions,
		Registrations: report.Totals.Registrations,
	}
	counters := []struct {
		target *int64
		model  any
	}{
		{&report.Totals.Users, &model.User{}},
		{&report.Totals.HallPosts, &model.HallPost{}},
		{&report.Totals.Feedback, &model.Feedback{}},
	}
	for _, item := range counters {
		if err := s.DB.Model(item.model).Count(item.target).Error; err != nil {
			return nil, err
		}
	}

	daily, err := s.analyticsDaily(start)
	if err != nil {
		return nil, err
	}
	report.Daily = daily

	topPages, err := s.analyticsTopPages(start)
	if err != nil {
		return nil, err
	}
	report.TopPages = topPages

	topReferrers, err := s.analyticsTopReferrers(start)
	if err != nil {
		return nil, err
	}
	report.TopReferrers = topReferrers

	regions, err := s.analyticsTopGroups(start, "region")
	if err != nil {
		return nil, err
	}
	for _, row := range regions {
		report.Regions = append(report.Regions, AnalyticsRegionCount{Region: row.Key, Count: row.Count})
	}

	devices, err := s.analyticsTopGroups(start, "device")
	if err != nil {
		return nil, err
	}
	for _, row := range devices {
		report.Devices = append(report.Devices, AnalyticsDeviceCount{Device: row.Key, Count: row.Count})
	}

	referrerHosts, err := s.analyticsTopGroups(start, "referrer_host")
	if err != nil {
		return nil, err
	}
	for _, row := range referrerHosts {
		report.Referrers = append(report.Referrers, AnalyticsReferrerHostCount{Host: row.Key, Count: row.Count})
	}

	ips, err := s.analyticsTopGroups(start, "ip")
	if err != nil {
		return nil, err
	}
	for _, row := range ips {
		report.IPs = append(report.IPs, AnalyticsIPCount{IP: row.Key, Count: row.Count})
	}

	regionPages, err := s.analyticsTopRegionPages(start)
	if err != nil {
		return nil, err
	}
	report.RegionPages = regionPages

	return report, nil
}

// analyticsDistinctCount 执行单个聚合表达式（GORM 的 Select + Scan 需要一个可扫的结构体）。
func (s *Service) analyticsDistinctCount(since time.Time, expression string) (int64, error) {
	type valueRow struct {
		Value int64
	}
	var row valueRow
	err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(expression+" AS value").
		Where("created_at >= ?", since).
		Scan(&row).Error
	if err != nil {
		return 0, err
	}
	return row.Value, nil
}

// analyticsDaily 按日聚合，并把没有事件的日期补 0，保证前端折线连续。
func (s *Service) analyticsDaily(since time.Time) ([]AnalyticsDaily, error) {
	type dailyRow struct {
		Date      string
		Pageviews int64
		Sessions  int64
	}
	const dayExpr = "TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')"
	var rows []dailyRow
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(dayExpr+" AS date, COUNT(*) AS pageviews, COUNT(DISTINCT NULLIF(session_id, '')) AS sessions").
		Where("created_at >= ?", since).
		Group(dayExpr).
		Order("date ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	byDate := make(map[string]dailyRow, len(rows))
	for _, row := range rows {
		byDate[row.Date] = row
	}

	out := make([]AnalyticsDaily, 0, len(rows)+1)
	end := time.Now().UTC()
	for day := since; !day.After(end); day = day.AddDate(0, 0, 1) {
		key := day.Format("2006-01-02")
		item := AnalyticsDaily{Date: key}
		if row, ok := byDate[key]; ok {
			item.Pageviews = row.Pageviews
			item.Sessions = row.Sessions
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Service) analyticsTopPages(since time.Time) ([]AnalyticsTopPage, error) {
	rows := make([]AnalyticsTopPage, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("path AS path, COUNT(*) AS views").
		Where("created_at >= ?", since).
		Group("path").
		Order("views DESC, path ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Service) analyticsTopReferrers(since time.Time) ([]AnalyticsTopReferrer, error) {
	rows := make([]AnalyticsTopReferrer, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("referrer AS referrer, COUNT(*) AS views").
		Where("created_at >= ? AND referrer <> ''", since).
		Group("referrer").
		Order("views DESC, referrer ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// analyticsGroupRow 是「按某一列分组计数」的通用行。
//
// 列别名固定用 grp_key / grp_count，而不是 key / count：
// count 是聚合函数名、key 在部分方言里是保留字，换个驱动就可能解析失败；
// 用带前缀的别名能让这条 SQL 在任何 Postgres 版本上都成立。
type analyticsGroupRow struct {
	Key   string `gorm:"column:grp_key"`
	Count int64  `gorm:"column:grp_count"`
}

// analyticsTopGroups 按 column 聚合出 top 10（count 降序，同数按取值升序保证稳定）。
//
// column 只接受调用方写死的列名（region / device / referrer_host / ip），
// 绝不来自请求参数 —— 这里拼的是原生 SQL 片段，一旦能由前端控制就是注入口。
// 空值被排除：没有采集到的行（历史数据、UA 缺失）不该占榜单名额。
func (s *Service) analyticsTopGroups(since time.Time, column string) ([]analyticsGroupRow, error) {
	rows := make([]analyticsGroupRow, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(column+" AS grp_key, COUNT(*) AS grp_count").
		Where("created_at >= ? AND "+column+" <> ''", since).
		Group(column).
		Order("grp_count DESC, grp_key ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// analyticsRegionPageRow 是「地区 × 路径」聚合的原始行。
//
// 别名沿用 grp_ 前缀（与 analyticsGroupRow 同一取舍）：
// count 是聚合函数名，直接拿来当别名在 ORDER BY 里会与函数名撞车；
// 用带前缀的别名能让这条 SQL 在 Postgres 各版本上都成立。
type analyticsRegionPageRow struct {
	Region string `gorm:"column:grp_region"`
	Path   string `gorm:"column:grp_path"`
	Count  int64  `gorm:"column:grp_count"`
}

// analyticsTopRegionPages 按「地区 × 路径」聚合出 top 10。
//
// 两个维度都排除空值：没采到地区（历史埋点）或没带上路径的行，
// 不能占这种「某个地区最热页面」的榜位 —— 那只会挤掉真实条目，
// 而且「unknown 地区」与「空路径」凑成的一行没有任何可读信息。
//
// 排序是 count 降序 + region/path 升序：同数时按取值排，保证每次响应顺序稳定
// （前端用 item.id 之外的 key 渲染列表时，翻页不会跳来跳去）。
func (s *Service) analyticsTopRegionPages(since time.Time) ([]AnalyticsRegionPage, error) {
	rows := make([]analyticsRegionPageRow, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("region AS grp_region, path AS grp_path, COUNT(*) AS grp_count").
		Where("created_at >= ? AND region <> '' AND path <> ''", since).
		Group("region, path").
		Order("grp_count DESC, grp_region ASC, grp_path ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]AnalyticsRegionPage, 0, len(rows))
	for _, row := range rows {
		out = append(out, AnalyticsRegionPage{
			Region: row.Region,
			Path:   row.Path,
			Count:  row.Count,
		})
	}
	return out, nil
}

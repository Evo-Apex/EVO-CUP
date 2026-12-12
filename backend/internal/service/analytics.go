package service

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/url"
	"sort"
	"strings"
	"sync"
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
	// analyticsRegionRetentionLimit 是「地区 × 留存」表的行数上限。
	//
	// 为什么不是 analyticsTopLimit 那个 10：留存表每行有 4 列（地区 / D1 / D7 / 访客数），
	// 行高是单列地区榜的两倍，10 行会把右侧卡片撑出两屏；8 行刚好覆盖长尾之前的
	// 头部地区 —— 这张表要回答的同样是「头部差在哪」，而不是逐个地区做报表。
	analyticsRegionRetentionLimit = 8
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
	// Host 是本次请求的 Host 头（v33 · C4）：referrer 与它同站即判 internal，
	// 站内互链不再冒充外链来源。
	Host string
}

// AnalyticsTotals 是看板顶部的计数卡。
//
// v33 · C10 的口径调整：PV / 会话 / 访客三张卡全部 WHERE bot = false 挤水分，
// UniqueVisitors（UV）按原始 IP 去重、BotCount 把滤掉的量挂在角标上。
type AnalyticsTotals struct {
	Pageviews     int64 `json:"pageviews"`
	Sessions      int64 `json:"sessions"`
	Visitors      int64 `json:"visitors"`
	Registrations int64 `json:"registrations"`
	Users         int64 `json:"users"`
	HallPosts     int64 `json:"hallPosts"`
	Feedback      int64 `json:"feedback"`
	// UniqueVisitors 是「独立 IP」口径的 UV（v33 · C10）：
	// COUNT(DISTINCT ip_raw)，与 Visitors（账号/会话口径）并存、各答各的问题。
	UniqueVisitors int64 `json:"uniqueVisitors"`
	// BotCount 是窗口内被 bot = false 挡掉的行数，前端挂角标。
	BotCount int64 `json:"botCount"`
}

// AnalyticsDaily 是每日趋势的一行（缺失日期补 0）。
type AnalyticsDaily struct {
	Date      string `json:"date"`
	Pageviews int64  `json:"pageviews"`
	Sessions  int64  `json:"sessions"`
	// UV 是当日独立 IP 数（v33 · C10）：趋势图 PV/UV 双线的第二条。
	UV int64 `json:"uv"`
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

// AnalyticsSourceCount 是来源五桶的一行（v33 · C4）：
// direct / search / social / referral / internal。
// 口径是「会话入口」：每个 session 取窗口内第一条事件的分类计数，
// 同一会话的后续浏览不会把入口来源重复灌进桶里。
type AnalyticsSourceCount struct {
	Source string `json:"source"`
	Count  int64  `json:"count"`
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
	UniqueVisitors int64 `json:"uniqueVisitors"`
	Pageviews      int64 `json:"pageviews"`
	Sessions       int64 `json:"sessions"`
	Registrations  int64 `json:"registrations"`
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

// AnalyticsRetention 是窗口内访客的「次日 / 七日留存」比例。
//
// 两个值都是 0-1 的比例，不是百分数：前端要拿它画进度条、还要和地区表做对比，
// 比例一路乘除都不用再 /100，也避免「忘了乘」把 0.35 显示成 0.35%。
//
// 口径（与 analyticsRetentionQuery 逐条对应）：访客 = user_id 优先、没有就 session_id；
// 按「窗口内第一次出现的 UTC 日期」分组；D1 = 次日又出现 / 该组访客，
// D7 = 第七天又出现 / 该组访客；分母只算「已经有机会回来」的访客
// （见 retentionCohort 的 D1Base / D7Base），否则窗口最后一天的访客
// 永远不可能回来，整条曲线会被系统性拉低。
type AnalyticsRetention struct {
	D1 float64 `json:"d1"`
	D7 float64 `json:"d7"`
}

// AnalyticsRegionRetention 是「地区 × 留存」的一行。
//
// Visitors 是该地区在窗口内的访客数，不是「次日回来的人数」：
// 3 个访客的 100% 与 300 个访客的 40% 不是同一件事，
// 看板必须让人一眼看出这份比例的分母有多大。
type AnalyticsRegionRetention struct {
	Region   string  `json:"region"`
	D1       float64 `json:"d1"`
	D7       float64 `json:"d7"`
	Visitors int64   `json:"visitors"`
}

// AnalyticsReport 是后台流量看板的完整响应。
//
// 新增的 Regions / Devices / Referrers / IPs / Funnel / RegionPages 是
// 「在原汇总上追加的榜单与漏斗」，原有的 Totals / Daily / TopPages / TopReferrers
// 一个字段都没动：老前端的图表读的还是旧字段，新增的只是多出来给新卡片用。
//
// Retention / RegionRetention 是同一套追加逻辑的延续：D1/D7 两格 + 一张地区留存表，
// 老字段同样一个都没动。
type AnalyticsReport struct {
	Days         int                          `json:"days"`
	Totals       AnalyticsTotals              `json:"totals"`
	Daily        []AnalyticsDaily             `json:"daily"`
	TopPages     []AnalyticsTopPage           `json:"topPages"`
	TopReferrers []AnalyticsTopReferrer       `json:"topReferrers"`
	Regions      []AnalyticsRegionCount       `json:"regions"`
	Devices      []AnalyticsDeviceCount       `json:"devices"`
	Referrers    []AnalyticsReferrerHostCount `json:"referrers"`
	// Sources 是来源五桶（会话入口口径，v33 · C4）；新增字段，老前端不读它。
	Sources []AnalyticsSourceCount `json:"sources"`
	IPs          []AnalyticsIPCount           `json:"ips"`
	Funnel       AnalyticsFunnel              `json:"funnel"`
	RegionPages  []AnalyticsRegionPage        `json:"regionPages"`
	// Retention 是全站两格留存；RegionRetention 是同一口径按首日地区的 top 8。
	Retention       AnalyticsRetention         `json:"retention"`
	RegionRetention []AnalyticsRegionRetention `json:"regionRetention"`
	// IpRawVisible 是「IP 榜按原始 IP 还是脱敏段」的开关（v33 · C10）：
	// 超管 true —— IPs 榜单换 ip_raw 分组；其余 maintainer 维持脱敏口径。
	IpRawVisible bool `json:"ipRawVisible"`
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
		ID:        uuid.NewString(),
		Path:      clipRunes(path, analyticsPathMax),
		Referrer:  clipRunes(referrer, analyticsReferrerMax),
		SessionID: clipRunes(strings.TrimSpace(in.SessionID), analyticsSessionMax),
		IP:        maskIP(meta.IP),
		IPRaw:     rawIPFromMeta(meta.IP),
		Region:    clipRunes(regionFromRequest(meta.Country, meta.AcceptLanguage), analyticsRegionMax),
		UserAgent: clipRunes(strings.TrimSpace(meta.UserAgent), analyticsUAMax),
		Device:    deviceFromUA(meta.UserAgent),
		Bot:       isBotUA(meta.UserAgent),
	}
	// 来源五分类（v33 · C4）：host 只解析一次，分类与落库共用。
	host := referrerHostOf(referrer)
	event.ReferrerHost = clipRunes(host, analyticsReferrerHostMax)
	event.SourceType = classifySource(host, meta.Host)
	if user != nil && user.ID != "" {
		id := user.ID
		event.UserID = &id
	}
	// 短窗去重（v33 · C10）：同 (ip, path) 30 秒内的重复上报只记第一条——
	// 刷页脚本与双击造成的 PV 洪峰直接消掉。爬虫不去重：它们的量要全部
	// 走 botCount 角标可见，滤掉了就看不见「被滤掉多少」了。
	if !event.Bot && event.IPRaw != "" {
		if analyticsDedupHit(event.IPRaw+"|"+event.Path, time.Now().UTC()) {
			return nil
		}
	}
	if err := s.DB.Create(event).Error; err != nil {
		return ErrFromDB(err, "记录埋点失败")
	}
	return nil
}

/* -------------------------------------------------------------------------- */
/* 爬虫标记与短窗去重（v33 · C10）                                              */
/* -------------------------------------------------------------------------- */

// botUserAgentMarkers 是爬虫 / 脚本 UA 的特征表（全部小写、子串匹配）。
// 只收「几乎不可能是真人浏览器」的条目：单字 bot 会误伤带 "robot" 字样的
// 扩展名，这里靠组合词精确命中。
var botUserAgentMarkers = []string{
	"bot", "crawl", "spider", "slurp", "headless", "preview",
	"facebookexternalhit", "telegrambot", "discordbot", "whatsapp",
	"python-requests", "python-urllib", "curl/", "wget", "scrapy",
	"go-http-client", "okhttp", "java/", "libwww", "httpclient",
	"lighthouse", "pingdom", "uptime", "monitor",
}

// isBotUA 按 UA 特征判定爬虫。空 UA 不算 bot——很多隐私浏览器就是不发 UA，
// 把它们全滤掉会把真实 PV 抹掉一块；空 UA 的量交给 bot=false 之外的口径。
func isBotUA(ua string) bool {
	value := strings.ToLower(strings.TrimSpace(ua))
	if value == "" {
		return false
	}
	for _, marker := range botUserAgentMarkers {
		if strings.Contains(value, marker) {
			return true
		}
	}
	return false
}

// rawIPFromMeta 从 XFF 列表 / RemoteAddr 里取出原始客户端 IP。
//
// 口径与 maskIP 相同（第一跳、去端口、v4/v6 都收），区别是过完 net.ParseIP
// 校验后原样返回、不再折网段：ip_raw 列只有超管看板能看，90 天保留任务
// 把过期行置空，PII 的暴露面是「最近 90 天 × 超管」。
func rawIPFromMeta(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	// XFF 是逗号列表，第一跳才是客户端。
	if idx := strings.Index(value, ","); idx >= 0 {
		value = strings.TrimSpace(value[:idx])
	}
	if value == "" {
		return ""
	}
	// IPv6 带端口时是 [::1]:8080；先剥方括号。
	if strings.HasPrefix(value, "[") {
		if end := strings.Index(value, "]"); end > 0 {
			value = value[1:end]
		}
	} else if strings.Count(value, ":") == 1 {
		// v4:port；v6 冒号远多于 1 个，走上面的方括号分支或原样。
		if idx := strings.LastIndex(value, ":"); idx > 0 {
			value = value[:idx]
		}
	}
	if net.ParseIP(value) == nil {
		return ""
	}
	return value
}

// analyticsDedup 是短窗去重的进程内表：key = ip|path → 最近一次命中时间。
//
// 为什么不上 Redis：埋点是 60/min 限流的公开接口，去重丢了无非多记一条，
// 不值得为它加一层网络往返与失效路径；单进程内存表 + 超量清空已经够。
var analyticsDedup = struct {
	mu   sync.Mutex
	seen map[string]time.Time
}{seen: make(map[string]time.Time)}

const (
	analyticsDedupWindow = 30 * time.Second
	analyticsDedupCap    = 8192
)

// analyticsDedupHit 问「这个 key 30 秒内见过没有」。
// 见过返回 true（本次跳过入库）；没见过记时间返回 false。
// 表满 8192 条时整表清空重来——30 秒窗口本来就只有这个量级，
// 全量清扫比逐条淘汰便宜。
func analyticsDedupHit(key string, now time.Time) bool {
	analyticsDedup.mu.Lock()
	defer analyticsDedup.mu.Unlock()
	if len(analyticsDedup.seen) >= analyticsDedupCap {
		analyticsDedup.seen = make(map[string]time.Time)
	}
	if last, ok := analyticsDedup.seen[key]; ok && now.Sub(last) < analyticsDedupWindow {
		return true
	}
	analyticsDedup.seen[key] = now
	return false
}

// 来源五分类（v33 · C4）。
//
// 为什么需要它：Top 来源榜过去按原始 referrer 列分组、只滤空串，
// 而前端在无 referrer 时把字面量 "direct" 塞进了 referrer —— 于是
// "direct" 以来源身份霸榜，站内互链也各自冒充外链。分类在写入时落库，
// 看板按桶聚合，referrer 原文退回「外链明细」的本来位置。
const (
	SourceDirect   = "direct"   // 没有 referrer：书签、直接输入、App 内打开
	SourceSearch   = "search"   // 搜索引擎
	SourceSocial   = "social"   // 社媒 / 视频 / 社区
	SourceReferral = "referral" // 其余外链
	SourceInternal = "internal" // 本站互链
)

// searchSourceDomains / socialSourceDomains 是分类表。
// 只收「域名即类别、没有争议」的条目；匹配规则是整域或子域
// （host == 域 或 以 .域 结尾），所以 "fox.com" 不会撞上 "x.com"。
var searchSourceDomains = []string{
	"google.com", "google.com.hk", "google.com.tw", "bing.com", "cn.bing.com",
	"baidu.com", "so.com", "sogou.com", "sm.cn", "duckduckgo.com",
	"search.yahoo.com", "yandex.ru", "yandex.com", "so.com",
}

var socialSourceDomains = []string{
	"bilibili.com", "douyin.com", "iesdouyin.com", "weibo.com", "weibo.cn",
	"zhihu.com", "xiaohongshu.com", "t.co", "twitter.com", "x.com",
	"facebook.com", "instagram.com", "reddit.com", "youtube.com",
	"discord.com", "t.me", "linkedin.com", "qq.com", "v2ex.com",
}

// classifySource 把一个已归一的 referrer host 判进五桶之一。
// host 为空 → direct；与请求 Host 同站 → internal；查两张表；其余 referral。
func classifySource(host, selfHost string) string {
	host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	if host == "" {
		return SourceDirect
	}
	if hostInDomains(host, selfHost) {
		return SourceInternal
	}
	if hostInDomains(host, searchSourceDomains...) {
		return SourceSearch
	}
	if hostInDomains(host, socialSourceDomains...) {
		return SourceSocial
	}
	return SourceReferral
}

// hostInDomains 判定 host 是否命中给定域名之一（整域或子域）。
// candidates 里的每一项都已是不带 www. 的小写域名。
func hostInDomains(host string, candidates ...string) bool {
	host = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(host)), "www.")
	for _, domain := range candidates {
		domain = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(domain)), "www.")
		if domain == "" {
			continue
		}
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return true
		}
	}
	return false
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
//
// actor 决定 IP 榜口径（v33 · C10）：超管拿原始 ip_raw 分组，
// 其余维持脱敏段。传 nil 等价于非超管（老调用点与单测）。
func (s *Service) AnalyticsReport(days int, actor *model.User) (*AnalyticsReport, error) {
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
		Days:            days,
		Daily:           make([]AnalyticsDaily, 0, days),
		TopPages:        make([]AnalyticsTopPage, 0, analyticsTopLimit),
		TopReferrers:    make([]AnalyticsTopReferrer, 0, analyticsTopLimit),
		Regions:         make([]AnalyticsRegionCount, 0, analyticsTopLimit),
		Devices:         make([]AnalyticsDeviceCount, 0, analyticsTopLimit),
		Referrers:       make([]AnalyticsReferrerHostCount, 0, analyticsTopLimit),
		IPs:             make([]AnalyticsIPCount, 0, analyticsTopLimit),
		RegionPages:     make([]AnalyticsRegionPage, 0, analyticsTopLimit),
		RegionRetention: make([]AnalyticsRegionRetention, 0, analyticsRegionRetentionLimit),
	}
	report.IpRawVisible = actor != nil && IsSuperAdmin(actor)

	// 报表默认 WHERE bot = false（v33 · C10）：爬虫与脚本的量不进人看的榜，
	// 只进 botCount 角标——滤掉多少必须可见，不然「昨天 UV 掉一半」没法解释。
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Where("created_at >= ? AND bot = false", start).Count(&report.Totals.Pageviews).Error; err != nil {
		return nil, err
	}
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Where("created_at >= ? AND bot = true", start).Count(&report.Totals.BotCount).Error; err != nil {
		return nil, err
	}
	sessions, err := s.analyticsDistinctCount(start,
		"COUNT(DISTINCT NULLIF(session_id, ''))", "bot = false")
	if err != nil {
		return nil, err
	}
	report.Totals.Sessions = sessions
	visitors, err := s.analyticsDistinctCount(start,
		"COUNT(DISTINCT COALESCE(user_id::text, NULLIF(session_id, '')))", "bot = false")
	if err != nil {
		return nil, err
	}
	report.Totals.Visitors = visitors
	// UV（按 IP）：ip_raw 只活在最近 90 天（保留任务置空过期行），
	// 窗口拉满 90 天时最早那几天的 UV 会偏小——口径写进卡片 hint。
	uniqueVisitors, err := s.analyticsDistinctCount(start,
		"COUNT(DISTINCT NULLIF(ip_raw, ''))", "bot = false")
	if err != nil {
		return nil, err
	}
	report.Totals.UniqueVisitors = uniqueVisitors

	if err := s.DB.Model(&model.User{}).
		Where("created_at >= ?", start).Count(&report.Totals.Registrations).Error; err != nil {
		return nil, err
	}
	// 漏斗四段与 totals 同源：UV → PV → 会话 → 注册，一次读齐不重查。
	report.Funnel = AnalyticsFunnel{
		UniqueVisitors: report.Totals.UniqueVisitors,
		Pageviews:      report.Totals.Pageviews,
		Sessions:       report.Totals.Sessions,
		Registrations:  report.Totals.Registrations,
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

	sources, err := s.analyticsSourceBuckets(start)
	if err != nil {
		return nil, err
	}
	report.Sources = sources

	// IP 榜双口径（v33 · C10）：超管按 ip_raw 分组（榜位仍是 {ip, count} 形状，
	// 只是 ip 变成完整地址），其余按脱敏段——同一张卡两种数据源。
	if report.IpRawVisible {
		rawIPs, err := s.analyticsTopGroups(start, "ip_raw")
		if err != nil {
			return nil, err
		}
		for _, row := range rawIPs {
			report.IPs = append(report.IPs, AnalyticsIPCount{IP: row.Key, Count: row.Count})
		}
	} else {
		ips, err := s.analyticsTopGroups(start, "ip")
		if err != nil {
			return nil, err
		}
		for _, row := range ips {
			report.IPs = append(report.IPs, AnalyticsIPCount{IP: row.Key, Count: row.Count})
		}
	}

	regionPages, err := s.analyticsTopRegionPages(start)
	if err != nil {
		return nil, err
	}
	report.RegionPages = regionPages

	// 留存放在最后算：它是唯一一条「按访客扫整窗」的查询（见 analyticsRetentionQuery），
	// 比前面任何一条按行聚合都重，放在最后才不会拖慢已经能出的那些卡片
	// —— 它失败时整个接口仍然回 500，但不该让前面的数先卡在内存里等着。
	cohorts, err := s.analyticsRetention(start, today)
	if err != nil {
		return nil, err
	}
	report.Retention = retentionRates(cohorts)
	report.RegionRetention = regionRetentionRows(cohorts, analyticsRegionRetentionLimit)

	return report, nil
}

// analyticsDistinctCount 执行单个聚合表达式（GORM 的 Select + Scan 需要一个可扫的结构体）。
// extra 是附加过滤（v33 · C10 起报表默认传 "bot = false"），空串 = 不过滤。
func (s *Service) analyticsDistinctCount(since time.Time, expression, extra string) (int64, error) {
	type valueRow struct {
		Value int64
	}
	var row valueRow
	query := s.DB.Model(&model.AnalyticsEvent{}).
		Select(expression+" AS value").
		Where("created_at >= ?", since)
	if extra != "" {
		query = query.Where(extra)
	}
	err := query.Scan(&row).Error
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
		UV        int64
	}
	const dayExpr = "TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')"
	var rows []dailyRow
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(dayExpr+" AS date, COUNT(*) AS pageviews, COUNT(DISTINCT NULLIF(session_id, '')) AS sessions, COUNT(DISTINCT NULLIF(ip_raw, '')) AS uv").
		Where("created_at >= ? AND bot = false", since).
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
			item.UV = row.UV
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Service) analyticsTopPages(since time.Time) ([]AnalyticsTopPage, error) {
	rows := make([]AnalyticsTopPage, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("path AS path, COUNT(*) AS views").
		Where("created_at >= ? AND bot = false", since).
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
	// referrer <> 'direct'（v33 · C4）：历史数据里前端把字面量 "direct"
	// 当来源塞进 referrer 列，这里把它挡在外链明细榜外——
	// 真正的直接访问走 Sources 五桶的 direct 桶，不再以「来源」身份上榜。
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("referrer AS referrer, COUNT(*) AS views").
		Where("created_at >= ? AND bot = false AND referrer <> '' AND referrer <> 'direct'", since).
		Group("referrer").
		Order("views DESC, referrer ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// analyticsSourceRow 是来源五桶聚合的原始行（别名沿用 grp_ 前缀约定）。
type analyticsSourceRow struct {
	Source string `gorm:"column:grp_source"`
	Count  int64  `gorm:"column:grp_count"`
}

// analyticsSourceBuckets 按「会话入口」聚合来源五桶（v33 · C4）。
//
// 口径：每个 session_id 取窗口内第一条事件的 source_type 计数。
// 为什么按会话入口而不是按事件：SPA 路由变化不刷新 document.referrer，
// 一次会话里第 2..N 条事件的 referrer 与入口完全相同——按事件数会把
// 同一个来源重复计 N 次，浏览越深的会话权重越大，桶形被长会话扭曲。
//
// DISTINCT ON 要求 ORDER BY 以 session_id 开头；空 session 的事件不参与
// （它们本来就没有「会话入口」可言，量级上可以忽略）。
// 历史行 source_type 为空（0009 回填前）按 direct 归桶——回填脚本跑完后
// 这个兜底就只是防御性的了。
func (s *Service) analyticsSourceBuckets(since time.Time) ([]AnalyticsSourceCount, error) {
	rows := make([]analyticsSourceRow, 0, 5)
	if err := s.DB.Raw(`
		SELECT COALESCE(NULLIF(entry.source_type, ''), 'direct') AS grp_source,
		       COUNT(*) AS grp_count
		FROM (
			SELECT DISTINCT ON (session_id) session_id, source_type
			FROM analytics_events
			WHERE created_at >= ? AND bot = false AND session_id <> ''
			ORDER BY session_id, created_at
		) entry
		GROUP BY 1
		ORDER BY grp_count DESC, grp_source ASC
	`, since).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]AnalyticsSourceCount, 0, len(rows))
	for _, row := range rows {
		out = append(out, AnalyticsSourceCount{Source: row.Source, Count: row.Count})
	}
	return out, nil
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
		Where("created_at >= ? AND bot = false AND "+column+" <> ''", since).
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
		Where("created_at >= ? AND bot = false AND region <> '' AND path <> ''", since).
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

// ---------------------------------------------------------------------------
// 留存：D1 / D7（次日 / 第七天又出现）
// ---------------------------------------------------------------------------

// retentionCohort 是「一个分组（全站或某个地区）」的留存原始计数。
//
// 为什么不把比例直接算进 SQL：分母该包含谁、除不尽时怎么取整，都是口径问题，
// 不是 SQL 问题 —— 抽到这里以后，retentionRates / regionRetentionRows
// 能脱离 Postgres 把整张矩阵钉死（见 analytics_test.go）。
//
// D1Base / D7Base 是「可观测」的访客数，不是全部访客：
// 窗口最后一天才第一次出现的访客，第二天已经出了窗口，他连「回来」的机会都没有，
// 把他算进分母只会让最近几天的留存被系统性拉低 —— 看板上会变成
// 「留存崩了」，而真实原因只是样本还没到期。
type retentionCohort struct {
	Region   string
	Visitors int64
	D1Base   int64
	D1Hits   int64
	D7Base   int64
	D7Hits   int64
}

// retentionRate 是「命中 / 可观测」的比值；分母为 0 时给 0。
//
// 0 的语义是「还没有可用样本」，不是「一个都没回来」：看板顶部给 0.0%，
// 而旁边地区表的 visitors 列会告诉运营为什么是 0。
// hits 大于 base 只可能来自 SQL 边界错误（同一个访客的同一日期被算两次），
// 这里夹住而不是把比例吐成 120%，避免出现没法解释的进度条。
func retentionRate(hits, base int64) float64 {
	if base <= 0 || hits <= 0 {
		return 0
	}
	if hits > base {
		hits = base
	}
	return float64(hits) / float64(base)
}

// retentionRates 把各分组的计数汇总成全站留存。
//
// 为什么是「先加计数、再相除」，而不是「各分组比例取平均」：
// 后者会让 3 人小地区的 100% 和 300 人大地区的 40% 等权，
// 全站数字被小样本直接带跑 —— 这是留存看板最容易算错的一处。
func retentionRates(cohorts []retentionCohort) AnalyticsRetention {
	var d1Base, d1Hits, d7Base, d7Hits int64
	for _, cohort := range cohorts {
		d1Base += cohort.D1Base
		d1Hits += cohort.D1Hits
		d7Base += cohort.D7Base
		d7Hits += cohort.D7Hits
	}
	return AnalyticsRetention{
		D1: retentionRate(d1Hits, d1Base),
		D7: retentionRate(d7Hits, d7Base),
	}
}

// regionRetentionRows 生成地区留存表：按访客数降序取前 limit 个地区。
//
// 空地区（历史埋点没采到 region）不进这张表：它会聚成一个「不知道从哪来」的
// 大桶，按访客数大概率排在第一行，把真实地区的对比整张盖住；
// 全站留存仍然把它算进去（retentionRates 不丢数据）。
//
// 同访客数时按地区码升序：与其它榜单同一取舍，保证每次刷新顺序稳定，
// 前端列表不会在两次轮询之间跳来跳去。
func regionRetentionRows(cohorts []retentionCohort, limit int) []AnalyticsRegionRetention {
	if limit <= 0 {
		limit = analyticsRegionRetentionLimit
	}
	rows := make([]AnalyticsRegionRetention, 0, limit)
	for _, cohort := range cohorts {
		if cohort.Region == "" || cohort.Visitors <= 0 {
			continue
		}
		rows = append(rows, AnalyticsRegionRetention{
			Region:   cohort.Region,
			D1:       retentionRate(cohort.D1Hits, cohort.D1Base),
			D7:       retentionRate(cohort.D7Hits, cohort.D7Base),
			Visitors: cohort.Visitors,
		})
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Visitors != rows[j].Visitors {
			return rows[i].Visitors > rows[j].Visitors
		}
		return rows[i].Region < rows[j].Region
	})
	if len(rows) > limit {
		rows = rows[:limit]
	}
	return rows
}

// retentionCohortRow 是留存聚合的一条原始行：一个地区（可能为空）的计数汇总。
//
// 列别名全部带 cohort_ 前缀（与 analyticsGroupRow 的 grp_ 同一取舍）：
// visitors / base 这类短名很容易和聚合函数或保留字撞车，带前缀的别名
// 在 Postgres 各版本上都成立。
type retentionCohortRow struct {
	Region   string `gorm:"column:cohort_region"`
	Visitors int64  `gorm:"column:cohort_visitors"`
	D1Base   int64  `gorm:"column:cohort_d1_base"`
	D1Hits   int64  `gorm:"column:cohort_d1_hits"`
	D7Base   int64  `gorm:"column:cohort_d7_base"`
	D7Hits   int64  `gorm:"column:cohort_d7_hits"`
}

// analyticsRetentionQuery 是留存的核心聚合，三个 CTE 各回答一个问题：
//
//	events     ：窗口内每条事件先折成「访客 + UTC 日期 + 地区」；
//	visitor_days：再按「访客 × 日期」去重 —— 同一天开十页只算一次「出现过」，
//	             D1 问的是「第二天还来没来」，不是「第二天点了几次」；
//	first_seen ：每个访客在窗口内的第一天，这就是分组口径；
//	home       ：访客的地区归属 = 窗口内第一个带地区的那天的第一个非空 region
//	             （首日没采到地区时退到后面；地区榜要一个人只进一个桶，
//	             否则 CN 与 US 会各算一次同一批人）。
//
// 主查询按首日地区分组，用 FILTER 同时数「可观测数」与「又出现数」；
// 「又出现」用两次 LEFT JOIN 到去重后的 visitor_days 上判断
// （(visitor, day) 唯一，所以每个访客最多匹配一行，COUNT(*) 不会被撑大），
// 而不是对每个访客跑一次相关子查询 —— 那在几千访客上是平方级扫描。
//
// 日期边界由调用方以 "YYYY-MM-DD" 传入并显式 ::date：
// first_day 是 date，如果把 Go 的 time.Time 直接塞进来，Postgres 会按
// 会话时区做一次隐式转换 —— 容器 TZ 一改，D1 的分母就会差一天。
//
// 访客键是 COALESCE(user_id::text, session_id) 再把空会话号折成 NULL
// （与 totals.Visitors 同一口径）：登录用户按人算，匿名按会话算；
// 两者都没有的事件归不到人头上，直接排除 —— 算进去只会让分母虚高，
// 留存被无声地稀释。
const analyticsRetentionQuery = `
WITH events AS (
	SELECT COALESCE(user_id::text, NULLIF(session_id, '')) AS visitor,
	       (created_at AT TIME ZONE 'UTC')::date AS day,
	       NULLIF(region, '') AS region
	FROM analytics_events
	WHERE created_at >= ?
),
visitor_days AS (
	SELECT DISTINCT visitor, day
	FROM events
	WHERE visitor IS NOT NULL
),
first_seen AS (
	SELECT visitor, MIN(day) AS first_day
	FROM visitor_days
	GROUP BY visitor
),
home AS (
	SELECT DISTINCT ON (visitor) visitor, region
	FROM events
	WHERE visitor IS NOT NULL AND region IS NOT NULL
	ORDER BY visitor, day, region
)
SELECT COALESCE(home.region, '') AS cohort_region,
       COUNT(*) AS cohort_visitors,
       COUNT(*) FILTER (WHERE first_seen.first_day < ?::date) AS cohort_d1_base,
       COUNT(*) FILTER (WHERE first_seen.first_day < ?::date AND next_day.visitor IS NOT NULL) AS cohort_d1_hits,
       COUNT(*) FILTER (WHERE first_seen.first_day <= ?::date - 7) AS cohort_d7_base,
       COUNT(*) FILTER (WHERE first_seen.first_day <= ?::date - 7 AND next_week.visitor IS NOT NULL) AS cohort_d7_hits
FROM first_seen
LEFT JOIN home ON home.visitor = first_seen.visitor
LEFT JOIN visitor_days next_day
       ON next_day.visitor = first_seen.visitor AND next_day.day = first_seen.first_day + 1
LEFT JOIN visitor_days next_week
       ON next_week.visitor = first_seen.visitor AND next_week.day = first_seen.first_day + 7
GROUP BY home.region`

// analyticsRetention 按首日地区聚合出留存计数。
//
// today 传的是窗口最后一天的 UTC 零点（AnalyticsReport 里算好的 today）：
// D1 的分母只收「首日早于今天」的访客，D7 只收「首日不晚于今天 - 7」的访客，
// 两者都用 ::date 比较，避免与数据库会话时区发生隐式转换。
func (s *Service) analyticsRetention(since, today time.Time) ([]retentionCohort, error) {
	todayKey := today.Format("2006-01-02")
	rows := make([]retentionCohortRow, 0, analyticsRegionRetentionLimit)
	if err := s.DB.Raw(analyticsRetentionQuery, since, todayKey, todayKey, todayKey, todayKey).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	cohorts := make([]retentionCohort, 0, len(rows))
	for _, row := range rows {
		cohorts = append(cohorts, retentionCohort{
			Region:   row.Region,
			Visitors: row.Visitors,
			D1Base:   row.D1Base,
			D1Hits:   row.D1Hits,
			D7Base:   row.D7Base,
			D7Hits:   row.D7Hits,
		})
	}
	return cohorts, nil
}

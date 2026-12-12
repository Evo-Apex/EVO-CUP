package service

import (
	"encoding/json"
	"math"
	"testing"
	"time"
)

// 埋点的采集规则全部是纯函数：脱敏 IP、推断地区、识别设备、抽 referrer host。
// 这些规则一旦漂移，看板上的「地区/设备/来源」三张榜就会同时失真，
// 而且失真不会报错 —— 只会静静地算错。所以这里逐条钉死。

// TestMaskIP 锁死脱敏矩阵：IPv4 留两段、IPv6 留四组，解析不了的一律不落库。
func TestMaskIP(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"IPv4 留前两段", "1.2.3.4", "1.2.*.*"},
		{"IPv4 去首尾空白", "  203.0.113.9  ", "203.0.*.*"},
		{"IPv4 带端口", "1.2.3.4:5678", "1.2.*.*"},
		{"XFF 取第一个", "1.2.3.4, 5.6.7.8, 9.10.11.12", "1.2.*.*"},
		{"IPv6 留前四组", "2001:db8:85a3:0:0:8a2e:370:7334", "2001:db8:85a3:0::"},
		{"IPv6 去前导零", "2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8:0:0::"},
		{"IPv6 带方括号与端口", "[2001:db8::1]:443", "2001:db8:0:0::"},
		{"IPv6 回环", "::1", "0:0:0:0::"},
		{"空串不落库", "", ""},
		{"非 IP 不落库", "unknown", ""},
		{"垃圾串不落库", "not-an-ip", ""},
	}
	for _, tc := range cases {
		if got := maskIP(tc.raw); got != tc.want {
			t.Fatalf("%s：maskIP(%q) = %q，want %q", tc.name, tc.raw, got, tc.want)
		}
	}
}

// TestRegionFromRequest 锁死地区推断的优先顺序：CDN 头 > 语言区域子标签 > 语言映射。
func TestRegionFromRequest(t *testing.T) {
	cases := []struct {
		name     string
		country  string
		language string
		want     string
	}{
		{"CDN 头优先", "CN", "en-US,en;q=0.9", "CN"},
		{"CDN 头转大写", "cn", "", "CN"},
		{"CDN 头 XX 视为没给", "XX", "ja-JP", "JP"},
		{"CDN 头非法回落语言", "T1", "", "unknown"},
		{"语言区域子标签优先", "", "en-GB,en;q=0.9", "GB"},
		{"语言区域子标签去掉 q 权重", "", "zh-CN,zh;q=0.9,en;q=0.8", "CN"},
		{"下划线形式的国家码", "", "zh_CN", "CN"},
		{"只有语言走映射", "", "zh", "CN"},
		{"英语映射到 US", "", "en", "US"},
		{"没有映射的语言", "", "fr", "unknown"},
		{"通配语言跳过", "", "*", "unknown"},
		{"两者都空", "", "", "unknown"},
	}
	for _, tc := range cases {
		if got := regionFromRequest(tc.country, tc.language); got != tc.want {
			t.Fatalf("%s：regionFromRequest(%q,%q) = %q，want %q",
				tc.name, tc.country, tc.language, got, tc.want)
		}
	}
}

// TestDeviceFromUA 锁死设备三分类：平板必须排在手机之前，空 UA 与爬虫算桌面。
func TestDeviceFromUA(t *testing.T) {
	cases := []struct {
		name string
		ua   string
		want string
	}{
		{
			"iPhone",
			"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
			analyticsDeviceMobile,
		},
		{
			"Android 手机带 Mobile",
			"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
			analyticsDeviceMobile,
		},
		{
			"iPad",
			"Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
			analyticsDeviceTablet,
		},
		{
			"Android 平板不带 Mobile",
			"Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
			analyticsDeviceTablet,
		},
		{
			"Kindle",
			"Mozilla/5.0 (Linux; U; Android 4.0.3; en-us; KFTT Build/IML74K) AppleWebKit/533.1 Silk/3.13 Safari/533.1",
			analyticsDeviceTablet,
		},
		{
			"Windows 桌面",
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
			analyticsDeviceDesktop,
		},
		{"空 UA 算桌面", "", analyticsDeviceDesktop},
		{"爬虫算桌面", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", analyticsDeviceDesktop},
	}
	for _, tc := range cases {
		if got := deviceFromUA(tc.ua); got != tc.want {
			t.Fatalf("%s：deviceFromUA(%q) = %q，want %q", tc.name, tc.ua, got, tc.want)
		}
	}
}

// TestReferrerHostOf 锁死来源站点抽取：去协议、去端口、去 www、非 http(s) 丢弃。
func TestReferrerHostOf(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"标准 URL", "https://www.bilibili.com/video/BV1xx?x=1", "bilibili.com"},
		{"没有 www 的 URL", "http://tieba.baidu.com/p/123", "tieba.baidu.com"},
		{"没写协议的域名加路径", "tieba.baidu.com/p/123", "tieba.baidu.com"},
		{"带端口", "https://example.com:8080/a", "example.com"},
		{"大写与结尾点", "https://WWW.Example.COM./x", "example.com"},
		{"App scheme 丢弃", "android-app://com.tencent.mm", ""},
		{"浏览器内部页丢弃", "chrome://newtab/", ""},
		{"空串", "", ""},
		{"无点号的垃圾值", "unknown", ""},
		{"localhost 保留", "http://localhost:5173/", "localhost"},
	}
	for _, tc := range cases {
		if got := referrerHostOf(tc.raw); got != tc.want {
			t.Fatalf("%s：referrerHostOf(%q) = %q，want %q", tc.name, tc.raw, got, tc.want)
		}
	}
}

// TestAnalyticsReportJSONContract 锁死回包契约：
// 新增的榜单必须出现，且旧的 topPages / topReferrers / totals / daily 一个都不能少。
func TestAnalyticsReportJSONContract(t *testing.T) {
	report := &AnalyticsReport{
		Days: 7,
		Regions: []AnalyticsRegionCount{
			{Region: "CN", Count: 42},
		},
		Devices: []AnalyticsDeviceCount{
			{Device: analyticsDeviceMobile, Count: 30},
		},
		Referrers: []AnalyticsReferrerHostCount{
			{Host: "bilibili.com", Count: 12},
		},
		IPs: []AnalyticsIPCount{
			{IP: "1.2.*.*", Count: 9},
		},
		TopPages:     []AnalyticsTopPage{{Path: "/tournaments", Views: 20}},
		TopReferrers: []AnalyticsTopReferrer{{Referrer: "https://bilibili.com/x", Views: 7}},
		Daily:        []AnalyticsDaily{{Date: "2026-01-01", Pageviews: 3, Sessions: 2}},
		Retention:    AnalyticsRetention{D1: 0.5, D7: 0.25},
		RegionRetention: []AnalyticsRegionRetention{
			{Region: "CN", D1: 0.6, D7: 0.2, Visitors: 40},
		},
	}
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, key := range []string{
		"days", "totals", "daily", "topPages", "topReferrers",
		"regions", "devices", "referrers", "ips",
		"retention", "regionRetention",
	} {
		if _, ok := body[key]; !ok {
			t.Fatalf("回包缺少字段 %q：%s", key, raw)
		}
	}

	// 留存两格的键名就是前端读的 d1 / d7，单独钉一遍，避免把 d1 写成 day1。
	var retention struct {
		D1 float64 `json:"d1"`
		D7 float64 `json:"d7"`
	}
	if err := json.Unmarshal(body["retention"], &retention); err != nil {
		t.Fatalf("unmarshal retention: %v", err)
	}
	if retention.D1 != 0.5 || retention.D7 != 0.25 {
		t.Fatalf("retention 内容不对：%+v", retention)
	}

	// 地区留存表四列（region / d1 / d7 / visitors）都是前端表头，逐列钉。
	var regionRetention []struct {
		Region   string  `json:"region"`
		D1       float64 `json:"d1"`
		D7       float64 `json:"d7"`
		Visitors int64   `json:"visitors"`
	}
	if err := json.Unmarshal(body["regionRetention"], &regionRetention); err != nil {
		t.Fatalf("unmarshal regionRetention: %v", err)
	}
	if len(regionRetention) != 1 ||
		regionRetention[0].Region != "CN" ||
		regionRetention[0].Visitors != 40 ||
		regionRetention[0].D1 != 0.6 ||
		regionRetention[0].D7 != 0.2 {
		t.Fatalf("regionRetention 内容不对：%+v", regionRetention)
	}

	// 四个新榜的字段名是前端表格的列名，单独钉一遍，避免把 region 写成 country。
	type regionRow struct {
		Region string `json:"region"`
		Count  int64  `json:"count"`
	}
	var regions []regionRow
	if err := json.Unmarshal(body["regions"], &regions); err != nil {
		t.Fatalf("unmarshal regions: %v", err)
	}
	if len(regions) != 1 || regions[0].Region != "CN" || regions[0].Count != 42 {
		t.Fatalf("regions 内容不对：%+v", regions)
	}

	var devices []struct {
		Device string `json:"device"`
		Count  int64  `json:"count"`
	}
	if err := json.Unmarshal(body["devices"], &devices); err != nil {
		t.Fatalf("unmarshal devices: %v", err)
	}
	if len(devices) != 1 || devices[0].Device != analyticsDeviceMobile {
		t.Fatalf("devices 内容不对：%+v", devices)
	}

	var referrers []struct {
		Host  string `json:"host"`
		Count int64  `json:"count"`
	}
	if err := json.Unmarshal(body["referrers"], &referrers); err != nil {
		t.Fatalf("unmarshal referrers: %v", err)
	}
	if len(referrers) != 1 || referrers[0].Host != "bilibili.com" {
		t.Fatalf("referrers 内容不对：%+v", referrers)
	}

	var ips []struct {
		IP    string `json:"ip"`
		Count int64  `json:"count"`
	}
	if err := json.Unmarshal(body["ips"], &ips); err != nil {
		t.Fatalf("unmarshal ips: %v", err)
	}
	if len(ips) != 1 || ips[0].IP != "1.2.*.*" {
		t.Fatalf("ips 内容不对：%+v", ips)
	}
}

// 留存矩阵：D1/D7 是「又出现 / 可观测」，不是「又出现 / 全部访客」。
//
// 分母这一格最容易写错：写成全部访客时，窗口最后一天新来的人永远回不来，
// 看板上的 D1 会一天一天被拉低，而运营会以为留存出了问题。
// 所以这里同时钉住「还没成熟的分母被排除」与「多地区按计数加权而不是取平均」。
func TestRetentionRates(t *testing.T) {
	cases := []struct {
		name    string
		cohorts []retentionCohort
		wantD1  float64
		wantD7  float64
	}{
		{"没有数据给 0", nil, 0, 0},
		{"只有空分组也给 0", []retentionCohort{{Region: "CN"}}, 0, 0},
		{"样本还没成熟给 0", []retentionCohort{{Region: "CN", Visitors: 40}}, 0, 0},
		{
			"单组：半数次日回来、四分之一第七天回来",
			[]retentionCohort{{Region: "CN", Visitors: 20, D1Base: 20, D1Hits: 10, D7Base: 8, D7Hits: 2}},
			0.5, 0.25,
		},
		{
			"多组按计数加权而不是取平均",
			[]retentionCohort{
				{Region: "CN", Visitors: 300, D1Base: 300, D1Hits: 120},
				{Region: "JP", Visitors: 3, D1Base: 3, D1Hits: 3},
			},
			123.0 / 303.0, 0,
		},
		{
			"空地区也计入全站留存",
			[]retentionCohort{
				{Region: "", Visitors: 10, D1Base: 10, D1Hits: 5},
				{Region: "CN", Visitors: 10, D1Base: 10, D1Hits: 5},
			},
			0.5, 0,
		},
		{
			"命中数被分母夹住",
			[]retentionCohort{{Visitors: 2, D1Base: 2, D1Hits: 5}},
			1, 0,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := retentionRates(tc.cohorts)
			if math.Abs(got.D1-tc.wantD1) > 1e-9 {
				t.Fatalf("%s：D1 = %v，want %v", tc.name, got.D1, tc.wantD1)
			}
			if math.Abs(got.D7-tc.wantD7) > 1e-9 {
				t.Fatalf("%s：D7 = %v，want %v", tc.name, got.D7, tc.wantD7)
			}
		})
	}
}

// 地区留存表：空地区不进榜、按访客数降序、同数按地区码升序、每个地区用自己的分母。
//
// 「每个地区用自己的分母」是关键：如果用全站分母，JP 这种 25 人可观测、
// 5 人回访的地区会被算成 5/50 = 10%，而它真实的 D1 是 20% ——
// 小地区会系统性地看起来比大地区差，这张表就失去了对比意义。
func TestRegionRetentionRows(t *testing.T) {
	cohorts := []retentionCohort{
		{Region: "", Visitors: 999, D1Base: 999, D1Hits: 999},
		{Region: "US", Visitors: 50, D1Base: 50, D1Hits: 10, D7Base: 20, D7Hits: 5},
		{Region: "CN", Visitors: 80, D1Base: 80, D1Hits: 40},
		{Region: "JP", Visitors: 50, D1Base: 25, D1Hits: 5},
	}

	rows := regionRetentionRows(cohorts, 8)
	if len(rows) != 3 {
		t.Fatalf("空地区应被剔除，实际 %d 行：%+v", len(rows), rows)
	}
	want := []string{"CN", "JP", "US"}
	for i, region := range want {
		if rows[i].Region != region {
			t.Fatalf("第 %d 行地区应为 %s，实际 %s：%+v", i, region, rows[i].Region, rows)
		}
	}
	if math.Abs(rows[0].D1-0.5) > 1e-9 {
		t.Fatalf("CN 的 D1 应为 0.5，实际 %v", rows[0].D1)
	}
	if math.Abs(rows[1].D1-0.2) > 1e-9 {
		t.Fatalf("JP 的 D1 应只用自己的分母（5/25=0.2），实际 %v", rows[1].D1)
	}
	if math.Abs(rows[2].D1-0.2) > 1e-9 || math.Abs(rows[2].D7-0.25) > 1e-9 {
		t.Fatalf("US 的 D1/D7 应为 0.2/0.25，实际 %v/%v", rows[2].D1, rows[2].D7)
	}
	if rows[2].Visitors != 50 {
		t.Fatalf("US 的访客数应为 50，实际 %d", rows[2].Visitors)
	}

	// limit：只取前 N 行，且不改变原来的排序。
	if got := regionRetentionRows(cohorts, 2); len(got) != 2 || got[0].Region != "CN" || got[1].Region != "JP" {
		t.Fatalf("limit=2 应回 CN/JP，实际 %+v", got)
	}
	// limit<=0 回落到默认上限，仍按访客数排序。
	if got := regionRetentionRows(cohorts, 0); len(got) != 3 {
		t.Fatalf("limit=0 应回落到默认上限，实际 %+v", got)
	}
	// 没有数据时给空切片而不是 nil：前端 map 它是 []，nil 会被序列化成 null。
	if got := regionRetentionRows(nil, 8); got == nil || len(got) != 0 {
		t.Fatalf("没有数据应回空切片，实际 %#v", got)
	}
}

// TestClassifySource 钉死来源五分类（v33 · C4）：
// 空 host → direct；同站 → internal；两张域表按整域/子域命中；其余 referral。
// 边界重点：域表用「整域或 .域 后缀」匹配，子串冒充（fox.com 撞 x.com、
// notgoogle.com 撞 google.com）与后缀伪站（apex.example.evil.com）都必须漏不进去。
func TestClassifySource(t *testing.T) {
	cases := []struct {
		host string
		self string
		want string
	}{
		{"", "apexnexus.example", SourceDirect},
		{"   ", "apexnexus.example", SourceDirect},
		{"baidu.com", "apexnexus.example", SourceSearch},
		{"www.google.com", "apexnexus.example", SourceSearch}, // classify 对 www 幂等
		{"news.sogou.com", "apexnexus.example", SourceSearch},
		{"tieba.baidu.com", "apexnexus.example", SourceSearch},
		{"search.yahoo.com", "apexnexus.example", SourceSearch},
		{"bilibili.com", "apexnexus.example", SourceSocial},
		{"t.co", "apexnexus.example", SourceSocial},
		{"x.com", "apexnexus.example", SourceSocial},
		{"m.x.com", "apexnexus.example", SourceSocial},
		{"fox.com", "apexnexus.example", SourceReferral},         // fox ≠ x：域边界
		{"notgoogle.com", "apexnexus.example", SourceReferral},   // 子串冒充不命中
		{"news.qq.com", "apexnexus.example", SourceSocial},       // 子域命中
		{"apexnexus.example", "apexnexus.example", SourceInternal},
		{"www.apexnexus.example", "apexnexus.example", SourceInternal},
		{"sub.apexnexus.example", "apexnexus.example", SourceInternal},
		{"apexnexus.example.evil.com", "apexnexus.example", SourceReferral}, // 后缀伪站
		{"someblog.com", "apexnexus.example", SourceReferral},
		{"", "", SourceDirect}, // 无 self 时同站判定不炸
	}
	for _, tc := range cases {
		if got := classifySource(tc.host, tc.self); got != tc.want {
			t.Fatalf("classifySource(%q, %q) = %q，want %q", tc.host, tc.self, got, tc.want)
		}
	}
}

// ---------------------------------------------------------------------------
// v33 · C10：爬虫判定、原始 IP、短窗去重
// ---------------------------------------------------------------------------

func TestBotUA(t *testing.T) {
	bots := []string{
		"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
		"curl/8.4.0",
		"python-requests/2.31.0",
		"facebookexternalhit/1.1",
		"HeadlessChrome/120.0",
		"Discordbot/2.0",
	}
	for _, ua := range bots {
		if !isBotUA(ua) {
			t.Fatalf("应判 bot：%q", ua)
		}
	}
	humans := []string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
		"", // 空 UA 不算 bot：隐私浏览器不发 UA，滤掉会抹掉真实 PV
	}
	for _, ua := range humans {
		if isBotUA(ua) {
			t.Fatalf("不应判 bot：%q", ua)
		}
	}
}

func TestRawIPFromMeta(t *testing.T) {
	cases := []struct{ in, want string }{
		{"203.0.113.9", "203.0.113.9"},
		{"  203.0.113.9  ", "203.0.113.9"},
		{"203.0.113.9, 10.0.0.1, 172.16.0.2", "203.0.113.9"}, // XFF 只取第一跳
		{"198.51.100.7:54321", "198.51.100.7"},               // v4:port
		{"[2001:db8::1]:8080", "2001:db8::1"},                 // [v6]:port
		{"2001:db8::1", "2001:db8::1"},
		{"not-an-ip", ""},
		{"", ""},
		{", 10.0.0.1", ""}, // 第一跳为空
	}
	for _, tc := range cases {
		if got := rawIPFromMeta(tc.in); got != tc.want {
			t.Fatalf("rawIPFromMeta(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestAnalyticsDedupHit(t *testing.T) {
	analyticsDedup.mu.Lock()
	analyticsDedup.seen = make(map[string]time.Time)
	analyticsDedup.mu.Unlock()

	base := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	key := "1.2.3.4|/tournaments"
	if analyticsDedupHit(key, base) {
		t.Fatal("首见应放行")
	}
	if !analyticsDedupHit(key, base.Add(10*time.Second)) {
		t.Fatal("30 秒内同 key 应去重")
	}
	if analyticsDedupHit(key, base.Add(31*time.Second)) {
		t.Fatal("超窗应放行")
	}
	if analyticsDedupHit("1.2.3.4|/news", base.Add(11*time.Second)) {
		t.Fatal("不同 path 不应互吞")
	}
}

func TestAnalyticsReportV33JSONContract(t *testing.T) {
	// C10 新键钉死：uniqueVisitors / botCount / daily.uv / funnel.uniqueVisitors / ipRawVisible。
	report := &AnalyticsReport{
		Days: 7,
		Totals: AnalyticsTotals{
			Pageviews: 100, Sessions: 20, Visitors: 18,
			UniqueVisitors: 15, BotCount: 7,
		},
		Funnel: AnalyticsFunnel{UniqueVisitors: 15, Pageviews: 100, Sessions: 20, Registrations: 3},
		Daily: []AnalyticsDaily{
			{Date: "2026-12-13", Pageviews: 5, Sessions: 2, UV: 3},
		},
		IpRawVisible: true,
	}
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, key := range []string{"totals", "daily", "funnel", "ips", "ipRawVisible"} {
		if _, ok := body[key]; !ok {
			t.Fatalf("回包缺少字段 %q：%s", key, raw)
		}
	}
	var totals struct {
		UniqueVisitors int64 `json:"uniqueVisitors"`
		BotCount       int64 `json:"botCount"`
	}
	if err := json.Unmarshal(body["totals"], &totals); err != nil {
		t.Fatalf("unmarshal totals: %v", err)
	}
	if totals.UniqueVisitors != 15 || totals.BotCount != 7 {
		t.Fatalf("totals 内容不对：%+v", totals)
	}
	var daily []struct {
		UV int64 `json:"uv"`
	}
	if err := json.Unmarshal(body["daily"], &daily); err != nil {
		t.Fatalf("unmarshal daily: %v", err)
	}
	if len(daily) != 1 || daily[0].UV != 3 {
		t.Fatalf("daily.uv 内容不对：%+v", daily)
	}
}

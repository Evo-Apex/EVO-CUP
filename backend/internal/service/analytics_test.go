package service

import (
	"encoding/json"
	"testing"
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
// 新增的四个榜必须出现，且旧的 topPages / topReferrers / totals / daily 一个都不能少。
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
	} {
		if _, ok := body[key]; !ok {
			t.Fatalf("回包缺少字段 %q：%s", key, raw)
		}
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

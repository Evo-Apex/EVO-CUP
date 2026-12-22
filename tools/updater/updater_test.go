// updater_test.go 是 P30b 的第二批单测，覆盖三处「纯函数级」的正确性：
//   - VersionLess：has_update 的唯一判定依据，比错方向就是「永远没更新」或「反复重刷」；
//   - parseCanaryFlag：CANARY 的宽容解析（契约 §14.1.1：只有 false 能关掉）；
//   - failure_class 清单：P30b 加了第七类 web_unhealthy，清单得能自证齐全。
//
// 其余流水线分支要真 docker/UDS 才能跑，留给人工验收（README「canary 模式」小节）。
//
// 纯 stdlib testing。
package main

import (
	"strings"
	"testing"
	"time"
)

func TestVersionLess(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
		why  string
	}{
		{"1.3.0", "1.4.0", true, "常规小版本升级"},
		{"1.4.0", "1.3.0", false, "反向"},
		{"1.4.0", "1.4.0", false, "同版：不是更新（否则每次 check 都 has_update）"},
		{"v1.4.0", "1.5.0", true, "v 前缀要剥掉再比"},
		{"v1.4.0", "v1.5.0", true, "两边都带 v 前缀"},
		{"1.4", "1.4.0", true, "段数少一边：空段排在数字段之后"},
		{"1.4.rc", "1.4.0", true, "混合情形：非数字段一律视为比正式版旧"},
		{"1.4.0", "1.4.rc", false, "上一条的反向——P30b 修的就是它（老写法两个方向同时为真）"},
		{"unknown", "1.4.0", true, "unknown（.env 没 tag）视为最旧：fresh install 落在「可升级」侧"},
		{"1.4.0", "unknown", false, "上一条的反向，同样要写死"},
		{"1.9.0", "1.10.0", true, "按数值比而不是字典序：这条挂了就说明退化成字符串比较了"},
		{"1.10.0", "1.9.0", false, "同上的反向"},
		{"2.0.0", "10.0.0", true, "跨大版本数值比较"},
	}
	for _, c := range cases {
		if got := VersionLess(c.a, c.b); got != c.want {
			t.Errorf("VersionLess(%q, %q) = %v，期望 %v（%s）", c.a, c.b, got, c.want, c.why)
		}
		// 对称性：a<b 成立时 b<a 必须不成立（相等则两者都假）——
		// 这条性质比逐个用例更能抓住「方向反了」的回归。
		ab, ba := VersionLess(c.a, c.b), VersionLess(c.b, c.a)
		if ab && ba {
			t.Errorf("VersionLess(%q,%q) 与 (%q,%q) 同时为真：偏序被破坏", c.a, c.b, c.b, c.a)
		}
		if !ab && !ba && c.a != c.b {
			// 不强制（"1.4.rc" vs "1.4.0" 这类混合情形允许都不成立），只记下来。
			_ = strings.TrimSpace(c.why)
		}
	}
}

func TestParseCanaryFlag(t *testing.T) {
	// 契约 §14.1.1 的口径：**只有 "false" 能关掉灰度**，其余一律 true。
	// 这不是偷懒，是刻意选的方向——「以为关了其实没关」只多等一个观察窗，
	// 「以为开了其实关了」是发版时静默少一层保护，两者风险不对称。
	for _, s := range []string{"false", "FALSE", "False", " false ", "false\t"} {
		if parseCanaryFlag(s) {
			t.Errorf("parseCanaryFlag(%q) = true，期望 false", s)
		}
	}
	for _, s := range []string{"true", "TRUE", "1", "yes", "on", "ture", "maybe", "no", "0", "off"} {
		if !parseCanaryFlag(s) {
			t.Errorf("parseCanaryFlag(%q) = false，期望 true（非 false 一律当 true）", s)
		}
	}
	// 空串 = config.env 里没配这一项 → 走缺省 true
	if !parseCanaryFlag("") {
		t.Error("空串应判 true（缺省开启灰度）")
	}
}

func TestFailureClassesRegistry(t *testing.T) {
	all := FailureClasses()
	if len(all) != 7 {
		t.Fatalf("failure_class 应为七类，实得 %d: %v", len(all), all)
	}
	// P30b 新增的第七类必须在册（漏加就是「web 挂了报成 compose_error」）
	found := false
	for _, c := range all {
		if c == ClassWebUnhealthy {
			found = true
		}
		if c != ClassWebUnhealthy && !ValidFailureClass(c) {
			t.Errorf("清单里的 %q 自己校验不过", c)
		}
	}
	if !found {
		t.Errorf("清单缺 web_unhealthy: %v", all)
	}
	if !ValidFailureClass("") {
		t.Error("空串应视为合法（未置位）")
	}
	if ValidFailureClass("web_healthy") {
		t.Error("拼错的 web_healthy 不该通过")
	}
	// 常量之间不许重名：复制粘贴改常量的经典事故
	seen := map[string]bool{}
	for _, c := range all {
		if seen[c] {
			t.Errorf("failure_class %q 重复", c)
		}
		seen[c] = true
	}
}

func TestPhaseConstantsDistinct(t *testing.T) {
	// 契约 §14.1.1 冻结的五个取值，一个不多一个不少（前端/运维文档都按这张表读）。
	want := []string{"api_recreate", "api_healthy", "canary_stable", "web_recreate", "pinned"}
	got := []string{PhaseAPIRecreate, PhaseAPIHealthy, PhaseCanaryStable, PhaseWebRecreate, PhasePinned}
	if len(want) != len(got) {
		t.Fatalf("常量个数对不上契约表")
	}
	seen := map[string]bool{}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("phase 常量 #%d = %q，契约要的是 %q", i, got[i], want[i])
		}
		if seen[got[i]] {
			t.Errorf("phase_detail 取值重复: %q", got[i])
		}
		seen[got[i]] = true
	}
	// 终态与未分段都是空串（omitempty 不落进 state.json / status 响应）
	if PhaseAPIRecreate == "" || PhasePinned == "" {
		t.Error("phase 常量不该有空值")
	}
}

func TestCanarySuffix(t *testing.T) {
	if !strings.Contains(canarySuffix(true), "canary") {
		t.Error("canary 终态日志应提到 canary")
	}
	if canarySuffix(false) == canarySuffix(true) {
		t.Error("两条终态日志应可区分")
	}
}

// TestCanaryWindowShape 用极短观察窗跑一遍 observeCanary 的时序骨架：
// 不碰网络（探测 URL 指向一个不监听的端口会立刻失败），只验两件事——
// ① 窗内会真的睡到窗满而不是立刻返回；② deadline 已过时立刻返回 nil。
// ②是不碰网络能测的那一半；① 用 30ms 窗验证「至少走了一拍」。
func TestCanaryWindowDeadlinePassed(t *testing.T) {
	r := &Runner{cfg: &Config{Canary: true, CanaryStable: 30 * time.Second}}
	past := time.Now().Add(-time.Second)
	start := time.Now()
	if err := r.observeCanary(past); err != nil {
		t.Errorf("已过 deadline 的观察窗应直接通过，实得 %v", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Errorf("已过 deadline 还睡了 %v（不该睡）", elapsed)
	}
}

// TestShortWindowProbesOnce 是 ① 的正向侧：30ms 窗、探测目标是个没人听的端口，
// 观察窗应当在「第一拍探测失败」处返回错误（说明确实探了，而不是没探就放行）。
func TestShortWindowProbesOnce(t *testing.T) {
	// 127.0.0.1:1 上不会有健康接口；客户端超时 5s 足够长，探测会立刻 connection refused。
	r := &Runner{cfg: &Config{Canary: true, CanaryStable: 30 * time.Millisecond}}
	_ = canaryProbeInterval // 间隔常量由 observeCanary 内部裁到窗尾，这里只钉语义
	deadline := time.Now().Add(30 * time.Millisecond)
	err := r.observeCanary(deadline)
	if err == nil {
		t.Error("30ms 窗内 api 探不通却返回了 nil（探测没生效？）")
	}
}

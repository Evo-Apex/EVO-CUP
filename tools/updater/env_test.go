// env_test.go 是 P30b 的单测：只测最值得测的那个纯函数——
// renderEnvFile（.env 两行改写 + digest pin 注释维护）。
//
// 为什么挑它：这条路径是唯一「写坏就把生产机器的镜像指针写废」的地方，
// 而它本身是纯文本进/文本出，不需要 docker、不需要 UDS、不需要 Linux，
// 一台开发机 `go test ./...` 就能盖住。canary 两段式那些分支要真容器才能验，
// 硬塞 mock 反而把测试写成假流水线。
//
// 纯 stdlib testing，无第三方断言库（本 module 零依赖是硬约束，见 README）。
package main

import (
	"strconv"
	"strings"
	"testing"
)

// 一份像真实服务器的 .env：键序打乱、带无关键、带一行尾部注释、
// 且镜像行下面已经有一条上一版的 pin 注释（幂等性要拿它验）。
const sampleEnv = `# ApexNexus compose 环境（人工维护）
COMPOSE_PROJECT_NAME=apexnexus
POSTGRES_PASSWORD=hunter2
API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.3.0
# pinned-api-digest=sha256:aaa1111111111111111111111111111111111111111111111111111111111111
WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.3.0
# pinned-web-digest=sha256:bbb2222222222222222222222222222222222222222222222222222222222222
GHCR_OWNER=ytmour
JWT_SECRET=supersecret
WEB_PORT=48773
`

// lineAt 取渲染结果第 i 行（0-based），越界返回 "<越界>" 让断言消息更可读。
func lineAt(lines []string, i int) string {
	if i < 0 || i >= len(lines) {
		return "<越界 " + strconv.Itoa(i) + ">"
	}
	return lines[i]
}

// withoutPrevLines 去掉 PREV_API_IMAGE / PREV_WEB_IMAGE 两行再比文本。
// 为什么要专门抹掉它们：PREV_* 记的是「这次动手前的旧值」，连续两次更新时
// 它天然会推进一格（第二次动手前的旧值就是第一次写进去的新值）。
// 拿全文相等去断言幂等会把正确行为误判成回归，所以幂等只对「稳定部分」断言。
func withoutPrevLines(s string) []string {
	out := []string{}
	for _, l := range strings.Split(strings.TrimRight(s, "\n"), "\n") {
		if strings.HasPrefix(l, "PREV_API_IMAGE=") || strings.HasPrefix(l, "PREV_WEB_IMAGE=") {
			continue
		}
		out = append(out, l)
	}
	return out
}

// withoutNoiseLines 在 withoutPrevLines 之上再抹掉 pin 注释行：
// 用来比「除了 pin 块以外，文件还有没有别的变化」——两步写入的中间态
// 天然没有 pin，拿它跟一次写好的结果直接比会差两行，那是预期而不是回归。
func withoutNoiseLines(s string) []string {
	out := []string{}
	for _, l := range withoutPrevLines(s) {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, pinAPICommentPrefix) || strings.HasPrefix(t, pinWebCommentPrefix) {
			continue
		}
		out = append(out, l)
	}
	return out
}

// sameLines 逐行比两个切片。
func sameLines(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// indexOf 返回首个前缀命中行的下标，找不到 -1。
func indexOf(lines []string, prefix string) int {
	for i, l := range lines {
		if strings.HasPrefix(l, prefix) {
			return i
		}
	}
	return -1
}

// TestRenderEnvFileRewritesTwoLines 是主干用例：两行镜像指针被换成新 tag，
// pin 注释跟着挪到新行下面，PREV_* 记下旧值，其它键与注释原样保留。
func TestRenderEnvFileRewritesTwoLines(t *testing.T) {
	out := renderEnvFile(sampleEnv,
		"ghcr.io/ytmour/apexnexus-api:1.3.0", "ghcr.io/ytmour/apexnexus-web:1.3.0",
		"ghcr.io/ytmour/apexnexus-api:1.4.0", "ghcr.io/ytmour/apexnexus-web:1.4.0",
		"sha256:ccc3333333333333333333333333333333333333333333333333333333333333",
		"sha256:ddd4444444444444444444444444444444444444444444444444444444444444",
	)
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")

	// 镜像行换新
	if got := lineAt(lines, indexOf(lines, "API_IMAGE=")); !strings.Contains(got, ":1.4.0") {
		t.Errorf("API_IMAGE 未换新: %q", got)
	}
	if got := lineAt(lines, indexOf(lines, "WEB_IMAGE=")); !strings.Contains(got, ":1.4.0") {
		t.Errorf("WEB_IMAGE 未换新: %q", got)
	}
	// PREV_* 记下动手前的旧值（契约 §4：仅回滚参考）
	if got := lineAt(lines, indexOf(lines, "PREV_API_IMAGE=")); got != "PREV_API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.3.0" {
		t.Errorf("PREV_API_IMAGE 不对: %q", got)
	}
	if got := lineAt(lines, indexOf(lines, "PREV_WEB_IMAGE=")); got != "PREV_WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.3.0" {
		t.Errorf("PREV_WEB_IMAGE 不对: %q", got)
	}
	// pin 两行成块贴在镜像行下方（契约 §14.1.2 的 dotenv 形状：
	// API_IMAGE / WEB_IMAGE 之后紧跟 pinned-api / pinned-web）
	webIdx := indexOf(lines, "WEB_IMAGE=")
	if indexOf(lines, "API_IMAGE=") < 0 || webIdx < 0 {
		t.Fatalf("镜像行丢了: \n%s", out)
	}
	if got := lineAt(lines, webIdx+1); got != pinAPICommentPrefix+"sha256:ccc3333333333333333333333333333333333333333333333333333333333333" {
		t.Errorf("pinned-api 没紧跟在镜像行下方: %q", got)
	}
	if got := lineAt(lines, webIdx+2); got != pinWebCommentPrefix+"sha256:ddd4444444444444444444444444444444444444444444444444444444444444" {
		t.Errorf("pinned-web 没紧跟在 pinned-api 之后: %q", got)
	}
	// 旧 pin 不能残留（sampleEnv 里原本各有一条）
	if n := strings.Count(out, "sha256:aaa"); n != 0 {
		t.Errorf("旧 api pin 残留 %d 次", n)
	}
	if n := strings.Count(out, "sha256:bbb"); n != 0 {
		t.Errorf("旧 web pin 残留 %d 次", n)
	}
	// 无关键与原有注释、以及 POSTGRES_PASSWORD/JWT_SECRET 这类敏感项都要原样在
	// （renderEnvFile 不做脱敏——脱敏只作用于子进程输出，.env 是真值所在）。
	for _, want := range []string{
		"COMPOSE_PROJECT_NAME=apexnexus",
		"POSTGRES_PASSWORD=hunter2",
		"JWT_SECRET=supersecret",
		"WEB_PORT=48773",
		"# ApexNexus compose 环境（人工维护）",
	} {
		if indexOf(lines, want) < 0 {
			t.Errorf("丢行 %q:\n%s", want, out)
		}
	}
	// 末尾必须有换行（.env 是人工编辑文件，末行无换行会让某些编辑器粘行）
	if !strings.HasSuffix(out, "\n") {
		t.Error("渲染结果缺尾换行")
	}
}

// TestRenderEnvFilePinIdempotent 是幂等性：同一份输入连渲染 N 次，
// 结果必须完全一致——pin 注释只有一条、不逐次下移、不叠行。
// 这是 E2 最容易写歪的地方：strip 与 insert 的顺序反过来就会叠层。
func TestRenderEnvFilePinIdempotent(t *testing.T) {
	const apiD = "sha256:eee5555555555555555555555555555555555555555555555555555555555555"
	const webD = "sha256:fff6666666666666666666666666666666666666666666666666666666666666"

	cur := sampleEnv
	for round := 1; round <= 5; round++ {
		oldAPI, oldWeb := "ghcr.io/ytmour/apexnexus-api:1.3.0", "ghcr.io/ytmour/apexnexus-web:1.3.0"
		if round > 1 {
			oldAPI, oldWeb = "ghcr.io/ytmour/apexnexus-api:1.4.0", "ghcr.io/ytmour/apexnexus-web:1.4.0"
		}
		next := renderEnvFile(cur, oldAPI, oldWeb,
			"ghcr.io/ytmour/apexnexus-api:1.4.0", "ghcr.io/ytmour/apexnexus-web:1.4.0", apiD, webD)
		if n := strings.Count(next, pinAPICommentPrefix); n != 1 {
			t.Fatalf("第 %d 轮：api pin 注释出现 %d 次（应恰好 1 次）\n%s", round, n, next)
		}
		if n := strings.Count(next, pinWebCommentPrefix); n != 1 {
			t.Fatalf("第 %d 轮：web pin 注释出现 %d 次（应恰好 1 次）\n%s", round, n, next)
		}
		// 不动点判定只看稳定部分（PREV_* 天然推进，见 withoutPrevLines 注释）。
		if round > 1 && !sameLines(withoutPrevLines(cur), withoutPrevLines(next)) {
			t.Fatalf("第 %d 轮不是不动点，说明每轮都在长东西:\n--- 上轮 ---\n%s\n--- 本轮 ---\n%s", round, cur, next)
		}
		cur = next
	}
}

// TestRenderEnvFileRollbackStripsPin 是回滚语义：digest 传空 → 剥旧 pin 不写新。
// 回滚把 .env 指回旧 tag，此刻没人知道旧 tag 对应哪个 digest，
// 留一条注释就是留一条谎。
func TestRenderEnvFileRollbackStripsPin(t *testing.T) {
	out := renderEnvFile(sampleEnv,
		"ghcr.io/ytmour/apexnexus-api:1.3.0", "ghcr.io/ytmour/apexnexus-web:1.3.0",
		"ghcr.io/ytmour/apexnexus-api:1.3.0", "ghcr.io/ytmour/apexnexus-web:1.3.0",
		"", "")
	for _, p := range []string{pinAPICommentPrefix, pinWebCommentPrefix} {
		if strings.Contains(out, p) {
			t.Errorf("digest 传空却仍留有 %s:\n%s", p, out)
		}
	}
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	if indexOf(lines, "API_IMAGE=") < 0 || indexOf(lines, "WEB_IMAGE=") < 0 {
		t.Errorf("剥 pin 时把镜像行也带走了:\n%s", out)
	}
}

// TestRenderEnvFileMissingKeys 覆盖「人工把两行删了 / .env 是空的」：
// setEnvKey 追加到文件尾，pin 注释仍贴在其后，不能 panic。
func TestRenderEnvFileMissingKeys(t *testing.T) {
	out := renderEnvFile("COMPOSE_PROJECT_NAME=apexnexus\n", "", "", "a:1.0.0", "b:1.0.0", "sha256:a1", "sha256:b2")
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	if indexOf(lines, "API_IMAGE=") < 0 {
		t.Fatalf("缺键场景没把 API_IMAGE 补上:\n%s", out)
	}
	webIdx := indexOf(lines, "WEB_IMAGE=")
	if webIdx < 0 {
		t.Fatalf("缺键场景没把 WEB_IMAGE 补上:\n%s", out)
	}
	if got := lineAt(lines, webIdx+1); got != pinAPICommentPrefix+"sha256:a1" {
		t.Errorf("补出来的镜像行下方缺 pinned-api: %q", got)
	}
	if got := lineAt(lines, webIdx+2); got != pinWebCommentPrefix+"sha256:b2" {
		t.Errorf("补出来的镜像行下方缺 pinned-web: %q", got)
	}
}

// TestRenderEnvFileSecondRunOnlyMovesPrev 验「更新窗口里连点两次」的真实语义：
// 第二次渲染时镜像行与 pin 注释都应当一字不变，唯一允许变化的是 PREV_*
// （它记的是「这次动手前的旧值」，第二次动手前的旧值就是第一次写进去的新值）。
// 之所以单独测这一条而不是直接比全文：PREV_* 天然会动，
// 拿全文相等去断言会把正确行为误判成回归。
func TestRenderEnvFileSecondRunOnlyMovesPrev(t *testing.T) {
	first := renderEnvFile(sampleEnv, "a:1.3.0", "b:1.3.0", "a:1.4.0", "b:1.4.0", "sha256:x", "sha256:y")
	second := renderEnvFile(first, "a:1.4.0", "b:1.4.0", "a:1.4.0", "b:1.4.0", "sha256:x", "sha256:y")

	a, b := withoutPrevLines(first), withoutPrevLines(second)
	if len(a) != len(b) {
		t.Fatalf("去掉 PREV_* 后行数不同（%d vs %d），说明有别的东西在长:\n%s\n---\n%s", len(a), len(b), first, second)
	}
	for i := range a {
		if a[i] != b[i] {
			t.Errorf("第 %d 行不一致: %q vs %q", i, a[i], b[i])
		}
	}
	// PREV_* 该跟着推进
	if !strings.Contains(second, "PREV_API_IMAGE=a:1.4.0") {
		t.Errorf("PREV_API_IMAGE 应推进到 a:1.4.0:\n%s", second)
	}
}

// TestStripPinCommentsHandlesIndentedDuplicates 验 strip 的防御面：
// 手工编辑留下的缩进 pin 行、重复 pin 行也要清干净。
func TestStripPinCommentsHandlesIndentedDuplicates(t *testing.T) {
	in := []string{
		"API_IMAGE=a:1.4.0",
		"  " + pinAPICommentPrefix + "sha256:old1",
		pinAPICommentPrefix + "sha256:old2",
		"WEB_IMAGE=b:1.4.0",
		pinWebCommentPrefix + "sha256:old3",
	}
	got := stripPinComments(in)
	if len(got) != 2 {
		t.Fatalf("strip 后应剩 2 行，实得 %d: %q", len(got), got)
	}
	if got[0] != "API_IMAGE=a:1.4.0" || got[1] != "WEB_IMAGE=b:1.4.0" {
		t.Errorf("strip 结果不对: %q", got)
	}
}

// TestRenderEnvFileTwoStepMatchesOneStep 验 P30b 的实际写入时序不腐坏文件：
// 真实流水线是两次 writeEnvImages —— ⑦ 步只换镜像行（digest 传空 → 剥旧 pin），
// ⑦f 步在新版跑起来后才带 digest 补 pin。本测试模拟这两步，断言最终文件与
// 「一次写好」的结果在稳定部分完全一致（PREV_* 因为记的是各自动手前的旧值，允许不同）。
func TestRenderEnvFileTwoStepMatchesOneStep(t *testing.T) {
	const apiD = "sha256:aaa9999999999999999999999999999999999999999999999999999999999999"
	const webD = "sha256:bbb8888888888888888888888888888888888888888888888888888888888888"

	// ⑦ 步：只换镜像行，pin 走空（顺带把上一版的 pin 剥掉）
	mid := renderEnvFile(sampleEnv, "a:1.3.0", "b:1.3.0", "a:1.4.0", "b:1.4.0", "", "")
	if strings.Contains(mid, pinAPICommentPrefix) || strings.Contains(mid, pinWebCommentPrefix) {
		t.Errorf("⑦ 步 digest 传空却仍有 pin 残留:\n%s", mid)
	}
	// ⑦f 步：新版已跑起来，带 digest 补 pin
	final := renderEnvFile(mid, "a:1.4.0", "b:1.4.0", "a:1.4.0", "b:1.4.0", apiD, webD)
	oneShot := renderEnvFile(sampleEnv, "a:1.3.0", "b:1.3.0", "a:1.4.0", "b:1.4.0", apiD, webD)

	if !sameLines(withoutNoiseLines(mid), withoutNoiseLines(oneShot)) {
		t.Errorf("⑦ 步中间态除了 pin 块之外不该有别的变化:\n%s\n---\n%s", mid, oneShot)
	}
	if !sameLines(withoutPrevLines(final), withoutPrevLines(oneShot)) {
		t.Errorf("两步结果与一次写好不一致:\n--- 两步 ---\n%s\n--- 一次 ---\n%s", final, oneShot)
	}
	if n := strings.Count(final, pinAPICommentPrefix) + strings.Count(final, pinWebCommentPrefix); n != 2 {
		t.Errorf("最终文件应恰好 2 行 pin，实得 %d:\n%s", n, final)
	}
}

// TestInsertPinBlockSingleSide 验单侧 digest：只给 api 时只写 pinned-api 一行，
// 不留一行空值的假注释（回滚到一半、或 manifest 少给一个 digest 时的防御）。
func TestInsertPinBlockSingleSide(t *testing.T) {
	out := renderEnvFile(sampleEnv, "a:1.3.0", "b:1.3.0", "a:1.4.0", "b:1.4.0", "sha256:only", "")
	if strings.Contains(out, pinWebCommentPrefix) {
		t.Errorf("web digest 为空却写了 pinned-web:\n%s", out)
	}
	if !strings.Contains(out, pinAPICommentPrefix+"sha256:only") {
		t.Errorf("缺 pinned-api:\n%s", out)
	}
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	webIdx := indexOf(lines, "WEB_IMAGE=")
	if got := lineAt(lines, webIdx+1); got != pinAPICommentPrefix+"sha256:only" {
		t.Errorf("pin 块没紧跟镜像行: %q", got)
	}
	if lineAt(lines, webIdx+2) != "GHCR_OWNER=ytmour" {
		t.Errorf("pin 块之后应接原文件的下一行，实得 %q", lineAt(lines, webIdx+2))
	}
}

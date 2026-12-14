package captcha

import (
	"strings"
	"testing"
	"time"
)

// fakeClock 让验证码的过期与「跨天」行为可以精确断言，不用 sleep。
type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time          { return c.t }
func (c *fakeClock) advance(d time.Duration) { c.t = c.t.Add(d) }

func newTestStore(opts Options) (*Store, *fakeClock) {
	clock := &fakeClock{t: time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)}
	store := New(opts)
	store.now = clock.now
	return store, clock
}

func TestIssueAndVerifyOnce(t *testing.T) {
	store, _ := newTestStore(Options{})
	id, code, svg := store.Issue("127.0.0.1")
	if id == "" || len(code) != DefaultCodeLength {
		t.Fatalf("issue 结果异常: id=%q code=%q", id, code)
	}
	if !strings.Contains(svg, "<svg") || !strings.Contains(svg, "</svg>") {
		t.Fatalf("SVG 渲染不完整: %q", svg[:min(len(svg), 80)])
	}
	if store.Size() != 1 {
		t.Fatalf("签发后应有 1 条记录，got %d", store.Size())
	}

	if err := store.Verify(id, code, "127.0.0.1"); err != nil {
		t.Fatalf("正确验证码应通过，got %v", err)
	}
	// 一次性：成功后再用同一 id 必须失效。
	if err := store.Verify(id, code, "127.0.0.1"); err != ErrNotFound {
		t.Fatalf("验证码应被消耗，got %v", err)
	}
}

func TestVerifyWrongCodeCountsAttempts(t *testing.T) {
	store, _ := newTestStore(Options{MaxAttempts: 3})
	id, code, _ := store.Issue("")

	for i := 0; i < 2; i++ {
		if err := store.Verify(id, "000000", ""); err != ErrMismatch {
			t.Fatalf("第 %d 次答错应返回 mismatch，got %v", i+1, err)
		}
	}
	if err := store.Verify(id, "000000", ""); err != ErrTooManyAttempts {
		t.Fatalf("超过次数上限应返回 too many，got %v", err)
	}
	// 达到上限后连正确码也不能再用（记录已被删除）。
	if err := store.Verify(id, code, ""); err != ErrNotFound {
		t.Fatalf("达到上限后应视为不存在，got %v", err)
	}
}

func TestVerifyExpired(t *testing.T) {
	store, clock := newTestStore(Options{TTL: time.Minute})
	id, code, _ := store.Issue("")

	clock.advance(61 * time.Second)
	if err := store.Verify(id, code, ""); err != ErrExpired {
		t.Fatalf("过期验证码应返回 expired，got %v", err)
	}
	if store.Size() != 0 {
		t.Fatalf("过期项应被清理，got %d", store.Size())
	}
}

func TestDevCodeAcceptsButStillNeedsID(t *testing.T) {
	store, _ := newTestStore(Options{DevCode: "12345"})

	if err := store.Verify("", "12345", ""); err != ErrNotFound {
		t.Fatalf("没有 id 时不应放行，got %v", err)
	}

	id, _, _ := store.Issue("")
	if err := store.Verify(id, "12345", ""); err != nil {
		t.Fatalf("固定答案 + 有效 id 应通过，got %v", err)
	}
	if err := store.Verify(id, "12345", ""); err != ErrNotFound {
		t.Fatalf("固定答案同样是一次性的，got %v", err)
	}
}

func TestSweepDropsExpiredEntries(t *testing.T) {
	store, clock := newTestStore(Options{TTL: time.Minute})
	for i := 0; i < 5; i++ {
		store.Issue("")
	}
	clock.advance(2 * time.Minute)
	// 触发一次 sweep（每 sweepEvery 次签发清理一次）。
	for i := 0; i < sweepEvery; i++ {
		store.Issue("")
	}
	// 只剩本轮新签发的 sweepEvery 条，之前 5 条过期项都被清掉。
	if store.Size() != sweepEvery {
		t.Fatalf("过期项未被清理，got %d", store.Size())
	}
}

func TestSignupGuardDailyLimit(t *testing.T) {
	guard := NewSignupGuard(2)
	clock := &fakeClock{t: time.Date(2026, 12, 11, 23, 0, 0, 0, time.UTC)}
	guard.now = clock.now

	if !guard.Allow("1.1.1.1") {
		t.Fatal("首次应放行")
	}
	guard.Record("1.1.1.1")
	guard.Record("1.1.1.1")
	if guard.Allow("1.1.1.1") {
		t.Fatal("达到日配额后应拒绝")
	}
	if !guard.Allow("2.2.2.2") {
		t.Fatal("其它 IP 不受影响")
	}
	// 跨天（UTC）重置。
	clock.advance(2 * time.Hour)
	if !guard.Allow("1.1.1.1") {
		t.Fatal("跨天后应重新放行")
	}
	if guard.Count("1.1.1.1") != 0 {
		t.Fatalf("跨天后计数应清零，got %d", guard.Count("1.1.1.1"))
	}
}

func TestSignupGuardUnlimitedAndNilSafe(t *testing.T) {
	if !NewSignupGuard(0).Allow("1.1.1.1") {
		t.Fatal("limit=0 表示不限制")
	}
	var guard *SignupGuard
	if !guard.Allow("1.1.1.1") {
		t.Fatal("nil guard 不应拦截")
	}
	guard.Record("1.1.1.1") // 不应 panic
}

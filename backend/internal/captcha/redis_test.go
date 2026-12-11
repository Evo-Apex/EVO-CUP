package captcha

import (
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

// deadRedis 指向一个必然连不上的端口：用来验证「Redis 挂了注册也不能挂」。
func deadRedis(t *testing.T) *redis.Client {
	t.Helper()
	return redis.NewClient(&redis.Options{
		Addr:         "127.0.0.1:1",
		DialTimeout:  100 * time.Millisecond,
		ReadTimeout:  100 * time.Millisecond,
		WriteTimeout: 100 * time.Millisecond,
		MaxRetries:   -1, // 不重试，失败立刻回落
	})
}

func TestRedisStoreFallsBackToMemory(t *testing.T) {
	store := NewRedisStore(deadRedis(t), Options{})

	id, code, svg := store.Issue("127.0.0.1")
	if id == "" || len(code) != DefaultCodeLength || svg == "" {
		t.Fatalf("Redis 不可用时也应签发成功，got id=%q code=%q len(svg)=%d", id, code, len(svg))
	}
	// 兜底路径写的是内存，本实例必须能校验通过（一次性）。
	if err := store.Verify(id, code, "127.0.0.1"); err != nil {
		t.Fatalf("兜底校验应通过，got %v", err)
	}
	if err := store.Verify(id, code, "127.0.0.1"); err != ErrNotFound {
		t.Fatalf("一次性语义应保留，got %v", err)
	}
	if store.count() != 0 {
		t.Fatalf("成功后兜底记录应被删除，got %d", store.count())
	}
}

func TestRedisStoreNilClientUsesMemory(t *testing.T) {
	store := NewRedisStore(nil, Options{DevCode: "12345"})
	id, _, _ := store.Issue("")
	if err := store.Verify(id, "12345", ""); err != nil {
		t.Fatalf("nil client 应等价内存实现，got %v", err)
	}
}

func TestRedisSignupGuardFallsBack(t *testing.T) {
	guard := NewRedisSignupGuard(deadRedis(t), 2)
	if !guard.Allow("1.1.1.1") {
		t.Fatal("首次应放行")
	}
	guard.Record("1.1.1.1")
	guard.Record("1.1.1.1")
	if guard.Allow("1.1.1.1") {
		t.Fatal("达到配额后应拒绝")
	}
	if guard.Count("1.1.1.1") != 2 {
		t.Fatalf("兜底计数应为 2，got %d", guard.Count("1.1.1.1"))
	}
	if !guard.Allow("2.2.2.2") {
		t.Fatal("其它 IP 不受影响")
	}
}

func TestRedisSignupGuardUnlimited(t *testing.T) {
	guard := NewRedisSignupGuard(nil, 0)
	if !guard.Allow("1.1.1.1") {
		t.Fatal("limit=0 应不限制")
	}
	guard.Record("1.1.1.1") // 不应 panic
	if guard.Count("1.1.1.1") != 0 {
		t.Fatal("limit=0 时不应计数")
	}
}

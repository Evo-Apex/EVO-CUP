package service

import (
	"context"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

// 缓存侧只测「不启用 / 连不上」两条降级路径：这两条一旦破了，线上会从"慢"变成"错"。
// 真实读写行为靠压测与手工验证（需要 Redis 实例，单测不依赖外部服务）。

func TestCacheNilIsDisabled(t *testing.T) {
	var cache *Cache
	if cache.Enabled() {
		t.Fatal("nil cache should be disabled")
	}
	if cache.GetJSON(context.Background(), "k", &struct{}{}) {
		t.Fatal("nil cache should always miss")
	}
	if cache.Version(context.Background(), cacheNSList) != "" {
		t.Fatal("nil cache version should be empty")
	}
	cache.Bump(context.Background(), cacheNSList) // 不应 panic
	cache.Delete(context.Background(), "k")

	svc := &Service{}
	svc.SetCache(nil)
	if svc.cacheOn() {
		t.Fatal("service without cache should report cache off")
	}
}

func TestCacheUnreachableDegradesQuietly(t *testing.T) {
	client := redis.NewClient(&redis.Options{
		Addr:         "127.0.0.1:1", // 必然连不上
		DialTimeout:  10 * time.Millisecond,
		ReadTimeout:  10 * time.Millisecond,
		WriteTimeout: 10 * time.Millisecond,
		MaxRetries:   -1,
	})
	defer client.Close()

	cache := NewCache(client)
	if cache == nil {
		t.Fatal("NewCache should keep a non-nil client")
	}

	started := time.Now()
	if cache.GetJSON(context.Background(), "missing", &struct{}{}) {
		t.Fatal("unreachable redis must miss")
	}
	if err := cache.SetJSON(context.Background(), "k", map[string]int{"a": 1}, time.Second); err == nil {
		t.Fatal("unreachable redis must report a write error for callers to ignore")
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("degraded path too slow: %v", elapsed)
	}

	// 连续失败后应熔断，避免每个请求都白等一个超时窗口。
	for i := 0; i < cacheFailThreshold; i++ {
		cache.GetJSON(context.Background(), "missing", &struct{}{})
	}
	if cache.Enabled() {
		t.Fatal("cache should be cooling down after repeated failures")
	}
}

func TestNormalizeTournamentPage(t *testing.T) {
	cases := []struct {
		limit, offset         int
		wantLimit, wantOffset int
	}{
		{0, 0, defaultTournamentLimit, 0},
		{-3, -1, defaultTournamentLimit, 0},
		{1, 0, 1, 0},
		{50, 1000, 50, 1000},
		{999, 5000, maxTournamentLimit, maxTournamentOffset},
	}
	for _, tc := range cases {
		gotLimit, gotOffset := normalizeTournamentPage(tc.limit, tc.offset)
		if gotLimit != tc.wantLimit || gotOffset != tc.wantOffset {
			t.Fatalf("limit=%d offset=%d → (%d,%d), want (%d,%d)",
				tc.limit, tc.offset, gotLimit, gotOffset, tc.wantLimit, tc.wantOffset)
		}
	}
}

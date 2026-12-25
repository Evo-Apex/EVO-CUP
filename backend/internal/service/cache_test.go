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

	cache := NewCache(client, cacheL1TTLDefault)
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
		// 波 P103：cap 从 50 拆到 5000，这行验证「超上限才收到上限」——
		// limit=999 现在合法（原样透传），999999 才被收到 maxTournamentLimit。
		{999, 5000, 999, maxTournamentOffset},
		{999999, 5000, maxTournamentLimit, maxTournamentOffset},
	}
	for _, tc := range cases {
		gotLimit, gotOffset := normalizeTournamentPage(tc.limit, tc.offset)
		if gotLimit != tc.wantLimit || gotOffset != tc.wantOffset {
			t.Fatalf("limit=%d offset=%d → (%d,%d), want (%d,%d)",
				tc.limit, tc.offset, gotLimit, gotOffset, tc.wantLimit, tc.wantOffset)
		}
	}
}

// ---------------------------------------------------------------------------
// 进程内 L1（v10）：挡在 Redis 之前的 200ms 缓存
// ---------------------------------------------------------------------------

// deadClient 返回一个「必然连不上」的 Redis 客户端，用来证明 L1 命中时根本不碰 Redis。
func deadClient(t *testing.T) *redis.Client {
	t.Helper()
	client := redis.NewClient(&redis.Options{
		Addr:         "127.0.0.1:1",
		DialTimeout:  10 * time.Millisecond,
		ReadTimeout:  10 * time.Millisecond,
		WriteTimeout: 10 * time.Millisecond,
		MaxRetries:   -1,
	})
	t.Cleanup(func() { client.Close() })
	return client
}

func TestLocalCacheRespectsTTL(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	local := newLocalCache(cacheL1TTLDefault)
	if local == nil {
		t.Fatal("200ms TTL 应启用 L1")
	}

	local.put("k", []byte(`{"v":1}`), now)
	if raw, ok := local.get("k", now); !ok || string(raw) != `{"v":1}` {
		t.Fatalf("TTL 内应命中，got %q / %v", raw, ok)
	}

	// 恰好到 TTL 边界即视为过期（与 Redis 的 TTL 语义一致）。
	if _, ok := local.get("k", now.Add(cacheL1TTLDefault)); ok {
		t.Fatal("到达 TTL 后不应命中")
	}
	// 惰性删除：过期项读一次就没了。
	if _, ok := local.get("k", now.Add(cacheL1TTLDefault+time.Millisecond)); ok {
		t.Fatal("过期项不应再次命中")
	}

	if newLocalCache(0) != nil {
		t.Fatal("TTL=0 应表示关闭 L1（返回 nil）")
	}
}

func TestLocalCacheSweepAndDropPrefix(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	local := newLocalCache(cacheL1TTLDefault)

	local.put("tlist:1::all:50:0", []byte(`[]`), now)
	local.put("pstand:1:all:50", []byte(`[]`), now)
	local.put("tdetail:t1", []byte(`{}`), now)
	local.put("gen:tlist", []byte(`1`), now)

	// 只删某个命名空间下的载荷，别的命名空间必须留着。
	local.dropPrefix(cacheNSList + ":")
	if _, ok := local.get("tlist:1::all:50:0", now); ok {
		t.Fatal("tlist 载荷应被 dropPrefix 清掉")
	}
	if _, ok := local.get("gen:tlist", now); !ok {
		t.Fatal("版本号 key 不属于 tlist: 前缀，不应被清")
	}
	if _, ok := local.get("pstand:1:all:50", now); !ok {
		t.Fatal("其他命名空间的载荷不应被清")
	}

	// 过期清扫：TTL 之后全部回收，防止 map 无限增长。
	removed := local.sweep(now.Add(cacheL1TTLDefault + time.Second))
	if removed == 0 {
		t.Fatal("sweep 应清掉过期项")
	}
	if _, ok := local.get("pstand:1:all:50", now.Add(cacheL1TTLDefault+time.Second)); ok {
		t.Fatal("sweep 之后不应命中")
	}
}

func TestCacheL1ServesReadsWithoutRedis(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	cache := NewCache(deadClient(t), cacheL1TTLDefault)
	cache.now = func() time.Time { return now }

	if got := cache.LocalTTL(); got != cacheL1TTLDefault {
		t.Fatalf("LocalTTL 应为 %s，got %s", cacheL1TTLDefault, got)
	}

	// 手动填 L1：如果 GetJSON 先去问了（连不上的）Redis，这里必然拿不到。
	cache.local.put("tlist:1::all:50:0", []byte(`{"cached":true}`), now)

	var out struct {
		Cached bool `json:"cached"`
	}
	if !cache.GetJSON(context.Background(), "tlist:1::all:50:0", &out) {
		t.Fatal("L1 命中应直接返回，不应依赖 Redis 是否可用")
	}
	if !out.Cached {
		t.Fatalf("反序列化结果不对：%+v", out)
	}

	// 过了 200ms 就必须回落 Redis（这里 Redis 不可用 → 未命中），
	// 保证 L1 不会把旧数据无限期留在进程里。
	now = now.Add(cacheL1TTLDefault + time.Millisecond)
	var expired struct {
		Cached bool `json:"cached"`
	}
	if cache.GetJSON(context.Background(), "tlist:1::all:50:0", &expired) {
		t.Fatal("L1 过期后不该再命中")
	}
}

func TestCacheWriteInvalidationClearsLocal(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	cache := NewCache(deadClient(t), cacheL1TTLDefault)
	cache.now = func() time.Time { return now }

	cache.local.put("tlist:9::all:50:0", []byte(`[]`), now)
	cache.local.put("gen:tlist", []byte(`9`), now)
	cache.local.put("tdetail:t1", []byte(`{}`), now)
	cache.local.put("tstand:t1", []byte(`{}`), now)
	cache.local.put("pstand:9:all:50", []byte(`[]`), now)

	// 写操作：版本号 +1（列表类）与精确 DEL（单实体）。
	cache.Bump(context.Background(), cacheNSList)
	cache.Delete(context.Background(), cacheNSDetail+":t1", cacheNSStand+":t1")

	for _, key := range []string{"tlist:9::all:50:0", "gen:tlist", "tdetail:t1", "tstand:t1"} {
		if _, ok := cache.local.get(key, now); ok {
			t.Fatalf("%s 应被写失效清掉（否则写完还读旧值）", key)
		}
	}
	// 别的命名空间不受影响。
	if _, ok := cache.local.get("pstand:9:all:50", now); !ok {
		t.Fatal("Bump(tlist) 不应牵连同级其它命名空间")
	}
}

func TestCacheL1CanBeDisabled(t *testing.T) {
	cache := NewCache(deadClient(t), 0)
	if cache == nil {
		t.Fatal("NewCache 应保留客户端")
	}
	if cache.LocalTTL() != 0 {
		t.Fatalf("LocalTTL 应为 0（L1 关闭），got %s", cache.LocalTTL())
	}
	// L1 关闭时 local 为 nil，所有本地读写都是空操作（nil 保护）。
	cache.local.put("anything", []byte(`{}`), time.Now())
	if _, ok := cache.local.get("anything", time.Now()); ok {
		t.Fatal("L1 关闭时不应命中本地缓存")
	}
	var out map[string]int
	if cache.GetJSON(context.Background(), "anything", &out) {
		t.Fatal("L1 关闭且 Redis 不可用时应未命中")
	}
}

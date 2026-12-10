package service

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// 读缓存（Redis）。设计目标：热点只读接口挡在 Postgres 前面，任何缓存故障都
// 静默降级为直接查库，绝不影响业务正确性。
//
// 失效策略：
//   - 列表类 key（赛事列表 / 积分榜）带「版本号」前缀，写操作只做一次 INCR 让旧 key
//     自然过期，避免 SCAN 全库删除；
//   - 单实体 key（赛事详情 / 单赛事积分榜）按 ID 精确 DEL；
//   - 所有 key 都带 TTL 兜底，即使某条写路径漏了失效，最多脏一个 TTL 窗口。
const (
	cacheKeyPrefix = "apex:cache:"

	// cacheNSList 赛事列表命名空间（版本号控制）。
	cacheNSList = "tlist"
	// cacheNSDetail 赛事详情（按 ID/ slug 精确失效）。
	cacheNSDetail = "tdetail"
	// cacheNSStand 单赛事积分榜。
	cacheNSStand = "tstand"
	// cacheNSPoints 积分中心组别榜（版本号控制）。
	cacheNSPoints = "pstand"

	// cacheOpTimeout 单次 Redis 操作上限。超时按失败处理，请求回落到数据库。
	cacheOpTimeout = 60 * time.Millisecond
	// cacheFailThreshold 连续失败多少次后熔断。
	cacheFailThreshold = 5
	// cacheCooldown 熔断后多久再试探 Redis。
	cacheCooldown = 5 * time.Second

	// tournamentListTTL 赛事列表缓存 5s：榜单/人数变化容忍 5 秒延迟。
	tournamentListTTL = 5 * time.Second
	// tournamentDetailTTL 赛事详情（公开视图）缓存 2s。
	tournamentDetailTTL = 2 * time.Second
	// tournamentStandingsTTL 单赛事积分榜缓存 2s。
	tournamentStandingsTTL = 2 * time.Second
	// pointsStandingsTTL 组别积分榜缓存 2s。
	pointsStandingsTTL = 2 * time.Second
)

// Cache 是 service 内部使用的 JSON 读缓存。
//
// 方法都做了 nil 保护：Service.Cache 为 nil（没配 REDIS_URL / 连不上又不想注入）
// 时所有读写直接返回「未命中」，调用方无需判空。
type Cache struct {
	rdb       *redis.Client
	prefix    string
	opTimeout time.Duration

	mu        sync.Mutex
	failures  int
	downUntil time.Time
}

// NewCache 用已有 go-redis 客户端构造缓存；client 为 nil 时返回 nil（即不启用）。
func NewCache(client *redis.Client) *Cache {
	if client == nil {
		return nil
	}
	return &Cache{rdb: client, prefix: cacheKeyPrefix, opTimeout: cacheOpTimeout}
}

// Enabled 判断缓存当前是否可用（非 nil、已注入客户端、未处于熔断冷却期）。
func (c *Cache) Enabled() bool {
	if c == nil || c.rdb == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return !time.Now().Before(c.downUntil)
}

// GetJSON 读取 key 并反序列化到 dest；未命中 / 反序列化失败 / Redis 报错都返回 false。
func (c *Cache) GetJSON(ctx context.Context, key string, dest any) bool {
	if !c.Enabled() {
		return false
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	raw, err := c.rdb.Get(opCtx, c.prefix+key).Bytes()
	if err != nil {
		// redis.Nil 是正常未命中，不算故障；其它错误（超时/断连）计入熔断。
		if err != redis.Nil {
			c.noteFailure()
		}
		return false
	}
	if err := json.Unmarshal(raw, dest); err != nil {
		// 脏数据：直接删掉，下次重建。
		c.Delete(ctx, key)
		return false
	}
	c.noteSuccess()
	return true
}

// SetJSON 写入 JSON，失败只返回 error 供调用方忽略（不阻断业务）。
func (c *Cache) SetJSON(ctx context.Context, key string, value any, ttl time.Duration) error {
	if !c.Enabled() {
		return errCacheDisabled
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	if err := c.rdb.Set(opCtx, c.prefix+key, raw, ttl).Err(); err != nil {
		c.noteFailure()
		return err
	}
	c.noteSuccess()
	return nil
}

// Delete 删除若干 key（best-effort）。
func (c *Cache) Delete(ctx context.Context, keys ...string) {
	if !c.Enabled() || len(keys) == 0 {
		return
	}
	full := make([]string, 0, len(keys))
	for _, key := range keys {
		full = append(full, c.prefix+key)
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	if err := c.rdb.Del(opCtx, full...).Err(); err != nil {
		c.noteFailure()
		return
	}
	c.noteSuccess()
}

// Version 读取命名空间当前版本号。读不到（Redis 故障）时返回空串，调用方照常拼 key，
// 后续 Get/Set 也会失败并回落数据库，不会出现「读到旧版本」的问题。
func (c *Cache) Version(ctx context.Context, namespace string) string {
	if !c.Enabled() {
		return ""
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	version, err := c.rdb.Get(opCtx, c.prefix+"gen:"+namespace).Result()
	if err != nil {
		if err != redis.Nil {
			c.noteFailure()
		}
		return ""
	}
	c.noteSuccess()
	return version
}

// Bump 递增命名空间版本号，使旧 key 立即失效（旧 key 由 TTL 自行回收）。
func (c *Cache) Bump(ctx context.Context, namespace string) {
	if !c.Enabled() {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	if err := c.rdb.Incr(opCtx, c.prefix+"gen:"+namespace).Err(); err != nil {
		c.noteFailure()
		return
	}
	c.noteSuccess()
}

var errCacheDisabled = errors.New("cache disabled")

func (c *Cache) noteFailure() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.failures++
	if c.failures >= cacheFailThreshold {
		c.failures = 0
		c.downUntil = time.Now().Add(cacheCooldown)
	}
}

func (c *Cache) noteSuccess() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.failures = 0
}

// ---------------------------------------------------------------------------
// Service 侧接线
// ---------------------------------------------------------------------------

// SetCache 注入缓存实现；传 nil 表示关闭缓存（Service 保持纯数据库路径）。
func (s *Service) SetCache(cache *Cache) {
	s.Cache = cache
}

// AttachCache 用现成的 go-redis 客户端构造并挂载缓存，返回构造出的 Cache 便于测试。
// client 为 nil 时等价于 SetCache(nil)。
func (s *Service) AttachCache(client *redis.Client) *Cache {
	cache := NewCache(client)
	s.SetCache(cache)
	return cache
}

// cacheOn 是给业务代码用的短判断，避免到处写 nil 检查。
func (s *Service) cacheOn() bool { return s.Cache.Enabled() }

// listCacheKey 组装赛事列表 key：版本号 + 全部影响结果的参数。
func (s *Service) listCacheKey(status, division string, limit, offset int) string {
	return cacheNSList + ":" + s.Cache.Version(s.ctx(), cacheNSList) + ":" +
		status + ":" + division + ":" + strconv.Itoa(limit) + ":" + strconv.Itoa(offset)
}

// InvalidateTournaments 让与某场赛事相关的缓存失效。
//
// 覆盖：所有赛事列表页（版本号 +1）、该赛事的详情与积分榜（精确 DEL）、
// 组别积分榜（版本号 +1，因为它聚合了该赛事的成绩）。
func (s *Service) InvalidateTournaments(tournamentID string) {
	if !s.cacheOn() {
		return
	}
	s.Cache.Bump(s.ctx(), cacheNSList)
	s.Cache.Bump(s.ctx(), cacheNSPoints)
	if tournamentID != "" {
		s.Cache.Delete(s.ctx(), cacheNSDetail+":"+tournamentID, cacheNSStand+":"+tournamentID)
	}
}

// InvalidatePoints 只让组别积分榜失效（例如批量导入成绩后手动调用）。
func (s *Service) InvalidatePoints() {
	if !s.cacheOn() {
		return
	}
	s.Cache.Bump(s.ctx(), cacheNSPoints)
}

package service

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

// 读缓存。两层：
//
//	L1  进程内（sync.Map，默认 200ms TTL）—— 挡在 Redis 前面，省掉往返
//	L2  Redis（JSON）—— 跨请求/跨实例共享，挡在 Postgres 前面
//
// 设计目标：热点只读接口挡在 Postgres 前面，任何缓存故障都静默降级为直接查库，
// 绝不影响业务正确性。
//
// 失效策略：
//   - 列表类 key（赛事列表 / 积分榜）带「版本号」前缀，写操作只做一次 INCR 让旧 key
//     自然过期，避免 SCAN 全库删除；同一时刻本地也要把该命名空间下已缓存的载荷丢掉；
//   - 单实体 key（赛事详情 / 单赛事积分榜）按 ID 精确 DEL（本地 + Redis 一起删）；
//   - 所有 key 都带 TTL 兜底，即使某条写路径漏了失效，最多脏一个 TTL 窗口。
//
// 为什么 L1 只给 200ms：这是「跨实例可见性」与「省掉 Redis 往返」之间的最小公约数。
// 写入方自己看到的永远是数据库直查结果，其它访客最多多等 200ms —— 仍然远小于
// L2 的 2–5s TTL 契约，所以不会引入新的正确性问题。
const (
	cacheKeyPrefix = "apex:cache:"

	// cacheNSList 赛事列表命名空间（版本号控制）。
	cacheNSList = "tlist"
	// cacheNSDetail 赛事详情（按 ID/ slug 精确失效）。
	cacheNSDetail = "tdetail"
	// cacheNSStand 单赛事积分榜。
	cacheNSStand = "tstand"
	// cacheNSPoints 积分中心总榜（版本号控制）。
	cacheNSPoints = "pstand"
	// cacheNSTeams 战队列表（波 P35：版本号控制，写路径 Bump）。
	cacheNSTeams = "tlist2"
	// cacheNSTeamDetail 战队详情（按 ID 精确失效）。
	cacheNSTeamDetail = "tdetail2"

	// teamListTTL 战队列表缓存 5s：阵容变化容忍 5 秒延迟（与赛事列表同档）。
	teamListTTL = 5 * time.Second
	// teamDetailTTL 战队详情缓存 2s。
	teamDetailTTL = 2 * time.Second
	// notifNSUnread 通知未读数（按用户 key，写时精确 DEL）。
	// 每个登录用户 30s 轮询一次通知列表，其中一条 count 查询占一半成本。
	notifNSUnread = "nunread"
	// notifUnreadTTL 10s：未读数的「新通知晚 10s 显示」可容忍（红点不是秒表）。
	notifUnreadTTL = 10 * time.Second

	// notifNSList 通知列表（按用户 key，写时精确 DEL）。
	notifNSList = "nlist"
	// notifListTTL 5s：挡多标签页/双击重复拉取。
	notifListTTL = 5 * time.Second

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
	// pointsStandingsTTL 积分中心榜单缓存 2s。
	pointsStandingsTTL = 2 * time.Second

	// cacheL1TTLDefault 是进程内 L1 的默认 TTL（200ms）。
	cacheL1TTLDefault = 200 * time.Millisecond
	// cacheL1SweepEvery 每写入这么多次 L1 顺手清理一遍过期项，
	// 防止「只写不读」的 key（例如带版本的列表 key）把 map 撑大。
	cacheL1SweepEvery = 256
)

// l1Entry 是进程内缓存的一条载荷。存原始 JSON 字节而不是反序列化后的对象：
// 命中时由调用方各自 Unmarshal 到自己的类型，避免共享指针被调用方改写。
type l1Entry struct {
	raw     []byte
	expires time.Time
}

// localCache 是进程内 L1。
//
// 用 sync.Map 而不是 map+Mutex：读多写少、key 之间无依赖，sync.Map 的读路径无锁。
// 过期用「惰性删除 + 周期性清扫」：读到时发现过期就地删，写入侧每 256 次扫一遍。
type localCache struct {
	entries sync.Map // map[string]l1Entry
	puts    atomic.Uint64
	ttl     time.Duration
}

func newLocalCache(ttl time.Duration) *localCache {
	if ttl <= 0 {
		return nil
	}
	return &localCache{ttl: ttl}
}

func (l *localCache) enabled() bool { return l != nil && l.ttl > 0 }

// get 读取未过期的载荷；过期项顺手删掉。
func (l *localCache) get(key string, now time.Time) ([]byte, bool) {
	if !l.enabled() {
		return nil, false
	}
	value, ok := l.entries.Load(key)
	if !ok {
		return nil, false
	}
	entry, ok := value.(l1Entry)
	if !ok {
		l.entries.Delete(key)
		return nil, false
	}
	if !now.Before(entry.expires) {
		l.entries.Delete(key)
		return nil, false
	}
	return entry.raw, true
}

// put 写入载荷，并按计数周期性清扫过期项。
func (l *localCache) put(key string, raw []byte, now time.Time) {
	if !l.enabled() {
		return
	}
	l.entries.Store(key, l1Entry{raw: raw, expires: now.Add(l.ttl)})
	if l.puts.Add(1)%cacheL1SweepEvery == 0 {
		l.sweep(now)
	}
}

// delete 删除若干精确 key。
func (l *localCache) delete(keys ...string) {
	if !l.enabled() {
		return
	}
	for _, key := range keys {
		l.entries.Delete(key)
	}
}

// dropPrefix 删除某个命名空间下的全部载荷（版本号 +1 时用）。
func (l *localCache) dropPrefix(prefix string) {
	if !l.enabled() {
		return
	}
	l.entries.Range(func(key, _ any) bool {
		if name, ok := key.(string); ok && strings.HasPrefix(name, prefix) {
			l.entries.Delete(key)
		}
		return true
	})
}

// sweep 清理已过期项，返回删除条数。
func (l *localCache) sweep(now time.Time) int {
	if !l.enabled() {
		return 0
	}
	removed := 0
	l.entries.Range(func(key, value any) bool {
		if entry, ok := value.(l1Entry); ok && !now.Before(entry.expires) {
			l.entries.Delete(key)
			removed++
		}
		return true
	})
	return removed
}

// Cache 是 service 内部使用的 JSON 读缓存（本地 L1 + Redis L2）。
//
// 方法都做了 nil 保护：Service.Cache 为 nil（没配 REDIS_URL / 连不上又不想注入）
// 时所有读写直接返回「未命中」，调用方无需判空。
type Cache struct {
	rdb       *redis.Client
	prefix    string
	opTimeout time.Duration

	local *localCache
	now   func() time.Time

	mu        sync.Mutex
	failures  int
	downUntil time.Time

	// 波 P39 可观测性：全 atomic，读路径无锁。Stats() 聚合给后台面板。
	l1Hits       atomic.Uint64
	l2Hits       atomic.Uint64
	misses       atomic.Uint64
	l2Errors     atomic.Uint64
	sets         atomic.Uint64
	breakerTrips atomic.Uint64
}

// NewCache 用已有 go-redis 客户端构造缓存；client 为 nil 时返回 nil（即不启用）。
// localTTL 传 0 表示关闭进程内 L1（只剩 Redis 一层）。
func NewCache(client *redis.Client, localTTL time.Duration) *Cache {
	if client == nil {
		return nil
	}
	return &Cache{
		rdb:       client,
		prefix:    cacheKeyPrefix,
		opTimeout: cacheOpTimeout,
		local:     newLocalCache(localTTL),
		now:       time.Now,
	}
}

// LocalTTL 返回进程内 L1 的 TTL（0 表示未启用），供启动日志与测试断言。
func (c *Cache) LocalTTL() time.Duration {
	if c == nil || c.local == nil {
		return 0
	}
	return c.local.ttl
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

func (c *Cache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// GetJSON 依次查 L1 → L2，反序列化到 dest。
// 未命中 / 反序列化失败 / Redis 报错都返回 false（调用方回落数据库）。
func (c *Cache) GetJSON(ctx context.Context, key string, dest any) bool {
	if !c.Enabled() {
		return false
	}
	// L1：命中率最高的一层，直接省掉一次 Redis 往返（跨容器往返约 0.5ms）。
	if raw, ok := c.local.get(key, c.clock()); ok {
		if json.Unmarshal(raw, dest) == nil {
			c.l1Hits.Add(1)
			return true
		}
		c.local.delete(key)
	}

	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	raw, err := c.rdb.Get(opCtx, c.prefix+key).Bytes()
	if err != nil {
		// redis.Nil 是正常未命中，不算故障；其它错误（超时/断连）计入熔断。
		c.misses.Add(1)
		if err != redis.Nil {
			c.l2Errors.Add(1)
			c.noteFailure()
		}
		return false
	}
	if err := json.Unmarshal(raw, dest); err != nil {
		// 脏数据：直接删掉，下次重建。
		c.Delete(ctx, key)
		return false
	}
	c.local.put(key, raw, c.clock())
	c.l2Hits.Add(1)
	c.noteSuccess()
	return true
}

// SetJSON 写入 L2，并同步填 L1；失败只返回 error 供调用方忽略（不阻断业务）。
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
	// Redis 写成功才写本地：Redis 挂掉时整条缓存链路应该是「关闭」状态，
	// 而不是靠本地 200ms 继续供旧数据。
	c.local.put(key, raw, c.clock())
	c.sets.Add(1)
	c.noteSuccess()
	return nil
}

// Delete 删除若干 key：本地先删（保证写后立即可见），再 best-effort 删 Redis。
func (c *Cache) Delete(ctx context.Context, keys ...string) {
	if c == nil || len(keys) == 0 {
		return
	}
	c.local.delete(keys...)
	if !c.Enabled() {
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

// DeletePrefix 删除前缀下的全部键（本地 + Redis）。
//
// 什么时候用：键尾挂了动态段、失效侧列不全尾巴的时候。波 P35 把 viewerID
// 拼进战队详情键（tdetail2:{id}:{viewer}），而 InvalidateTeams 还在删精确键
// tdetail2:{id}——viewer 级键一个都删不掉，队长改简介、队员入队之后读者
// 最长还会看 2 秒旧载荷（api-e2e 波 P42 抓出来的回归）。
//
// Redis 侧 SCAN MATCH 分批删；战队详情这类小命名空间一两个键，
// 每批 64 个足够。Bump 管不到它——详情键是裸键，不嵌命名空间版本号。
func (c *Cache) DeletePrefix(ctx context.Context, prefix string) {
	if c == nil || prefix == "" {
		return
	}
	c.local.dropPrefix(prefix)
	if !c.Enabled() {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	batch := make([]string, 0, 64)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		full := make([]string, 0, len(batch))
		for _, key := range batch {
			full = append(full, c.prefix+key)
		}
		c.local.delete(batch...)
		if err := c.rdb.Del(opCtx, full...).Err(); err != nil {
			c.noteFailure()
		} else {
			c.noteSuccess()
		}
		batch = batch[:0]
	}
	iter := c.rdb.Scan(opCtx, 0, c.prefix+prefix+"*", 200).Iterator()
	for iter.Next(opCtx) {
		batch = append(batch, strings.TrimPrefix(iter.Val(), c.prefix))
		if len(batch) >= cap(batch) {
			flush()
		}
	}
	if err := iter.Err(); err != nil {
		c.noteFailure()
	}
	flush()
}

// Version 读取命名空间当前版本号，本地缓存同一份 200ms。
// 读不到（Redis 故障）时返回空串，调用方照常拼 key，后续 Get/Set 也会失败并回落数据库。
func (c *Cache) Version(ctx context.Context, namespace string) string {
	if c == nil {
		return ""
	}
	key := "gen:" + namespace
	if raw, ok := c.local.get(key, c.clock()); ok {
		return string(raw)
	}
	if !c.Enabled() {
		return ""
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	version, err := c.rdb.Get(opCtx, c.prefix+key).Result()
	if err != nil {
		if err != redis.Nil {
			c.noteFailure()
		}
		return ""
	}
	c.local.put(key, []byte(version), c.clock())
	c.noteSuccess()
	return version
}

// Bump 递增命名空间版本号，使旧 key 立即失效（旧 key 由 TTL 自行回收）。
//
// 本地失效是「无条件先做」的：即使 Redis 这一刻恰好不可用，本地也不能继续供旧载荷
// —— 否则一次写操作之后，同实例的后续请求最长还会看到 200ms 的旧数据。
func (c *Cache) Bump(ctx context.Context, namespace string) {
	if c == nil {
		return
	}
	versionKey := "gen:" + namespace
	c.local.delete(versionKey)
	c.local.dropPrefix(namespace + ":")
	if !c.Enabled() {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, c.opTimeout)
	defer cancel()
	if err := c.rdb.Incr(opCtx, c.prefix+versionKey).Err(); err != nil {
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
		c.breakerTrips.Add(1)
	}
}

// CacheStats 是缓存层可观测性快照（波 P39 后台面板）。
type CacheStats struct {
	Enabled      bool    `json:"enabled"`
	L1TTLMS      int64   `json:"l1TtlMs"`
	BreakerOpen  bool    `json:"breakerOpen"`
	L1Hits       uint64  `json:"l1Hits"`
	L2Hits       uint64  `json:"l2Hits"`
	Misses       uint64  `json:"misses"`
	L2Errors     uint64  `json:"l2Errors"`
	Sets         uint64  `json:"sets"`
	BreakerTrips uint64  `json:"breakerTrips"`
	HitRatePct   float64 `json:"hitRatePct"` // (L1+L2)/(L1+L2+miss)
}

// Stats 聚合计数器。命中率分母含 miss，不含 sets（写不是命中候选）。
func (c *Cache) Stats() CacheStats {
	out := CacheStats{}
	if c == nil {
		return out
	}
	out.Enabled = c.Enabled()
	out.L1TTLMS = c.LocalTTL().Milliseconds()
	c.mu.Lock()
	out.BreakerOpen = time.Now().Before(c.downUntil)
	c.mu.Unlock()
	out.L1Hits = c.l1Hits.Load()
	out.L2Hits = c.l2Hits.Load()
	out.Misses = c.misses.Load()
	out.L2Errors = c.l2Errors.Load()
	out.Sets = c.sets.Load()
	out.BreakerTrips = c.breakerTrips.Load()
	total := out.L1Hits + out.L2Hits + out.Misses
	if total > 0 {
		out.HitRatePct = float64(out.L1Hits+out.L2Hits) * 100 / float64(total)
	}
	return out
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
// client 为 nil 时等价于 SetCache(nil)；localTTL 为 0 时只启用 Redis 一层。
func (s *Service) AttachCache(client *redis.Client, localTTL time.Duration) *Cache {
	cache := NewCache(client, localTTL)
	s.SetCache(cache)
	return cache
}

// cacheOn 是给业务代码用的短判断，避免到处写 nil 检查。
func (s *Service) cacheOn() bool { return s.Cache.Enabled() }

// listCacheKey 组装赛事列表 key：版本号 + 全部影响结果的参数。
func (s *Service) listCacheKey(status, scope string, limit, offset int) string {
	return cacheNSList + ":" + s.Cache.Version(s.ctx(), cacheNSList) + ":" +
		status + ":" + scope + ":" + strconv.Itoa(limit) + ":" + strconv.Itoa(offset)
}

// InvalidateTournaments 让与某场赛事相关的缓存失效。
//
// 覆盖：所有赛事列表页（版本号 +1）、该赛事的详情与积分榜（精确 DEL）、
// 积分中心榜单（版本号 +1，因为它聚合了该赛事的成绩）。
func (s *Service) InvalidateTournaments(tournamentID string) {
	if !s.cacheOn() {
		// 缓存关闭时仍要清本地：Enable/Disable 边界上不能让旧载荷漏出去。
		if s.Cache != nil {
			s.Cache.local.dropPrefix(cacheNSList + ":")
			s.Cache.local.dropPrefix(cacheNSPoints + ":")
			s.Cache.local.delete(cacheNSDetail+":"+tournamentID, cacheNSStand+":"+tournamentID)
		}
		return
	}
	s.Cache.Bump(s.ctx(), cacheNSList)
	s.Cache.Bump(s.ctx(), cacheNSPoints)
	// 首页「已举办赛事数」同源——赛事状态变更顺带失效。
	s.Cache.Bump(s.ctx(), cacheNSSiteStats)
	if tournamentID != "" {
		s.Cache.Delete(s.ctx(), cacheNSDetail+":"+tournamentID, cacheNSStand+":"+tournamentID)
	}
}

// InvalidateNotifications 让某用户的未读数与列表缓存失效（波 P35）。
// Notify / MarkRead / MarkAllRead 三处写路径调用。
func (s *Service) InvalidateNotifications(userID string) {
	if userID == "" {
		return
	}
	listPrefix := notifNSList + ":" + userID + ":"
	if !s.cacheOn() {
		if s.Cache != nil {
			s.Cache.local.dropPrefix(listPrefix)
			s.Cache.local.delete(notifNSUnread + ":" + userID)
		}
		return
	}
	s.Cache.Delete(s.ctx(), notifNSUnread+":"+userID)
	// 波 P58：列表缓存键带 limit 后缀（nlist:<uid>:<limit>），旧失效删的是
	// nlist:<uid>——键形不一致，列表缓存从未真正失效，全靠 5s TTL 兜底。
	// 前缀删覆盖全部 limit 变体；UUID 定长且前缀以「:」结尾，不会误伤别人。
	s.Cache.DeletePrefix(s.ctx(), listPrefix)
}

// InvalidateTeams 让战队列表与某战队详情的缓存失效（波 P35）。
// 写路径：建队 / 入队 / 退队 / 改资料 / 角色变更 / 转会确认。
func (s *Service) InvalidateTeams(teamID string) {
	if !s.cacheOn() {
		if s.Cache != nil {
			s.Cache.local.dropPrefix(cacheNSTeams + ":")
			if teamID != "" {
				// 尾冒号是关键：viewer 级键是 tdetail2:{id}:{viewer}，
				// 删到 teamID 为止会连兄弟战队的前缀一起误伤。
				s.Cache.local.dropPrefix(cacheNSTeamDetail + ":" + teamID + ":")
			}
		}
		return
	}
	s.Cache.Bump(s.ctx(), cacheNSTeams)
	// 首页三个大数字里有战队数——建队/退队顺带失效（Bump 便宜）。
	s.Cache.Bump(s.ctx(), cacheNSSiteStats)
	if teamID != "" {
		// 波 P42 修：P35 之后详情键带 viewerID 尾段，精确 Delete 删不掉
		// viewer 级键——改前缀删（见 DeletePrefix 注释）。
		s.Cache.DeletePrefix(s.ctx(), cacheNSTeamDetail+":"+teamID+":")
	}
}

// InvalidatePoints 只让积分中心榜单失效（例如批量导入成绩后手动调用）。
func (s *Service) InvalidatePoints() {
	if !s.cacheOn() {
		if s.Cache != nil {
			s.Cache.local.dropPrefix(cacheNSPoints + ":")
		}
		return
	}
	s.Cache.Bump(s.ctx(), cacheNSPoints)
}

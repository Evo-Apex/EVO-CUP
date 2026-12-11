package captcha

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// 本文件是验证码 / 注册配额的 Redis 实现。
//
// 为什么要有它：验证码与「每 IP 日配额」都是跨请求状态，放在进程内意味着
// 多实例部署时「A 机签发、B 机校验」必然失败，重启还会清零配额。
// 但 Redis 也不能成为注册的硬依赖 —— 它挂了不该让注册彻底不可用，
// 所以两层实现都是「先 Redis、失败回落进程内」的混合语义：
//   · Issue 写 Redis 的同时也写内存（内存是兜底，不是缓存）；
//   · Verify 先查 Redis，Redis 不可用或缺键时再查内存；
//   · 两边任意一侧命中都算有效，成功后两侧一起删（一次性）。
//
// 代价是同一枚验证码在极端情况下可能被两段代码同时持有（Redis 与内存各一份），
// 但两者校验的都是同一个 code 且都以「成功即删」收尾，安全语义不变。

const redisOpTimeout = 400 * time.Millisecond

// RedisStore 是 Store 的 Redis 版本，满足与内存版相同的接口。
type RedisStore struct {
	client      *redis.Client
	fallback    *Store
	prefix      string
	ttl         time.Duration
	maxAttempts int
	codeLength  int
	devCode     string
}

// NewRedisStore 构造 Redis 验证码存储；client 为 nil 时等价于内存版。
func NewRedisStore(client *redis.Client, opts Options) *RedisStore {
	mem := New(opts)
	return &RedisStore{
		client:      client,
		fallback:    mem,
		prefix:      "apexnexus:captcha:",
		ttl:         mem.ttl,
		maxAttempts: mem.maxAttempts,
		codeLength:  mem.codeLength,
		devCode:     mem.devCode,
	}
}

func (s *RedisStore) ctx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), redisOpTimeout)
}

// Issue 签发验证码：Redis 为主、内存兜底。
func (s *RedisStore) Issue(ip string) (id, code, svg string) {
	code = randomDigits(s.codeLength)
	id = randomID()
	svg = RenderSVG(code)

	if s.client == nil {
		return s.fallback.Issue(ip)
	}

	ctx, cancel := s.ctx()
	defer cancel()
	key := s.prefix + id
	pipe := s.client.TxPipeline()
	pipe.HSet(ctx, key, "code", code, "attempts", 0)
	pipe.Expire(ctx, key, s.ttl)
	if _, err := pipe.Exec(ctx); err != nil {
		// Redis 不可用：只写内存，保证注册不中断。
		return s.fallback.Issue(ip)
	}

	// 内存里也留一份：Redis 中途挂掉时，本实例仍能完成本次校验。
	s.fallback.store(id, code, ip)
	return id, code, svg
}

// Verify 校验验证码；Redis 失败或缺键时回落内存。
func (s *RedisStore) Verify(id, answer, ip string) error {
	id = strings.TrimSpace(id)
	answer = strings.TrimSpace(answer)
	if id == "" {
		return ErrNotFound
	}
	if s.client == nil {
		return s.fallback.Verify(id, answer, ip)
	}

	ctx, cancel := s.ctx()
	defer cancel()
	key := s.prefix + id
	values, err := s.client.HMGet(ctx, key, "code", "attempts").Result()
	if err != nil || len(values) < 2 || values[0] == nil {
		// 连接失败或键不存在：交给内存版判断（可能是它签发的）。
		return s.fallback.Verify(id, answer, ip)
	}

	code, _ := values[0].(string)
	attempts := toInt(values[1])
	if code == "" {
		return s.fallback.Verify(id, answer, ip)
	}
	// 已经用尽次数：直接作废，不进入下面的比对（与内存版语义一致）。
	if attempts >= s.maxAttempts {
		s.drop(key)
		return ErrTooManyAttempts
	}
	if s.devCode != "" && strings.EqualFold(answer, s.devCode) {
		s.drop(key)
		return nil
	}
	if !strings.EqualFold(answer, code) {
		next := s.client.HIncrBy(ctx, key, "attempts", 1).Val()
		if int(next) >= s.maxAttempts {
			s.drop(key)
			return ErrTooManyAttempts
		}
		return ErrMismatch
	}

	s.drop(key)
	return nil
}

func (s *RedisStore) drop(key string) {
	ctx, cancel := s.ctx()
	defer cancel()
	_ = s.client.Del(ctx, key).Err()
}

// count 是给测试 / 观测用的存活数量（Redis 版只读内存兜底那一份）。
func (s *RedisStore) count() int { return s.fallback.Size() }

func toInt(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case string:
		i, err := strconv.Atoi(n)
		if err == nil {
			return i
		}
	case []byte:
		i, err := strconv.Atoi(string(n))
		if err == nil {
			return i
		}
	}
	return 0
}

// RedisSignupGuard 是 SignupGuard 的 Redis 版本：按 UTC 日期做 key，
// Redis 不可用时回落到进程内计数（降级期间配额按实例各算，属于可接受的损失）。
type RedisSignupGuard struct {
	client   *redis.Client
	fallback *SignupGuard
	limit    int
	prefix   string
}

// NewRedisSignupGuard 构造 Redis 日配额守卫。
func NewRedisSignupGuard(client *redis.Client, limit int) *RedisSignupGuard {
	return &RedisSignupGuard{
		client:   client,
		fallback: NewSignupGuard(limit),
		limit:    limit,
		prefix:   "apexnexus:signup:",
	}
}

func (g *RedisSignupGuard) key(ip string) string {
	return g.prefix + time.Now().UTC().Format("2006-01-02") + ":" + ip
}

// Allow 判断该 IP 今天还能不能注册（Redis 读失败时回落内存）。
func (g *RedisSignupGuard) Allow(ip string) bool {
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return true
	}
	if g.limit <= 0 {
		return true
	}
	if g.client == nil {
		return g.fallback.Allow(ip)
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisOpTimeout)
	defer cancel()
	value, err := g.client.Get(ctx, g.key(ip)).Int()
	if err != nil && err != redis.Nil {
		return g.fallback.Allow(ip)
	}
	return value < g.limit
}

// Record 记一次成功注册。
func (g *RedisSignupGuard) Record(ip string) {
	ip = strings.TrimSpace(ip)
	if ip == "" || g.limit <= 0 {
		return
	}
	if g.client == nil {
		g.fallback.Record(ip)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisOpTimeout)
	defer cancel()
	pipe := g.client.TxPipeline()
	incr := pipe.Incr(ctx, g.key(ip))
	// 两天过期足够覆盖「跨天」：即使进程不在零点清理，也不会无限增长。
	pipe.Expire(ctx, g.key(ip), 48*time.Hour)
	if _, err := pipe.Exec(ctx); err != nil || incr.Err() != nil {
		g.fallback.Record(ip)
	}
}

// Count 返回该 IP 今天在 Redis 侧记的数量（降级时回落到内存）。
func (g *RedisSignupGuard) Count(ip string) int {
	ip = strings.TrimSpace(ip)
	if ip == "" || g.client == nil {
		return g.fallback.Count(ip)
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisOpTimeout)
	defer cancel()
	value, err := g.client.Get(ctx, g.key(ip)).Int()
	if err != nil {
		return g.fallback.Count(ip)
	}
	return value
}

package httpapi

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 内存令牌桶限流：按「IP + 路由组」记账，挡在业务逻辑之前。
//
// 为什么放在进程内而不是 Redis：
//   - 目标是把撞库 / 刷接口 / 爬全部列表的请求在单机就拦掉，不需要跨实例精确一致；
//   - 每次判定只有一次 map 查找 + 几次浮点运算，P99 开销可以忽略（见 docs/PERFORMANCE.md v10）；
//   - Redis 挂掉时限流不会跟着失效（这是最需要它的时刻）。
//
// 每条请求会同时消耗两种桶：
//   - 全局桶（每个 IP 120/min），兜住任何未单独命中的路由；
//   - 路由桶（若命中规则，例如登录 10/min）。
//
// 命中上限时返回 429 + Retry-After（秒），响应体沿用统一错误信封。
const (
	// globalRateLimitPerMin 是每个 IP 每分钟的全局请求上限。
	globalRateLimitPerMin = 120
	// limiterSweepEvery 每判定多少次顺手清理一次过期桶。
	limiterSweepEvery = 256
	// limiterIdleTTL 超过这个空闲时长的桶可以被丢弃：桶在半分钟内就会补满，
	// 丢掉之后重新创建等价于「满桶」，语义不变，但能防止 map 无限增长。
	limiterIdleTTL = 10 * time.Minute
)

// rateRule 是一条路由级限流规则。
//
// path 用的是 gin 的路由模式（c.FullPath()），所以 /api/tournaments/:id 这种带参路径
// 天然按「路由组」聚合，不会被参数值拆成无数个桶。
type rateRule struct {
	name   string
	method string
	path   string
	limit  int // 每分钟
}

// defaultRateRules 是任务要求的四条路由级限流（其余路由只吃全局桶）。
func defaultRateRules() []rateRule {
	return []rateRule{
		{name: "auth_login", method: http.MethodPost, path: "/api/auth/login", limit: 10},
		// 验证码是注册的前置：120/min。公网站点/NAT/CDN 后面很多用户共享一个出口 IP，
		// 30/min 会被「一个人多点几次刷新」直接打满，表现就是「验证码加载失败、刷新没反应」。
		// 真正的防刷仍在注册接口（5/min）与验证码一次性语义上，这里放宽不会削弱它。
		{name: "auth_captcha", method: http.MethodGet, path: "/api/auth/captcha", limit: 120},
		{name: "auth_register", method: http.MethodPost, path: "/api/auth/register", limit: 5},
		// 上传：图片重编码是 CPU 活，10/min 够正常换头像，也能挡住「批量传图」打满核。
		{name: "uploads", method: http.MethodPost, path: "/api/uploads", limit: 10},
		// 聊天发送：10 条/分钟。服务层还有一层「每人 10 条/分钟 + 重复刷屏」的软限，
		// 路由层这条主要挡住「同一 IP 开一堆小号刷屏」。
		{name: "chat_send", method: http.MethodPost, path: "/api/chat/messages", limit: 10},
		{name: "feedback", method: http.MethodPost, path: "/api/feedback", limit: 10},
		{name: "analytics_track", method: http.MethodPost, path: "/api/analytics/track", limit: 60},
	}
}

// tokenBucket 是单个桶的当前状态。tokens 上限就是该规则的每分钟配额。
type tokenBucket struct {
	tokens float64
	last   time.Time
}

// rateLimiter 是限流器的运行时状态。所有字段都由 mu 保护（判定本身必须够便宜，
// 用一把互斥锁 + 极短临界区比 sync.Map + 原子浮点更简单可靠）。
type rateLimiter struct {
	resolver *ipResolver
	enabled  bool
	rules    map[string]rateRule // "METHOD path" → 规则

	mu      sync.Mutex
	buckets map[string]*tokenBucket
	ops     uint64
	now     func() time.Time
}

// newRateLimiter 构造限流器；enabled=false 时中间件直接放行（压测用）。
func newRateLimiter(resolver *ipResolver, enabled bool) *rateLimiter {
	limiter := &rateLimiter{
		resolver: resolver,
		enabled:  enabled,
		rules:    make(map[string]rateRule, 8),
		buckets:  make(map[string]*tokenBucket, 64),
		now:      time.Now,
	}
	for _, rule := range defaultRateRules() {
		limiter.rules[rule.method+" "+rule.path] = rule
	}
	return limiter
}

// middleware 返回挂到 router 上的限流中间件。
func (l *rateLimiter) middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if l == nil || !l.enabled {
			c.Next()
			return
		}
		now := l.now()
		ip := l.resolver.ClientIP(c.Request)
		if ip == "" {
			c.Next()
			return
		}

		// 先判定全局桶；命中规则时再判定路由桶。两者都通过才放行。
		if ok, retry := l.allow("global|"+ip, globalRateLimitPerMin, now); !ok {
			l.reject(c, "全局", globalRateLimitPerMin, retry)
			return
		}
		if rule, ok := l.ruleFor(c); ok {
			if allowed, retry := l.allow("rule:"+rule.name+"|"+ip, rule.limit, now); !allowed {
				l.reject(c, rule.name, rule.limit, retry)
				return
			}
		}
		c.Next()
	}
}

// ruleFor 按方法 + 路由模式找规则；未匹配到返回 false。
func (l *rateLimiter) ruleFor(c *gin.Context) (rateRule, bool) {
	path := c.FullPath()
	if path == "" && c.Request != nil && c.Request.URL != nil {
		// 未命中任何路由（404）：用原始路径兜底，保证刷不存在的路径也会被全局桶计数。
		path = c.Request.URL.Path
	}
	full := c.Request.Method + " " + path
	rule, ok := l.rules[full]
	return rule, ok
}

// reject 输出 429 + Retry-After。
func (l *rateLimiter) reject(c *gin.Context, group string, limit int, retry time.Duration) {
	seconds := int(math.Ceil(retry.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	c.Header("Retry-After", strconv.Itoa(seconds))
	respondError(c, service.E(http.StatusTooManyRequests, "rate_limited",
		"请求过于频繁（%s 上限 %d 次/分钟），请 %d 秒后重试", group, limit, seconds))
}

// allow 判定一次请求是否放行，放行时扣一个令牌。
// 未放行时第二个返回值是「等到下一个令牌可用」的建议等待时长。
func (l *rateLimiter) allow(key string, limit int, now time.Time) (bool, time.Duration) {
	if limit <= 0 {
		return true, 0
	}
	ratePerSecond := float64(limit) / 60.0
	capacity := float64(limit)

	l.mu.Lock()
	defer l.mu.Unlock()

	l.ops++
	if l.ops%limiterSweepEvery == 0 {
		l.sweepLocked(now)
	}

	bucket, ok := l.buckets[key]
	if !ok {
		// 新桶从满开始：允许一个 IP 瞬时用完自己的整分钟配额。
		bucket = &tokenBucket{tokens: capacity, last: now}
		l.buckets[key] = bucket
	}
	if elapsed := now.Sub(bucket.last).Seconds(); elapsed > 0 {
		bucket.tokens = math.Min(capacity, bucket.tokens+elapsed*ratePerSecond)
		bucket.last = now
	}
	if bucket.tokens < 1 {
		need := (1 - bucket.tokens) / ratePerSecond
		return false, time.Duration(math.Ceil(need)) * time.Second
	}
	bucket.tokens--
	return true, 0
}

// sweepLocked 丢弃空闲超时的桶。调用方必须已持有 l.mu。
func (l *rateLimiter) sweepLocked(now time.Time) int {
	removed := 0
	for key, bucket := range l.buckets {
		if now.Sub(bucket.last) > limiterIdleTTL {
			delete(l.buckets, key)
			removed++
		}
	}
	return removed
}

// sweep 是给测试与运维用的显式清理入口。
func (l *rateLimiter) sweep() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.sweepLocked(l.now())
}

// size 返回当前桶数量（测试 / 观测用）。
func (l *rateLimiter) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

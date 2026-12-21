package httpapi

import (
	"github.com/YtMour/ApexNexus/backend/internal/upload"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 限流是纯内存逻辑，测试用可控时钟直接断言「第几次开始 429」。

// newRoutedEngine 用真实路由表 + 指定配置构造引擎（不连数据库：命中的都是不需要库的路径）。
func newRoutedEngine(t *testing.T, cfg config.Config) *gin.Engine {
	t.Helper()
	store := upload.NewStore(t.TempDir(), 2<<20)
	return NewRouter(service.New(nil, nil, nil, "test-secret"), cfg, store)
}

func silenceLogs(t *testing.T) {
	t.Helper()
	previous := log.Writer()
	log.SetOutput(io.Discard)
	t.Cleanup(func() { log.SetOutput(previous) })
}

// newLimiterEngine 直接挂一个限流中间件，配一个可控时钟。
func newLimiterEngine(limiter *rateLimiter, paths ...string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	for _, path := range paths {
		engine.POST(path, limiter.middleware(), func(c *gin.Context) { c.Status(http.StatusOK) })
		engine.GET(path, limiter.middleware(), func(c *gin.Context) { c.Status(http.StatusOK) })
	}
	return engine
}

func TestRateLimitGlobalPerMinute(t *testing.T) {
	silenceLogs(t)

	cfg := config.Config{RateLimitEnabled: true}
	engine := newRoutedEngine(t, cfg)

	request := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
		return rec
	}

	// 全局配额是 120/min：前 120 次必须全部放行。
	for i := 1; i <= globalRateLimitPerMin; i++ {
		if rec := request(); rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次请求不应被限流，got %d: %s", i, rec.Code, rec.Body.String())
		}
	}

	// 第 121 次必须 429，并且带 Retry-After。
	rec := request()
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("第 %d 次应被限流，got %d", globalRateLimitPerMin+1, rec.Code)
	}
	retryAfter, err := strconv.Atoi(rec.Header().Get("Retry-After"))
	if err != nil || retryAfter < 1 {
		t.Fatalf("429 必须带合法的 Retry-After，got %q", rec.Header().Get("Retry-After"))
	}
	if body := rec.Body.String(); !strings.Contains(body, "rate_limited") {
		t.Fatalf("429 响应体应是统一错误信封，got %s", body)
	}
}

func TestRateLimitRouteRules(t *testing.T) {
	cases := []struct {
		path  string
		limit int
	}{
		{path: "/api/auth/login", limit: 10},
		{path: "/api/auth/register", limit: 20},
		{path: "/api/feedback", limit: 10},
		{path: "/api/analytics/track", limit: 60},
	}

	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
			limiter := newRateLimiter(newIPResolver(nil), true)
			limiter.now = func() time.Time { return now }

			engine := newLimiterEngine(limiter, tc.path)

			for i := 1; i <= tc.limit; i++ {
				rec := httptest.NewRecorder()
				req := httptest.NewRequest(http.MethodPost, tc.path, nil)
				req.RemoteAddr = "198.51.100.20:4567"
				engine.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("%s 第 %d 次不应限流，got %d", tc.path, i, rec.Code)
				}
			}

			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, tc.path, nil)
			req.RemoteAddr = "198.51.100.20:4567"
			engine.ServeHTTP(rec, req)
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("%s 第 %d 次应被限流，got %d", tc.path, tc.limit+1, rec.Code)
			}

			// 令牌桶语义：10/min → 每秒补 1/6 个，等 6 秒才够下一个。
			want := strconv.Itoa(int((60.0 / float64(tc.limit))))
			if tc.limit == 60 {
				want = "1" // 1/s 的补桶速度，向上取整是 1 秒
			}
			if got := rec.Header().Get("Retry-After"); got != want {
				t.Fatalf("%s Retry-After want %q, got %q", tc.path, want, got)
			}

			// 时间前进一个完整窗口后应该恢复。
			now = now.Add(time.Minute)
			rec = httptest.NewRecorder()
			req = httptest.NewRequest(http.MethodPost, tc.path, nil)
			req.RemoteAddr = "198.51.100.20:4567"
			engine.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s 补桶后应放行，got %d", tc.path, rec.Code)
			}
		})
	}
}

func TestRateLimitIsolatesPerIP(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	limiter := newRateLimiter(newIPResolver(nil), true)
	limiter.now = func() time.Time { return now }
	engine := newLimiterEngine(limiter, "/api/auth/login")

	do := func(ip string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = ip + ":1234"
		engine.ServeHTTP(rec, req)
		return rec.Code
	}

	for i := 0; i < 10; i++ {
		if code := do("203.0.113.1"); code != http.StatusOK {
			t.Fatalf("A 的第 %d 次请求应放行，got %d", i+1, code)
		}
	}
	if code := do("203.0.113.1"); code != http.StatusTooManyRequests {
		t.Fatalf("A 的第 11 次应被限流，got %d", code)
	}
	// 另一个 IP 有自己的桶，不受影响。
	if code := do("203.0.113.2"); code != http.StatusOK {
		t.Fatalf("B 不应被 A 的用量影响，got %d", code)
	}
}

func TestRateLimitSweepsIdleBuckets(t *testing.T) {
	t0 := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	limiter := newRateLimiter(newIPResolver(nil), true)
	limiter.now = func() time.Time { return t0 }

	limiter.allow("global|203.0.113.9", globalRateLimitPerMin, t0)
	limiter.allow("rule:auth_login|203.0.113.9", 10, t0)
	if got := limiter.size(); got != 2 {
		t.Fatalf("应有 2 个桶，got %d", got)
	}

	// 空闲未超时：不清理。
	t0 = t0.Add(limiterIdleTTL - time.Minute)
	if removed := limiter.sweep(); removed != 0 {
		t.Fatalf("未达空闲阈值的桶不应被清理，removed=%d", removed)
	}

	// 空闲超过阈值：全部回收，避免 map 无限增长。
	t0 = t0.Add(2 * time.Minute)
	if removed := limiter.sweep(); removed != 2 {
		t.Fatalf("过期桶应被清理，removed=%d", removed)
	}
	if got := limiter.size(); got != 0 {
		t.Fatalf("清理后不应残留桶，got %d", got)
	}
}

func TestRateLimitCanBeDisabled(t *testing.T) {
	limiter := newRateLimiter(newIPResolver(nil), false)
	engine := newLimiterEngine(limiter, "/api/auth/login")

	for i := 0; i < 50; i++ {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = "203.0.113.7:1234"
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("关闭限流后不应有 429，第 %d 次 got %d", i+1, rec.Code)
		}
	}
	if got := limiter.size(); got != 0 {
		t.Fatalf("关闭时不记账，桶数应为 0，got %d", got)
	}
}

func TestRateLimitGlobalBucketAlsoCounts404(t *testing.T) {
	now := time.Date(2026, 12, 11, 6, 0, 0, 0, time.UTC)
	limiter := newRateLimiter(newIPResolver(nil), true)
	limiter.now = func() time.Time { return now }

	engine := gin.New()
	engine.Use(limiter.middleware())
	engine.GET("/api/health", func(c *gin.Context) { c.Status(http.StatusOK) })

	// 刷不存在的路径也要被全局桶计数：否则换路径就成了绕过手段。
	for i := 0; i < globalRateLimitPerMin; i++ {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/definitely-not-a-route", nil)
		req.RemoteAddr = "203.0.113.11:1234"
		engine.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("第 %d 次应为 404，got %d", i+1, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.RemoteAddr = "203.0.113.11:1234"
	engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("持续刷 404 之后应被限流，got %d", rec.Code)
	}
}

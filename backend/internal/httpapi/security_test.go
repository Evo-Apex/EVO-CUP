package httpapi

import (
	"bytes"
	"crypto/tls"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// 安全基线中间件都是无状态的，测试直接构造 gin.Engine + httptest，不碰数据库。

func newGinEngine(middleware ...gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.Use(middleware...)
	engine.GET("/probe", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	return engine
}

func serve(engine *gin.Engine, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	return rec
}

func TestSecurityHeadersBaseline(t *testing.T) {
	engine := newGinEngine(securityHeaders())
	rec := serve(engine, httptest.NewRequest(http.MethodGet, "/probe", nil))

	want := map[string]string{
		"X-Content-Type-Options":       "nosniff",
		"X-Frame-Options":              "DENY",
		"Referrer-Policy":              "strict-origin-when-cross-origin",
		"Cross-Origin-Resource-Policy": "same-site",
	}
	for header, expected := range want {
		if got := rec.Header().Get(header); got != expected {
			t.Fatalf("%s: want %q, got %q", header, expected, got)
		}
	}

	policy := rec.Header().Get("Permissions-Policy")
	for _, denied := range []string{"camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()"} {
		if !strings.Contains(policy, denied) {
			t.Fatalf("Permissions-Policy 缺少最小化项 %q，实际为 %q", denied, policy)
		}
	}
	if strings.Contains(policy, "camera=*") {
		t.Fatalf("Permissions-Policy 不应放开摄像头：%q", policy)
	}

	// 明文 http 上不能发 HSTS：发了也无效，反而掩盖「没上 TLS」这件事。
	if got := rec.Header().Get("Strict-Transport-Security"); got != "" {
		t.Fatalf("http 请求不应带 HSTS，got %q", got)
	}
}

func TestSecurityHeadersHSTSOnlyOnHTTPS(t *testing.T) {
	engine := newGinEngine(securityHeaders())

	cases := []struct {
		name    string
		request func() *http.Request
		want    bool
	}{
		{
			name: "直连 TLS",
			request: func() *http.Request {
				req := httptest.NewRequest(http.MethodGet, "/probe", nil)
				req.TLS = &tls.ConnectionState{}
				return req
			},
			want: true,
		},
		{
			name: "反向代理声明 https",
			request: func() *http.Request {
				req := httptest.NewRequest(http.MethodGet, "/probe", nil)
				req.Header.Set("X-Forwarded-Proto", "https")
				return req
			},
			want: true,
		},
		{
			name: "代理链首选 https",
			request: func() *http.Request {
				req := httptest.NewRequest(http.MethodGet, "/probe", nil)
				req.Header.Set("X-Forwarded-Proto", "https,http")
				return req
			},
			want: true,
		},
		{
			name: "代理声明 http",
			request: func() *http.Request {
				req := httptest.NewRequest(http.MethodGet, "/probe", nil)
				req.Header.Set("X-Forwarded-Proto", "http")
				return req
			},
			want: false,
		},
	}

	for _, tc := range cases {
		rec := serve(engine, tc.request())
		got := rec.Header().Get("Strict-Transport-Security")
		if tc.want && got == "" {
			t.Fatalf("%s: 期望带 HSTS，实际没有", tc.name)
		}
		if !tc.want && got != "" {
			t.Fatalf("%s: 期望不带 HSTS，实际 %q", tc.name, got)
		}
	}
}

func TestHideServerHeader(t *testing.T) {
	engine := newGinEngine(hideServer())
	engine.GET("/leaky", func(c *gin.Context) {
		c.Header("Server", "nginx/1.2.3")
		c.Header("X-Powered-By", "PHP/8.1")
		c.Status(http.StatusOK)
	})

	rec := serve(engine, httptest.NewRequest(http.MethodGet, "/leaky", nil))
	if got := rec.Header().Get("Server"); got != "" {
		t.Fatalf("Server 头应被清掉，实际 %q", got)
	}
	if got := rec.Header().Get("X-Powered-By"); got != "" {
		t.Fatalf("X-Powered-By 头应被清掉，实际 %q", got)
	}
}

func TestRequestIDAcceptedAndGenerated(t *testing.T) {
	engine := newGinEngine(requestID())

	// 客户端自带的合法 ID 要回显（方便前后端串联排查）。
	req := httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.Header.Set(headerRequestID, "boot-1234-abcdef")
	rec := serve(engine, req)
	if got := rec.Header().Get(headerRequestID); got != "boot-1234-abcdef" {
		t.Fatalf("合法请求 ID 应原样回显，got %q", got)
	}

	// 不带 / 非法（换行注入、超长、太短）一律重新生成。
	for _, invalid := range []string{"", "short", "abc\r\nX-Injected: 1", strings.Repeat("a", maxRequestIDLen+1), "中文中文中文"} {
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		if invalid != "" {
			req.Header.Set(headerRequestID, invalid)
		}
		rec := serve(engine, req)
		got := rec.Header().Get(headerRequestID)
		if got == invalid {
			t.Fatalf("非法请求 ID %q 不应被回显", invalid)
		}
		if !requestIDPattern.MatchString(got) {
			t.Fatalf("生成的请求 ID 不合法：%q", got)
		}
		if len(got) != 32 {
			t.Fatalf("生成的请求 ID 应为 32 位十六进制，got %q", got)
		}
	}
}

func TestAccessLogRedactsSecretsAndNeverLogsAuthHeader(t *testing.T) {
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)

	engine := newGinEngine(requestID(), accessLog(newIPResolver(nil)))
	req := httptest.NewRequest(http.MethodGet,
		"/probe?token=super-secret-token&password=hunter2&code=INVITE99&page=3", nil)
	req.Header.Set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature")
	req.RemoteAddr = "203.0.113.9:54321"
	serve(engine, req)

	logged := buf.String()
	for _, secret := range []string{"super-secret-token", "hunter2", "INVITE99", "eyJhbGciOiJIUzI1NiJ9"} {
		if strings.Contains(logged, secret) {
			t.Fatalf("访问日志泄露了敏感值 %q：%s", secret, logged)
		}
	}
	for _, redacted := range []string{"token=%2A%2A%2A", "password=%2A%2A%2A", "code=%2A%2A%2A"} {
		if !strings.Contains(logged, redacted) {
			t.Fatalf("访问日志应把 %s 打码，实际：%s", redacted, logged)
		}
	}
	if !strings.Contains(logged, "page=3") {
		t.Fatalf("非敏感参数不应被抹掉：%s", logged)
	}
	if !strings.Contains(logged, "rid=") || !strings.Contains(logged, "ip=203.0.113.9") {
		t.Fatalf("访问日志应包含请求 ID 与客户端 IP：%s", logged)
	}
}

func TestRedactQueryHandlesMalformedInput(t *testing.T) {
	if got := redactQuery(""); got != "" {
		t.Fatalf("空查询串应返回空，got %q", got)
	}
	// 畸形查询串不原样回显，只留长度。
	got := redactQuery("a=%zz&token=x")
	if strings.Contains(got, "token=x") {
		t.Fatalf("畸形查询串不应原文回显：%q", got)
	}
	if !strings.HasPrefix(got, "...(") {
		t.Fatalf("畸形查询串应退化成长度占位，got %q", got)
	}
}

func TestCORSOnlyConfiguredOrigins(t *testing.T) {
	const allowedOrigin = "http://localhost:48773"

	t.Run("放行配置内 origin 并允许凭据", func(t *testing.T) {
		engine := newGinEngine(cors([]string{allowedOrigin}))
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		req.Header.Set("Origin", allowedOrigin)
		rec := serve(engine, req)

		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != allowedOrigin {
			t.Fatalf("ACAO 应为 %q，got %q", allowedOrigin, got)
		}
		if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
			t.Fatalf("配置内 origin 应允许凭据，got %q", got)
		}
		if got := rec.Header().Get("Vary"); !strings.Contains(got, "Origin") {
			t.Fatalf("应带 Vary: Origin，got %q", got)
		}
	})

	t.Run("未配置的 origin 一律不放行", func(t *testing.T) {
		engine := newGinEngine(cors([]string{allowedOrigin}))
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		req.Header.Set("Origin", "https://evil.example")
		rec := serve(engine, req)

		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("未授权 origin 不应拿到 ACAO，got %q", got)
		}
	})

	t.Run("完全没配置 origin 时默认拒绝（不再是全放行）", func(t *testing.T) {
		engine := newGinEngine(cors(nil))
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		req.Header.Set("Origin", "https://anything.example")
		rec := serve(engine, req)

		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("空配置时应拒绝任意 origin，got %q", got)
		}
	})

	t.Run("通配符不允许与 credentials 同时出现", func(t *testing.T) {
		engine := newGinEngine(cors([]string{"*"}))
		req := httptest.NewRequest(http.MethodGet, "/probe", nil)
		req.Header.Set("Origin", "https://wild.example")
		rec := serve(engine, req)

		if got := rec.Header().Get("Access-Control-Allow-Origin"); got == "*" {
			t.Fatal("不应输出通配符 ACAO")
		}
		if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Fatalf("通配符模式不能带 credentials，got %q", got)
		}
	})

	t.Run("预检直接 204", func(t *testing.T) {
		engine := newGinEngine(cors([]string{allowedOrigin}))
		req := httptest.NewRequest(http.MethodOptions, "/probe", nil)
		req.Header.Set("Origin", allowedOrigin)
		rec := serve(engine, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("预检应回 204，got %d", rec.Code)
		}
	})
}

func TestBodyLimitReturns413(t *testing.T) {
	type payload struct {
		Body string `json:"body"`
	}

	t.Run("Content-Length 超限直接拒绝", func(t *testing.T) {
		engine := newGinEngine(bodyLimit(64))
		engine.POST("/write", func(c *gin.Context) {
			var in payload
			if !bindJSON(c, &in) {
				return
			}
			c.Status(http.StatusOK)
		})

		body := `{"body":"` + strings.Repeat("a", 200) + `"}`
		req := httptest.NewRequest(http.MethodPost, "/write", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := serve(engine, req)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("want 413, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("无 Content-Length 时由 MaxBytesReader 兜住", func(t *testing.T) {
		engine := newGinEngine(bodyLimit(64))
		engine.POST("/write", func(c *gin.Context) {
			var in payload
			if !bindJSON(c, &in) {
				return
			}
			c.Status(http.StatusOK)
		})

		body := `{"body":"` + strings.Repeat("a", 200) + `"}`
		// 用 chunked 让 ContentLength = -1，走读取期截断那条路径。
		req := httptest.NewRequest(http.MethodPost, "/write", strings.NewReader(body))
		req.ContentLength = -1
		req.Header.Set("Content-Type", "application/json")
		rec := serve(engine, req)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("want 413, got %d: %s", rec.Code, rec.Body.String())
		}
	})
}

func TestPublicJSONETag(t *testing.T) {
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.GET("/list", func(c *gin.Context) {
		respondPublicJSON(c, http.StatusOK, gin.H{"items": []string{"a", "b"}})
	})

	first := serve(engine, httptest.NewRequest(http.MethodGet, "/list", nil))
	if first.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", first.Code)
	}
	etag := first.Header().Get("ETag")
	if etag == "" || !strings.HasPrefix(etag, `W/"`) {
		t.Fatalf("应输出弱 ETag，got %q", etag)
	}
	if got := first.Header().Get("Cache-Control"); got != publicCacheControl {
		t.Fatalf("Cache-Control 应为 %q，got %q", publicCacheControl, got)
	}
	if !strings.Contains(publicCacheControl, "stale-while-revalidate=5") {
		t.Fatalf("Cache-Control 必须带 5s stale-while-revalidate，实际 %q", publicCacheControl)
	}

	req := httptest.NewRequest(http.MethodGet, "/list", nil)
	req.Header.Set("If-None-Match", etag)
	second := serve(engine, req)
	if second.Code != http.StatusNotModified {
		t.Fatalf("ETag 命中应回 304，got %d", second.Code)
	}
	if second.Body.Len() != 0 {
		t.Fatalf("304 不应带 body，got %q", second.Body.String())
	}
	if got := second.Header().Get("ETag"); got != etag {
		t.Fatalf("304 也要带 ETag，got %q", got)
	}

	// 内容变了 ETag 必须变，否则缓存会一直发旧响应。
	other := weakETag([]byte(`{"data":{"items":["a","b","c"]}}`))
	if other == etag {
		t.Fatal("不同内容不应产生相同 ETag")
	}
}

func TestETagMatches(t *testing.T) {
	cases := []struct {
		header string
		etag   string
		want   bool
	}{
		{`W/"abc"`, `W/"abc"`, true},
		{`"abc"`, `W/"abc"`, true},
		{`"abc", "def"`, `W/"def"`, true},
		{`*`, `W/"abc"`, true},
		{``, `W/"abc"`, false},
		{`W/"zzz"`, `W/"abc"`, false},
		{`W/"abc"`, ``, false},
	}
	for _, tc := range cases {
		if got := etagMatches(tc.header, tc.etag); got != tc.want {
			t.Fatalf("etagMatches(%q, %q) = %v, want %v", tc.header, tc.etag, got, tc.want)
		}
	}
}

func TestClientIPResolution(t *testing.T) {
	trusted := newIPResolver([]string{"127.0.0.0/8", "172.16.0.0/12"})
	untrusted := newIPResolver(nil)

	// 直连不可信：绝对采信 RemoteAddr，忽略可伪造的转发头。
	req := httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "198.51.100.7:1234"
	req.Header.Set("X-Forwarded-For", "1.2.3.4")
	if got := untrusted.ClientIP(req); got != "198.51.100.7" {
		t.Fatalf("直连请求应使用 RemoteAddr，got %q", got)
	}
	if got := trusted.ClientIP(req); got != "198.51.100.7" {
		t.Fatalf("反向代理之外的对端仍应使用 RemoteAddr，got %q", got)
	}

	// 可信代理转发：从右往左跳过可信跳，取第一个不可信地址。
	req = httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "172.18.0.5:1234"
	req.Header.Set("X-Forwarded-For", "203.0.113.50, 172.18.0.9")
	if got := trusted.ClientIP(req); got != "203.0.113.50" {
		t.Fatalf("应解析出真实客户端 IP，got %q", got)
	}

	// 可信代理但没带 XFF：回落到 X-Real-IP。
	req = httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "172.18.0.5:1234"
	req.Header.Set("X-Real-IP", "203.0.113.51")
	if got := trusted.ClientIP(req); got != "203.0.113.51" {
		t.Fatalf("应回落到 X-Real-IP，got %q", got)
	}

	// 波 K：CF 在边缘覆写 CF-Connecting-IP。XFF 链是「真实客户端, CF 边缘」，
	// 边缘不在可信列表时旧逻辑停在边缘——带 CF 头后应直接取 CF 头。
	req = httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "172.18.0.5:1234"
	req.Header.Set("X-Forwarded-For", "203.0.113.60, 104.16.8.9")
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.60")
	if got := trusted.ClientIP(req); got != "203.0.113.60" {
		t.Fatalf("CF 头存在时应优先取 CF-Connecting-IP，got %q", got)
	}
	// 同一条链不带 CF 头：右往左取第一个不可信——104.16.8.9 是 CF 边缘，
	// 不在可信列表就停在它身上，这正是波 K 按边缘计数的误伤复现。
	req = httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "172.18.0.5:1234"
	req.Header.Set("X-Forwarded-For", "203.0.113.60, 104.16.8.9")
	if got := trusted.ClientIP(req); got != "104.16.8.9" {
		t.Fatalf("无 CF 头应停在最右不可信(CF 边缘)，got %q", got)
	}

	// 直连不可信：CF 头也伪造不了——RemoteAddr 说了算。
	req = httptest.NewRequest(http.MethodGet, "/probe", nil)
	req.RemoteAddr = "198.51.100.7:1234"
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.60")
	if got := trusted.ClientIP(req); got != "198.51.100.7" {
		t.Fatalf("不可信对端应忽略 CF 头用 RemoteAddr，got %q", got)
	}
}

package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 审计检索只测「参数归一化」这一层：limit/offset 的夹取、action 的逗号拆分、
// from/to 的 RFC3339 校验，全都是纯字符串/时间逻辑。
// 把它抽成 normalizeAuditFilter 的收益就在这里 —— 不用为了验证「from 写错了会不会 400」
// 去起一个 Postgres，也不需要在测试里伪造 gin 的完整中间件链。

// newAuditQueryContext 造一个带 query 的 gin.Context（只依赖 URL，不需要真实 HTTP 服务）。
func newAuditQueryContext(t *testing.T, rawQuery string) *gin.Context {
	t.Helper()
	// CreateTestContext 内部会新建一个 engine，在 debug 模式下每个用例都会刷一行警告；
	// 正式路由本来就跑在 ReleaseMode（见 NewRouter），测试里跟着切过去，输出只留断言结果。
	gin.SetMode(gin.ReleaseMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	url := "/api/admin/audit/filtered"
	if rawQuery != "" {
		url += "?" + rawQuery
	}
	c.Request = httptest.NewRequest(http.MethodGet, url, nil)
	return c
}

// assertAuditBadRequest 断言归一化返回的是 400 业务错误（而不是被静默忽略）。
func assertAuditBadRequest(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("expected a 400 business error, got nil")
	}
	var appErr *service.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *service.AppError, got %T: %v", err, err)
	}
	if appErr.Status != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d (%s)", appErr.Status, appErr.Message)
	}
	if appErr.Message == "" {
		t.Fatal("400 should carry a human readable message")
	}
}

// TestAdminExtraRoutesMountable 验证本文件这批 handler 对应的三条路径能与既有路由共存。
//
// 为什么值得单独测一次：批量动作是 POST /api/admin/registrations/actions，
// 而单条动作是 POST /api/admin/registrations/:id/actions —— 同一个父节点下
// 「静态段 actions」与「参数段 :id」是同级兄弟。gin 的路由树在某些版本/写法下会对这种
// 组合直接 panic（冲突注册），而那时只有启动期才炸，测试里 build 是看不出来的。
// 这里用独立引擎把三条真实路径挂一遍：panics 会立刻变成测试失败，
// 而不是等 lead 装配路由时才发现后端起不来。
func TestAdminExtraRoutesMountable(t *testing.T) {
	gin.SetMode(gin.ReleaseMode)
	engine := gin.New()
	noop := func(c *gin.Context) { c.Status(http.StatusNoContent) }

	engine.POST("/api/admin/registrations/:id/actions", noop) // 既有：单条动作
	engine.POST("/api/admin/registrations/actions", noop)     // 新增：批量动作
	engine.GET("/api/admin/audit", noop)                      // 既有：最近审计
	engine.GET("/api/admin/audit/filtered", noop)             // 新增：条件检索
	engine.GET("/api/admin/todos", noop)                      // 新增：今日待办

	cases := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/admin/registrations/actions"},
		// 静态段存在时，参数段依然要能命中：批量与单条不是互斥的两条路由。
		{http.MethodPost, "/api/admin/registrations/0b0f/actions"},
		{http.MethodGet, "/api/admin/audit"},
		{http.MethodGet, "/api/admin/audit/filtered"},
		{http.MethodGet, "/api/admin/todos"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code == http.StatusNotFound {
			t.Fatalf("%s %s 没有命中任何 handler（路由树冲突或没挂上）", tc.method, tc.path)
		}
	}
}

func TestNormalizeAuditFilterDefaults(t *testing.T) {
	filter, err := normalizeAuditFilter(newAuditQueryContext(t, ""))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if filter.Limit != 50 {
		t.Fatalf("limit = %d, want 50", filter.Limit)
	}
	if filter.Offset != 0 {
		t.Fatalf("offset = %d, want 0", filter.Offset)
	}
	if filter.Actor != "" || filter.Action != "" || filter.TargetType != "" {
		t.Fatalf("string filters should be empty: %+v", filter)
	}
	if filter.From != nil || filter.To != nil {
		t.Fatal("time bounds should be nil when not provided")
	}
}

// TestNormalizeAuditFilterLimit 钉住分页夹取：非法/越界一律收敛到安全区间，绝不把库拖死。
func TestNormalizeAuditFilterLimit(t *testing.T) {
	cases := []struct {
		query string
		want  int
	}{
		{"limit=10", 10},
		{"limit=1", 1},
		{"limit=200", 200},
		{"limit=0", 50},     // 0 = 没传，走默认
		{"limit=-3", 50},    // 负数同样按「没传」处理，回默认而不是报错
		{"limit=1000", 200}, // 上限 200
		{"limit=999999999", 200},
		{"limit=abc", 50}, // 非数字走 queryInt 的默认值
		{"limit=", 50},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			filter, err := normalizeAuditFilter(newAuditQueryContext(t, tc.query))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if filter.Limit != tc.want {
				t.Fatalf("limit = %d, want %d", filter.Limit, tc.want)
			}
		})
	}
}

// TestNormalizeAuditFilterOffset offset 负数夹到 0；非法值同样回 0。
func TestNormalizeAuditFilterOffset(t *testing.T) {
	cases := []struct {
		query string
		want  int
	}{
		{"offset=40", 40},
		{"offset=0", 0},
		{"offset=-7", 0},
		{"offset=abc", 0},
		{"offset=", 0},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			filter, err := normalizeAuditFilter(newAuditQueryContext(t, tc.query))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if filter.Offset != tc.want {
				t.Fatalf("offset = %d, want %d", filter.Offset, tc.want)
			}
		})
	}
}

// TestNormalizeAuditFilterActions action 支持逗号分隔多值：去空白、转小写、去重、丢掉空段。
// 归一化后的串交给服务层按逗号再拆，两边看到的是同一组动作。
func TestNormalizeAuditFilterActions(t *testing.T) {
	cases := []struct {
		name  string
		query string
		want  string
	}{
		{"单个动作", "action=user.update", "user.update"},
		{"大小写混写", "action=USER.Update", "user.update"},
		{"首尾空白", "action=%20%20user.delete%20%20", "user.delete"},
		{"多值", "action=user.update,user.delete", "user.update,user.delete"},
		{"多值带空格", "action=user.update%20,%20user.delete", "user.update,user.delete"},
		{"去重", "action=user.update,USER.UPDATE,user.delete", "user.update,user.delete"},
		{"空段被丢掉", "action=,,user.update,", "user.update"},
		{"全部为空段", "action=,,%20,%20", ""},
		{"完全没传", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			filter, err := normalizeAuditFilter(newAuditQueryContext(t, tc.query))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if filter.Action != tc.want {
				t.Fatalf("action = %q, want %q", filter.Action, tc.want)
			}
		})
	}
}

// TestNormalizeAuditFilterTextFields actor / targetType 只做首尾去空白：
// actor 是模糊匹配，改大小写没有意义；targetType 是精确匹配，原样交给 SQL。
func TestNormalizeAuditFilterTextFields(t *testing.T) {
	filter, err := normalizeAuditFilter(newAuditQueryContext(t,
		"actor=%20%20Alice%20&targetType=%20registration%20"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if filter.Actor != "Alice" {
		t.Fatalf("actor = %q, want %q", filter.Actor, "Alice")
	}
	if filter.TargetType != "registration" {
		t.Fatalf("targetType = %q, want %q", filter.TargetType, "registration")
	}
}

// TestNormalizeAuditFilterTimeBounds from/to 按 RFC3339 解析并统一折算到 UTC。
func TestNormalizeAuditFilterTimeBounds(t *testing.T) {
	filter, err := normalizeAuditFilter(newAuditQueryContext(t,
		"from=2026-03-01T00:00:00Z&to=2026-03-02T08:00:00%2B08:00"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if filter.From == nil || filter.To == nil {
		t.Fatal("both bounds should be parsed")
	}
	// +08:00 的 08:00 就是 UTC 的 00:00：比较必须在同一时间轴上，否则结果会差 8 小时。
	wantFrom := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	wantTo := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)
	if !filter.From.Equal(wantFrom) {
		t.Fatalf("from = %s, want %s", filter.From, wantFrom)
	}
	if !filter.To.Equal(wantTo) {
		t.Fatalf("to = %s, want %s", filter.To, wantTo)
	}
	if filter.From.Location() != time.UTC || filter.To.Location() != time.UTC {
		t.Fatal("bounds should be normalized to UTC")
	}
}

// TestNormalizeAuditFilterSingleBound 只给一侧边界是合法的（「某天之后的全部」）。
func TestNormalizeAuditFilterSingleBound(t *testing.T) {
	filter, err := normalizeAuditFilter(newAuditQueryContext(t, "from=2026-03-01T00:00:00Z"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if filter.From == nil || filter.To != nil {
		t.Fatalf("from-only filter mismatch: from=%v to=%v", filter.From, filter.To)
	}
}

// TestNormalizeAuditFilterInvalidTime 非法时间必须 400 —— 静默忽略会让运营
// 以为「筛了时间」，实际拿到的是全量数据。
func TestNormalizeAuditFilterInvalidTime(t *testing.T) {
	cases := []string{
		"from=2026-03-01",            // 少了时间部分
		"from=2026-03-01%2010:00:00", // 少了时区
		"to=2026/03/01%2010:00:00Z",
		"from=not-a-time",
		"to=1709251200", // unix 秒不是 RFC3339
	}
	for _, query := range cases {
		t.Run(query, func(t *testing.T) {
			_, err := normalizeAuditFilter(newAuditQueryContext(t, query))
			assertAuditBadRequest(t, err)
		})
	}
}

// TestNormalizeAuditFilterInvertedRange 开始晚于结束是参数错（400），
// 而不是「查不到数据」——后者会让运营反复调筛选器找不到原因。
func TestNormalizeAuditFilterInvertedRange(t *testing.T) {
	_, err := normalizeAuditFilter(newAuditQueryContext(t,
		"from=2026-03-05T00:00:00Z&to=2026-03-01T00:00:00Z"))
	assertAuditBadRequest(t, err)

	// 起止相同是合法的闭区间（精确到某一秒的那条记录）。
	if _, err := normalizeAuditFilter(newAuditQueryContext(t,
		"from=2026-03-01T00:00:00Z&to=2026-03-01T00:00:00Z")); err != nil {
		t.Fatalf("equal bounds should pass: %v", err)
	}
}

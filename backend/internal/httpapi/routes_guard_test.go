package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 这组测试是「结构级」的权限回归：
//   - 遍历真实路由表，证明每个 /api/admin/* 都过了鉴权（匿名 → 401）与管理员闸门；
//   - 遍历所有写方法，证明没有任何写接口漏掉登录要求；
//   - 单独验证 adminOnly 对 player 回 403。
//
// 之所以能不起数据库：未登录请求在 authRequired 就被拦下，根本走不到 handler。

// publicWriteRoutes 是「设计上允许匿名」的写接口。
// 它们靠限流（feedback 10/min、analytics 60/min）与登录可选的 authOptional 兜住。
var publicWriteRoutes = map[string]bool{
	"POST /api/auth/register":        true,
	"POST /api/auth/login":           true,
	"POST /api/feedback":             true,
	"POST /api/analytics/track":      true,
	"POST /api/shop/brands/:id/view": true, // 波 P109：曝光 beacon，服务层防脏 id + 日聚合天然限频
	"POST /api/shop/ads/:id/view": true,    // 波 P111：广告 beacon，计入关联品牌日聚合
}

func TestAllAdminRoutesRequireLogin(t *testing.T) {
	router := newRoutedEngine(t, config.Config{})

	checked := 0
	for _, route := range router.Routes() {
		if !strings.HasPrefix(route.Path, "/api/admin/") && route.Path != "/api/admin" {
			continue
		}
		checked++
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(route.Method, route.Path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s 未登录时应回 401，got %d: %s",
				route.Method, route.Path, rec.Code, rec.Body.String())
		}
	}
	if checked == 0 {
		t.Fatal("路由表里没有任何 /api/admin/* 路由，测试失效")
	}
}

func TestEveryWriteRouteRequiresLogin(t *testing.T) {
	router := newRoutedEngine(t, config.Config{})

	for _, route := range router.Routes() {
		switch route.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			continue
		}
		key := route.Method + " " + route.Path
		if publicWriteRoutes[key] {
			continue
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(route.Method, route.Path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s 是写接口却没要求登录（got %d），可能漏了 authRequired",
				key, rec.Code)
		}
	}
}

func TestAdminOnlyRejectsPlayer(t *testing.T) {
	gin.SetMode(gin.TestMode)

	build := func(role model.Role, withUser bool) *gin.Engine {
		engine := gin.New()
		engine.Use(func(c *gin.Context) {
			if withUser {
				c.Set(ctxUser, &model.User{ID: "u1", Role: role})
			}
			c.Next()
		})
		engine.GET("/api/admin/probe", adminOnly(nil), func(c *gin.Context) {
			c.Status(http.StatusOK)
		})
		return engine
	}

	cases := []struct {
		name     string
		role     model.Role
		withUser bool
		want     int
	}{
		{name: "普通玩家", role: model.RolePlayer, withUser: true, want: http.StatusForbidden},
		{name: "管理员", role: model.RoleAdmin, withUser: true, want: http.StatusOK},
		{name: "未登录", withUser: false, want: http.StatusUnauthorized},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		build(tc.role, tc.withUser).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/admin/probe", nil))
		if rec.Code != tc.want {
			t.Fatalf("%s: want %d, got %d: %s", tc.name, tc.want, rec.Code, rec.Body.String())
		}
	}
}

func TestLandingRoutesRegisteredWithGuards(t *testing.T) {
	router := newRoutedEngine(t, config.Config{})

	registered := map[string]bool{}
	for _, route := range router.Routes() {
		registered[route.Method+" "+route.Path] = true
	}
	want := []string{
		"GET /api/tournaments/:id/landing",
		"POST /api/tournaments/:id/landing/pick",
		"POST /api/tournaments/:id/landing/return",
		"POST /api/tournaments/:id/landing/reset",
	}
	for _, key := range want {
		if !registered[key] {
			t.Fatalf("落点路由 %s 未注册", key)
		}
	}

	// 选点、重新抽签都必须登录；是不是队长、主办人由 service 判。
	for _, key := range []string{"POST /api/tournaments/t1/landing/pick", "POST /api/tournaments/t1/landing/reset"} {
		parts := strings.SplitN(key, " ", 2)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(parts[0], parts[1], nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s 未登录时应回 401，got %d", key, rec.Code)
		}
	}
}

func TestPublicListRoutesEmitETag(t *testing.T) {
	// 公开列表接口必须挂 ETag / stale-while-revalidate（防爬那一层）。
	// 这里分两部分：① 路由表里这些列表路由确实存在；② respondPublicJSON 的契约成立。
	router := newRoutedEngine(t, config.Config{})
	paths := []string{
		"/api/tournaments",
		"/api/tournaments/:id/registrations",
		"/api/tournaments/:id/standings",
		"/api/points/teams",
		"/api/points/players",
		"/api/site-stats",
		"/api/news",
		"/api/lft",
		"/api/teams",
	}
	registered := map[string]bool{}
	for _, route := range router.Routes() {
		registered[route.Method+" "+route.Path] = true
	}
	for _, path := range paths {
		if !registered["GET "+path] {
			t.Fatalf("公开列表路由 GET %s 不存在", path)
		}
	}

	// 用一个不查库的替身确认 helper 契约：ETag 稳定、304 生效。
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.GET("/stub", func(c *gin.Context) {
		respondPublicJSON(c, http.StatusOK, gin.H{"items": []string{"x"}})
	})
	first := httptest.NewRecorder()
	engine.ServeHTTP(first, httptest.NewRequest(http.MethodGet, "/stub", nil))
	if first.Header().Get("ETag") == "" {
		t.Fatal("公开列表响应缺少 ETag")
	}
	if !strings.Contains(first.Header().Get("Cache-Control"), "stale-while-revalidate=5") {
		t.Fatalf("公开列表响应缺少 SWR，got %q", first.Header().Get("Cache-Control"))
	}

	second := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/stub", nil)
	req.Header.Set("If-None-Match", first.Header().Get("ETag"))
	engine.ServeHTTP(second, req)
	if second.Code != http.StatusNotModified {
		t.Fatalf("ETag 命中应回 304，got %d", second.Code)
	}
}

// TestProtectedServiceMethodsExist 是编译期保险：确保 authz.go 的守卫函数签名稳定
// （改签名会让这行编译失败，而不是让权限在生产上悄悄消失）。
func TestProtectedServiceMethodsExist(t *testing.T) {
	team := &model.Team{ID: "t1", CaptainID: "captain", Members: []model.TeamMember{
		{UserID: "captain", Role: model.MemberCaptain},
		{UserID: "sub", Role: model.MemberSub},
	}}
	player := &model.User{ID: "sub", Role: model.RolePlayer}

	var guards = []func() error{
		func() error { return service.AuthorizeTeamRoleChange(team, player.ID) },
		func() error { return service.AuthorizeTeamMemberRemoval(team, player.ID, "captain") },
		func() error { return service.AuthorizeTournamentRegistration(team, player) },
		func() error { return service.AuthorizeRegisterAsParticipant(1) },
		func() error { return service.AuthorizeSpectatorApply(1) },
		func() error { return service.AuthorizeRoomCode(nil, player, true) },
		func() error { return service.AuthorizeTournamentAdmin(player) },
	}
	for i, guard := range guards {
		if err := guard(); err == nil {
			t.Fatalf("守卫 #%d 对普通玩家应为拒绝，实际放行", i)
		}
	}
}

package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 观战路由只验装配与登录闸门，不碰数据库。

// newTestRouterSpectator 不接数据库装出整张路由表：路由测试只看装配与登录闸门，
// 没有 token 就是 401，走不到任何 DB 分支；uploadStore 传 nil，
// 上传路由照注册、打到才回 503。
func newTestRouterSpectator(t *testing.T) *gin.Engine {
	t.Helper()
	svc := service.New(nil, nil, events.NewHub(), "test-secret")
	return NewRouter(svc, config.Config{}, nil)
}

func TestSpectatorRoutesRegistered(t *testing.T) {
	router := newTestRouterSpectator(t)
	registered := map[string]bool{}
	for _, route := range router.Routes() {
		registered[route.Method+" "+route.Path] = true
	}
	want := []string{
		"POST /api/tournaments/:id/spectate",
		"GET /api/tournaments/:id/spectate",
		"DELETE /api/tournaments/:id/spectate",
		"GET /api/admin/tournaments/:id/spectators",
	}
	for _, key := range want {
		if !registered[key] {
			t.Fatalf("route %s not registered", key)
		}
	}
}

func TestSpectatorRequiresLogin(t *testing.T) {
	router := newTestRouterSpectator(t)
	cases := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/tournaments/t1/spectate"},
		{http.MethodGet, "/api/tournaments/t1/spectate"},
		{http.MethodDelete, "/api/tournaments/t1/spectate"},
		{http.MethodGet, "/api/admin/tournaments/t1/spectators"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(tc.method, tc.path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s: want 401 without token, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

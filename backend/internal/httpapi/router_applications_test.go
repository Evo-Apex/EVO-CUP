package httpapi

import (
	"github.com/YtMour/ApexNexus/backend/internal/upload"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 路由层只验装配：注册是否齐全、未登录是否被拦，不碰数据库。

func newTestRouter(t *testing.T) *gin.Engine {
	t.Helper()
	return NewRouter(service.New(nil, nil, nil, "test-secret"), config.Config{}, upload.NewStore(t.TempDir(), 2<<20))
}

func TestApplicationRoutesRegistered(t *testing.T) {
	router := newTestRouter(t)
	registered := map[string]bool{}
	for _, route := range router.Routes() {
		registered[route.Method+" "+route.Path] = true
	}
	want := []string{
		"POST /api/tournament-applications",
		"GET /api/me/tournament-applications",
		"GET /api/admin/tournament-applications",
		"PATCH /api/admin/tournament-applications/:id",
	}
	for _, key := range want {
		if !registered[key] {
			t.Fatalf("route %s not registered", key)
		}
	}
}

func TestApplicationCreateRequiresLogin(t *testing.T) {
	router := newTestRouter(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/tournament-applications",
		strings.NewReader(`{"title":"周末社区赛"}`))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401 without token, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestAdminApplicationsRequiresLogin(t *testing.T) {
	router := newTestRouter(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/admin/tournament-applications?status=pending", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401 without token, got %d", rec.Code)
	}
}

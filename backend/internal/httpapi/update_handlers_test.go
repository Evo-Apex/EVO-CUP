package httpapi

// 这组测试钉的是 P30b 那条权限收敛（契约 AUTO_UPDATE_CONTRACT.md §14.1.3）：
// /api/admin/update/{check,apply,status} 三条路由**每一条**都要过 update.manage，
// 且闸门在「socket 探活 / 解 body」之前。
//
// 为什么能不起 Updater、不起数据库：
//   - 没权限的请求在闸门就该被弹回，走不到 dial socket，所以 socket 路径
//     指向一个不存在的目录即可（真 Updater 不在也照样跑）；
//   - 有权限的请求过了闸门，才会撞上下面的「过了闸」证据：socket 不存在 → 503、
//     apply 没有 check 缓存 → 409。这两种码都只可能出现在闸门**之后**，
//     于是「403 而不是 503/409」本身就是顺序证明（顺序写反了测试就红）。
//   - Service 不接 DB：PermissionsForRole 对内置角色直接回落代码里的默认矩阵
//     （roleDefinition 在 s.DB == nil 时返回合成定义），maintainer 的
//     update.manage=false 与 admin 的全 true 都来自默认矩阵。

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/YtMour/ApexNexus/backend/internal/updateclient"
)

// newUpdateGateEngine 装一台只挂三条 update 路由的最小引擎，并把 ctxUser 预置好
// （生产里这一步由 authRequired 做，这里替掉它就能不伪造 JWT 地测闸门）。
func newUpdateGateEngine(user *model.User, socketPath string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	svc := &service.Service{}
	h := &updateHandler{
		svc:        svc,
		socketPath: socketPath,
		client:     updateclient.New(socketPath, "test-secret"),
	}
	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		if user != nil {
			c.Set(ctxUser, user)
		}
		c.Next()
	})
	engine.GET("/api/admin/update/check", h.check)
	engine.POST("/api/admin/update/apply", h.apply)
	engine.GET("/api/admin/update/status", h.status)
	return engine
}

// TestUpdateRoutesRequireUpdateManage 逐条路由验证「没有 update.manage 就 403」。
//
// 三个角色各测一遍：维护员是「有后台能力、但矩阵里没这把键」的典型
// （maintainerPermissions 有意排除了它）；玩家连 adminOnly 都过不了，
// 这里测的是 handler 层；未登录则是 RequirePermissionForUser 的 401 分支。
func TestUpdateRoutesRequireUpdateManage(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "updater.sock")

	cases := []struct {
		name string
		user *model.User
		want int
	}{
		{
			name: "维护员（staff 但没 update.manage）",
			user: &model.User{ID: "u-maintainer", Role: model.RoleMaintainer},
			want: http.StatusForbidden,
		},
		{
			name: "玩家（连 adminOnly 都过不了）",
			user: &model.User{ID: "u-player", Role: model.RolePlayer},
			want: http.StatusForbidden,
		},
		{
			name: "未登录",
			user: nil,
			want: http.StatusUnauthorized,
		},
	}

	routes := []struct {
		method string
		path   string
	}{
		{method: http.MethodGet, path: "/api/admin/update/check"},
		{method: http.MethodPost, path: "/api/admin/update/apply"},
		{method: http.MethodGet, path: "/api/admin/update/status"},
	}

	for _, tc := range cases {
		for _, route := range routes {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(route.method, route.path, nil)
			newUpdateGateEngine(tc.user, socket).ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("%s · %s 应回 %d（update.manage 闸门），got %d: %s",
					tc.name, route.path, tc.want, rec.Code, rec.Body.String())
			}
			if tc.want == http.StatusForbidden && !containsUpdateForbidden(rec.Body.String()) {
				t.Fatalf("%s · %s 的 403 不是权限信封：%s", tc.name, route.path, rec.Body.String())
			}
		}
	}
}

// TestUpdateRoutesPassGateWithPermission 验证「有键的人真的能过去」：
// 只有过了闸门才会撞上下面的码（503 = socket 不在，409 = 没有 check 缓存）。
// 少了这条正向用例，上一条测试会被「三个 handler 全都硬编码 403」蒙混过关。
func TestUpdateRoutesPassGateWithPermission(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "updater.sock")
	admin := &model.User{ID: "u-admin", Role: model.RoleAdmin}

	want := map[string]struct {
		method string
		code   int
	}{
		// check：探活失败 → 503 updater_unavailable
		"/api/admin/update/check":  {method: http.MethodGet, code: http.StatusServiceUnavailable},
		"/api/admin/update/status": {method: http.MethodGet, code: http.StatusServiceUnavailable},
		// apply：闸门过了、body 空合法，但缓存里没有 check 结果 → 409 no_cached_check
		"/api/admin/update/apply": {method: http.MethodPost, code: http.StatusConflict},
	}
	for path, spec := range want {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(spec.method, path, nil)
		newUpdateGateEngine(admin, socket).ServeHTTP(rec, req)
		if rec.Code != spec.code {
			t.Fatalf("%s 应回 %d（过了闸门之后的正常码），got %d: %s",
				path, spec.code, rec.Code, rec.Body.String())
		}
	}
}

// TestUpdatePermissionKeyInCatalog 是契约 §14.1.3 的前后端接缝回归：
// handler 用的是 service.PermUpdateManage 常量，前端 nav 挂的是写死的字符串
// 「update.manage」（frontend/src/admin/AdminApp.tsx），两边拼错一个字母的效果
// 不是报错，而是「入口对所有人静默消失」或「nav 有入口、点进去全 403」。
// 这里把常量与字面量钉在一起；键是否也在目录里由
// service 包的 TestNavPermissionKeysExistInCatalog 负责。
func TestUpdatePermissionKeyInCatalog(t *testing.T) {
	if service.PermUpdateManage != "update.manage" {
		t.Fatalf("PermUpdateManage 常量应是契约写死的 \"update.manage\"，got %q", service.PermUpdateManage)
	}
	found := false
	for _, info := range service.PermissionCatalog() {
		if info.Key == service.PermUpdateManage {
			found = true
			if info.Label != "版本更新" {
				t.Fatalf("目录中文名应是「版本更新」（与侧栏 nav 同名）：%q", info.Label)
			}
		}
	}
	if !found {
		t.Fatal("update.manage 没登记进权限目录：矩阵页画不出这一格")
	}
}

// containsUpdateForbidden 只判「这个 403 是权限信封」：闸门用的是 respondError，
// 回的是 service.Forbidden 的 {"error":{"code":"forbidden",...}} 形态。
func containsUpdateForbidden(body string) bool {
	return len(body) > 0 && (strings.Contains(body, "\"forbidden\"") || strings.Contains(body, "权限"))
}

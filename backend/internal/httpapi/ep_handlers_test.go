package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/google/uuid"
)

func TestEPRoutesRequireLogin(t *testing.T) {
	engine := newRoutedEngine(t, config.Config{})
	for _, route := range []string{
		"GET /api/admin/ep/stats",
		"GET /api/me/ep", "GET /api/me/ep/balance", "GET /api/admin/ep/users", "GET /api/admin/ep/users/u", "POST /api/admin/ep/adjust",
		"GET /api/admin/ep/tournaments", "GET /api/admin/ep/tournaments/t/preview", "POST /api/admin/ep/tournaments/t/confirm",
	} {
		method, path, _ := strings.Cut(route, " ")
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, httptest.NewRequest(method, path, nil))
		if res.Code != 401 {
			t.Errorf("%s 未登录应拦截，实际 %d", route, res.Code)
		}
	}
}

// 通过正式路由、鉴权和 JSON 信封跑完整流程。只操作本事务新建的 schema，结束后回滚。
func TestEPHTTPPostgres(t *testing.T) {
	dsn := os.Getenv("EP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("未指定 EP_TEST_DATABASE_URL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := database.Open(dsn)
	check(err)
	pool, err := db.DB()
	check(err)
	defer pool.Close()
	tx := db.Begin()
	check(tx.Error)
	defer func() { check(tx.Rollback().Error) }()
	schema := "ep_http_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	check(tx.Exec("CREATE SCHEMA " + schema).Error)
	check(tx.Exec("SET LOCAL search_path TO " + schema).Error)
	// 兼容先手动迁移、再由 API 启动自动迁移的站点。
	migration, err := os.ReadFile("../../migrations/0039_ep.sql")
	check(err)
	check(tx.Exec(string(migration)).Error)
	check(tx.Exec(string(migration)).Error)
	check(database.Migrate(tx))
	s := service.New(tx, nil, nil, uuid.NewString())
	engine := NewRouter(s, config.Config{}, nil)
	create := func(role model.Role) (string, string) {
		id := uuid.NewString()
		u := &model.User{ID: id, Username: "ep" + id[:8], Email: id + "@example.invalid", PasswordHash: "disabled", Role: role}
		check(tx.Create(u).Error)
		token, err := s.IssueToken(u)
		check(err)
		return id, token
	}
	admin, adminToken := create(model.RoleAdmin)
	player, playerToken := create(model.RolePlayer)
	other, otherToken := create(model.RoleMaintainer)
	// other：持有 shop.manage 而无 ep.manage 的分权样本（波 P31 覆盖行口径）——EP 面 403 负例主角。
	check(tx.Create(&model.UserPermission{UserID: other, Permission: "shop.manage", Allowed: true}).Error)
	event, err := service.SeedEPDemoTournament(s, player)
	check(err)
	const events = "/api/admin/ep/tournaments"
	const stats = "/api/admin/ep/stats"
	settle := events + "/" + event
	account := "/api/admin/ep/users/" + player
	const adjust = "/api/admin/ep/adjust"
	send := func(token, method, path, body string, want int) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, r)
		if res.Code != want {
			t.Fatalf("%s %s 预期 %d，收到 %d: %s", method, path, want, res.Code, res.Body)
		}
		if !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("账户数据不能缓存")
		}
		var envelope struct {
			Data map[string]any `json:"data"`
		}
		check(json.Unmarshal(res.Body.Bytes(), &envelope))
		return envelope.Data
	}
	for _, token := range []string{playerToken, otherToken} {
		send(token, "GET", stats, "", 403)
		send(token, "GET", "/api/admin/ep/users?q=demo", "", 403)
		send(token, "GET", account, "", 403)
		send(token, "POST", adjust, "{}", 403)
		send(token, "GET", events, "", 403)
		send(token, "GET", settle+"/preview", "", 403)
		send(token, "POST", settle+"/confirm", "{}", 403)
	}
	check(tx.Model(&model.User{}).Where("id = ?", player).Update("nickname", "星_火").Error)
	check(tx.Model(&model.User{}).Where("id = ?", other).Update("nickname", "星球火").Error)
	const find = "/api/admin/ep/users?q="
	send(adminToken, "GET", find, "", 200) // 波 P31：空关键词回最近流水账号
	for _, q := range []string{player, "星_火", "EP" + player[:8]} {
		items := send(adminToken, "GET", find+q, "", 200)["items"].([]any)
		if len(items) != 1 {
			t.Fatalf("精确查找 EP 用户失败 %v", items)
		}
		item := items[0].(map[string]any)
		if len(item) != 3 || item["id"] != player || item["nickname"] != "星_火" || item["username"] != "ep"+player[:8] {
			t.Fatalf("只能返回账号、昵称和 ID %v", item)
		}
	}
	for _, extra := range []model.Tournament{
		{Slug: "no-ep", RewardType: model.RewardTypeNone, Status: model.TStatusFinished},
		{Slug: "ongoing", RewardType: model.RewardTypeEvoPoints, Status: model.TStatusOngoing},
		{Slug: "old-ep", RewardType: model.RewardTypeEvoPoints, Status: model.TStatusFinished},
	} {
		extra.ID, extra.CreatedBy, extra.StartsAt = uuid.NewString(), admin, time.Now().Add(-24*time.Hour)
		check(tx.Create(&extra).Error)
	}
	list := func(revision float64) {
		t.Helper()
		items := send(adminToken, "GET", events, "", 200)["items"].([]any)
		if len(items) != 2 {
			t.Fatalf("只应列出两场已结束的 EP 赛事 %+v", items)
		}
		first, second := items[0].(map[string]any), items[1].(map[string]any)
		if first["id"] != event || first["revision"] != revision || first["played"] != float64(8) ||
			second["slug"] != "old-ep" || second["played"] != float64(0) {
			t.Fatalf("赛事顺序、修订次数或局数不对 %+v", items)
		}
	}
	list(0)
	balance := send(playerToken, "GET", "/api/me/ep/balance", "", 200)
	if len(balance) != 4 || balance["available"] != float64(0) || balance["userId"] != player || balance["canManageEP"] != false {
		t.Fatalf("空账户顶栏只需自己的余额和权限 %v", balance)
	}
	send(adminToken, "GET", settle+"/preview?multiplier=NaN", "", 400)
	send(adminToken, "POST", adjust, fmt.Sprintf(`{"userId":%q,"delta":12,"reason":" ","requestId":%q}`, player, uuid.NewString()), 400)
	preview := send(adminToken, "GET", settle+"/preview?multiplier=1.5", "", 200)
	if preview["canConfirm"] != true || preview["revision"] != float64(0) {
		t.Fatalf("应能确认首轮 EP %+v", preview)
	}
	body := fmt.Sprintf(`{"token":%q,"multiplier":1.5,"rows":[{"userId":%q,"points":9999}]}`, preview["token"], player)
	send(adminToken, "POST", settle+"/confirm", body, 200)
	list(1)
	send(adminToken, "POST", settle+"/confirm", body, 409)
	before := send(playerToken, "GET", "/api/me/ep?userId="+other, "", 200)
	if before["available"] != float64(180) || before["userId"] != player || before["canManageEP"] != false {
		t.Fatal("结算应按后端重算的 180 EP 到账，用户只看自己")
	}
	send(adminToken, "POST", adjust, fmt.Sprintf(`{"userId":%q,"delta":-50,"reason":"更正","requestId":%q}`, player, uuid.NewString()), 200)
	after := send(adminToken, "GET", account+"?limit=1&offset=1", "", 200)
	if after["available"] != float64(130) || after["total"] != float64(2) || len(after["items"].([]any)) != 1 {
		t.Fatal("管理员流水分页或余额错误")
	}
	totals := send(adminToken, "GET", stats, "", 200)
	want := map[string]float64{"accounts": 7, "available": 985, "frozen": 0, "earned": 985, "spent": 0,
		"credited": 1035, "corrected": 50, "entries": 8, "settlements": 1}
	if len(totals) != len(want) {
		t.Fatalf("概览只应包含全站汇总数，实际 %v", totals)
	}
	for key, n := range want {
		if totals[key] != n {
			t.Errorf("%s 应为 %v，实际 %v", key, n, totals[key])
		}
	}
}

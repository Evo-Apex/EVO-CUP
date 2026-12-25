package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/google/uuid"
)

func TestShopRoutesPrivate(t *testing.T) {
	engine := newRoutedEngine(t, config.Config{})
	checked := 0
	for _, route := range engine.Routes() {
		// 波 P109：/shop/brands/:id/view 是公开 beacon（fire-and-forget 曝光计数），
		// 和 /shop、/shop/frame 一样不要求登录态。波 P111：/shop/ads 公开读位 +
		// /shop/ads/:id/view 公开 beacon，同样免登录。
		if route.Path == "/api/shop" || route.Path == "/api/shop/frame/:userId" || route.Path == "/api/shop/brands/:id/view" || route.Path == "/api/shop/ads" || route.Path == "/api/shop/ads/:id/view" || (!strings.HasPrefix(route.Path, "/api/shop/") && !strings.HasPrefix(route.Path, "/api/admin/shop")) {
			continue
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(route.Method, route.Path, nil))
		if rec.Code != 401 || !strings.Contains(rec.Header().Get("Cache-Control"), "no-store") {
			t.Errorf("未登录应返回 401、不允许缓存，%s %s 得到 %d", route.Method, route.Path, rec.Code)
		}
		checked++
	}
	if checked < 17 {
		t.Fatalf("商城受保护接口缺失，当前 %d", checked)
	}
}

// 从真实 API 登录态到订单状态与流水，覆盖密钥可见性和手动 SQL 迁移后再自动迁移。
func TestShopHTTPPostgres(t *testing.T) {
	dsn := os.Getenv("SHOP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("未指定 SHOP_TEST_DATABASE_URL")
	}
	u, err := url.Parse(dsn)
	if err != nil || !strings.HasSuffix(u.Path, "_test") {
		t.Fatal("请使用 PostgreSQL URL 和以 _test 结尾的专用数据库")
	}
	db, err := database.Open(dsn)
	if err != nil {
		t.Fatal("连接商城测试库失败")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	pool, err := db.DB()
	must(err)
	defer pool.Close()
	tx := db.Begin()
	must(tx.Error)
	defer func() { must(tx.Rollback().Error) }()
	schema := "shop_http_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	must(tx.Exec("CREATE SCHEMA " + schema).Error)
	must(tx.Exec("SET LOCAL search_path TO " + schema).Error)
	migration, err := os.ReadFile("../../migrations/0040_shop.sql")
	must(err)
	must(tx.Exec(string(migration)).Error)
	must(database.Migrate(tx))
	svc := service.New(tx, nil, nil, uuid.NewString())
	router := NewRouter(svc, config.Config{}, nil)
	makeUser := func(role model.Role) (string, string) {
		id := uuid.NewString()
		actor := model.User{ID: id, Username: "shop_" + id[:10], Email: id + "@example.invalid", PasswordHash: "disabled", Role: role}
		must(tx.Create(&actor).Error)
		token, err := svc.IssueToken(&actor)
		must(err)
		return id, token
	}
	managerID, manager := makeUser(model.RoleAdmin)
	otherID, other := makeUser(model.RoleMaintainer)
	userID, buyer := makeUser(model.RolePlayer)
	// other 先以无商城权身份验负例（波 P31 矩阵语义），196 行处经覆盖行发放后成为第二发货人。
	must(svc.ChangeEPTx(tx, service.EPChange{UserID: userID, Kind: "test", Key: "shop-http", AvailableDelta: 150, Reason: "测试余额"}))
	send := func(token, method, path, data string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api"+path, strings.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s 期望 %d 实际 %d %s", method, path, status, res.Code, res.Body.String())
		}
		if status == 200 && !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%s 不应由 HTTP 缓存", path)
		}
		return res.Body.String()
	}
	for _, who := range []string{buyer, other} {
		send(who, "GET", "/admin/shop", "", 403)
		send(who, "PUT", "/admin/shop/products/pass", "{}", 403)
		send(who, "PUT", "/admin/shop/campaigns/promo", "{}", 403)
		send(who, "GET", "/admin/shop/orders/id/shipping", "", 403)
		for _, action := range []string{"claim", "takeover", "release", "ship", "cancel"} {
			send(who, "POST", "/admin/shop/orders/id/"+action, "{}", 403)
		}
		send(who, "POST", "/admin/shop/products/pass/codes", "{}", 403)
	}
	event := model.Tournament{ID: uuid.NewString(), Slug: "promo", Title: "公开测试赛", CreatedBy: managerID, Status: model.TStatusOngoing}
	must(tx.Create(&event).Error)
	send(manager, "PUT", "/admin/shop/brands/evo", `{"name":"EVO","active":true,"eventIds":["`+event.ID+`"],"coverUrl":"/assets/banner.webp","storeUrl":"https://example.com/store"}`, 200)
	campaign := `{"brandId":"evo","title":"本周宣传","active":true,"linkUrl":"https://example.com/campaign"}`
	send(manager, "PUT", "/admin/shop/campaigns/promo", campaign, 200)
	send(manager, "PUT", "/admin/shop/campaigns/promo", campaign, 409)
	public := send("", "GET", "/shop", "", 200)
	if !strings.Contains(public, "本周宣传") || !strings.Contains(public, "公开测试赛") || !strings.Contains(public, event.ID) {
		t.Fatal("公开目录未返回生效宣传位和关联赛事")
	}
	must(tx.Model(&event).Update("status", model.TStatusDraft).Error)
	for _, res := range []string{send("", "GET", "/shop", "", 200), send(manager, "GET", "/admin/shop", "", 200)} {
		if strings.Contains(res, "公开测试赛") || strings.Contains(res, event.ID) {
			t.Fatal("赛事撤回后仍在商城露出")
		}
	}
	send(manager, "PUT", "/admin/shop/products/pass", `{"name":"测试周卡","kind":"code","category":"权益","brandId":"evo","fulfillment":"auto","price":100,"active":true}`, 200)
	send(manager, "POST", "/admin/shop/products/pass/codes", `{"codes":["MOCK-OWNER-CODE"]}`, 200)
	send(buyer, "PUT", "/shop/wishlist/pass", `{"wished":true}`, 200)
	send(buyer, "PUT", "/shop/wishlist/pass", `{}`, 400)
	body := `{"action":"redeem","fulfillment":"auto","key":"request-1","productId":"pass","price":100}`
	result := send(buyer, "POST", "/shop/orders", body, 200)
	var out struct {
		Data service.ShopOrderView `json:"data"`
	}
	must(json.Unmarshal([]byte(result), &out))
	if out.Data.Status != model.ShopCompleted || out.Data.ID == "" || strings.Contains(result, "MOCK-OWNER-CODE") {
		t.Fatal("卡密未发放")
	}
	send(buyer, "POST", "/shop/orders", body, 200)
	send(other, "POST", "/shop/orders/"+out.Data.ID+"/cancel", "{}", 404)
	own := send(buyer, "GET", "/shop/me", "", 200)
	codePath := "/shop/orders/" + out.Data.ID + "/code"
	if !strings.Contains(send(buyer, "GET", codePath, "", 200), "MOCK-OWNER-CODE") {
		t.Fatal("订单本人未收到兑换码")
	}
	send(other, "GET", codePath, "", 404)
	send(manager, "GET", codePath, "", 404)
	send(buyer, "GET", "/shop/orders/invalid/code", "", 404)
	for _, res := range []string{own, send("", "GET", "/shop", "", 200), send(manager, "GET", "/admin/shop", "", 200), send(other, "GET", "/shop/me", "", 200)} {
		if strings.Contains(res, "MOCK-OWNER-CODE") {
			t.Fatal("兑换码泄露给他人")
		}
	}
	wallet, err := svc.EPHistory(&model.User{ID: userID}, userID, 10, 0)
	must(err)
	if wallet.Spent != 100 || wallet.Available != 50 {
		t.Fatalf("重复请求影响扣款，账户 %d/%d", wallet.Spent, wallet.Available)
	}

	send(manager, "PUT", "/admin/shop/products/frame", `{"name":"头像框","kind":"cosmetic","category":"装扮","brandId":"evo","fulfillment":"auto","imageUrl":"/assets/ep.svg","price":20,"stock":3,"active":true}`, 200)
	frame := `{"productId":"frame"}`
	send(buyer, "PUT", "/shop/frame", frame, 403)
	send(buyer, "PUT", "/shop/frame", `{"productId":"pass"}`, 403)
	send(buyer, "POST", "/shop/orders", `{"action":"redeem","fulfillment":"auto","key":"request-2","productId":"frame","price":20}`, 200)
	send(other, "PUT", "/shop/frame", frame, 403)
	send(buyer, "PUT", "/shop/frame", frame, 200)
	send(buyer, "PUT", "/shop/frame", "{}", 400)
	equipped := send("", "GET", "/shop/frame/"+userID, "", 200)
	var view struct {
		Data map[string]string `json:"data"`
	}
	must(json.Unmarshal([]byte(equipped), &view))
	if len(view.Data) != 2 || view.Data["imageUrl"] != "/assets/ep.svg" || view.Data["equippedFrameId"] != "frame" {
		t.Fatal("公开头像框只能展示装备编号和图片")
	}
	if !strings.Contains(send(buyer, "GET", "/shop/me", "", 200), `"equippedFrameId":"frame"`) {
		t.Fatal("个人中心未反映穿戴状态")
	}
	send(buyer, "PUT", "/shop/frame", `{"productId":""}`, 200)
	if strings.Contains(send("", "GET", "/shop/frame/"+userID, "", 200), "/assets/ep.svg") {
		t.Fatal("卸下后仍展示头像框")
	}

	send(manager, "PUT", "/admin/shop/products/kit", `{"name":"测试套件","kind":"physical","category":"外设","brandId":"evo","fulfillment":"sponsor","price":10,"stock":1,"active":true}`, 200)
	order := `{"action":"redeem","fulfillment":"sponsor","key":"request-3","productId":"kit","price":10,"recipient":"测试用户","phone":"10000000000","address":"虚构地址不发货"}`
	send(buyer, "POST", "/shop/orders", order, 400)
	prefix := strings.TrimSuffix(order, "}") + `,"brandId":"evo","brandName":`
	send(buyer, "POST", "/shop/orders", prefix+`"已改名"}`, 409)
	res := send(buyer, "POST", "/shop/orders", prefix+`"EVO"}`, 200)
	if !strings.Contains(res, `"brandId":"evo"`) || !strings.Contains(res, `"brandName":"EVO"`) || strings.Contains(res, "虚构地址") {
		t.Fatal("实物订单应返回原赞助商快照，并隐藏收货信息")
	}
	must(json.Unmarshal([]byte(res), &out))
	must(tx.Create(&model.UserPermission{UserID: otherID, Permission: "shop.manage", Allowed: true}).Error)
	path := "/admin/shop/orders/" + out.Data.ID
	send(manager, "GET", path+"/shipping", "", 409)
	send(manager, "POST", path+"/ship", `{"carrier":"演示","tracking":"DEMO"}`, 409)
	var claimed struct {
		Data struct {
			ClaimID string `json:"claimId"`
		} `json:"data"`
	}
	must(json.Unmarshal([]byte(send(manager, "POST", path+"/claim", "{}", 200)), &claimed))
	claimID := claimed.Data.ClaimID
	if claimID == "" {
		t.Fatal("缺少领取编号")
	}
	if !strings.Contains(send(manager, "GET", path+"/shipping", "", 200), "虚构地址") {
		t.Fatal("未返回收件信息")
	}
	for _, endpoint := range []string{"/shop/me", "/shop"} {
		info := send(buyer, "GET", endpoint, "", 200)
		for _, secret := range []string{managerID, claimID, "shippingClaim", "虚构地址", "10000000000"} {
			if strings.Contains(info, secret) {
				t.Fatal("玩家端不应收到处理人或地址")
			}
		}
	}
	list := "/admin/shop/orders?status=pending"
	if !strings.Contains(send(manager, "GET", list, "", 200), `"mine":true`) {
		t.Fatal("本人应能继续办理")
	}
	if !strings.Contains(send(other, "GET", list, "", 200), `"canTakeOver":false`) {
		t.Fatal("不应允许直接接管")
	}
	send(other, "POST", path+"/claim", "{}", 409)
	send(other, "GET", path+"/shipping", "", 409)
	send(other, "POST", path+"/cancel", `{"reason":"模拟取消"}`, 409)
	send(other, "POST", path+"/ship", `{"carrier":"模拟","tracking":"DEMO","claimId":"`+claimID+`"}`, 409)
	send(other, "POST", path+"/release", `{"unshipped":true,"claimId":"`+claimID+`"}`, 409)
	transfer := `{"verified":true,"reason":"已核对寄送记录","claimId":"` + claimID + `"}`
	send(other, "POST", path+"/takeover", transfer, 409)
	must(tx.Model(&model.User{}).Where("id=?", managerID).Update("status", "suspended").Error)
	send(manager, "GET", path+"/shipping", "", 403)
	if !strings.Contains(send(other, "GET", list, "", 200), `"canTakeOver":true`) {
		t.Fatal("原账号停用后应可核实接管")
	}
	send(other, "GET", path+"/shipping", "", 409)
	must(json.Unmarshal([]byte(send(other, "POST", path+"/takeover", transfer, 200)), &claimed))
	if claimed.Data.ClaimID == claimID {
		t.Fatal("未分配新的领取编号")
	}
	send(other, "POST", path+"/release", `{"claimId":"`+claimed.Data.ClaimID+`"}`, 400)
	send(other, "POST", path+"/release", `{"unshipped":true,"claimId":"`+claimed.Data.ClaimID+`"}`, 200)
	send(other, "GET", path+"/shipping", "", 409)
	must(json.Unmarshal([]byte(send(other, "POST", path+"/claim", "{}", 200)), &claimed))
	send(other, "POST", path+"/ship", `{"carrier":"模拟","tracking":"DEMO","claimId":"`+claimed.Data.ClaimID+`"}`, 200)
	send(other, "GET", path+"/shipping", "", 409)
}

package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 并发测试需要多连接，不可用整条用例回滚替代。仅在专用测试库里建随机 schema，连接均限定该 schema。
func shopTestDatabase(t *testing.T, fromSQL bool) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("SHOP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("未指定 SHOP_TEST_DATABASE_URL")
	}
	u, err := url.Parse(dsn)
	if err != nil || !strings.HasSuffix(u.Path, "_test") {
		t.Fatal("请使用 PostgreSQL URL 和以 _test 结尾的专用数据库")
	}
	master, err := database.Open(dsn)
	if err != nil {
		t.Fatalf("连接商城测试库失败")
	}
	raw, err := master.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { raw.Close() })
	name := "shop_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := master.Exec("CREATE SCHEMA " + name).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := master.Exec("DROP SCHEMA " + name + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	params := u.Query()
	params.Set("search_path", name)
	u.RawQuery = params.Encode()
	db, err := database.Open(u.String())
	if err != nil {
		t.Fatal("连接商城隔离 schema 失败")
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close() })
	var current string
	if err := db.Raw("SELECT current_schema()").Scan(&current).Error; err != nil || current != name {
		t.Fatal("未进入隔离 schema")
	}
	// UserPermission（波 P69 补）：shipping 两案 grantShop 要 user_permissions 表，
	// 它出自 0014_user_permissions.sql——0040_shop.sql 和 ShopModels() 都不含它，
	// 隔离 schema 里两条分支都建不出来，grantShop 必撞 42P01。
	tables := append(model.EPModels(), &model.User{}, &model.Notification{}, &model.AuditLog{}, &model.UserPermission{})
	if err := db.AutoMigrate(tables...); err != nil {
		t.Fatal(err)
	}
	if err := model.ProtectEPLedger(db); err != nil {
		t.Fatal(err)
	}
	if fromSQL {
		sql, err := os.ReadFile("../../migrations/0040_shop.sql")
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 2; i++ {
			if err := db.Exec(string(sql)).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	// 波 P107 补：0040 是商城初始 SQL，后续新列（如 ShopBrand StartsAt/EndsAt）
	// 靠 AutoMigrate 补——与生产「0040 迁移 + api 启动 AutoMigrate」同构。
	if err := db.AutoMigrate(model.ShopModels()...); err != nil {
		t.Fatal(err)
	}
	for _, v := range model.ShopModels() {
		if !db.Migrator().HasTable(v) {
			t.Fatalf("缺少表 %T", v)
		}
	}
	return db
}

type shopFixture struct {
	*Service
	t     *testing.T
	admin *model.User
}

func shopFixtureFor(t *testing.T, fromSQL bool) *shopFixture {
	t.Helper()
	f := &shopFixture{Service: &Service{DB: shopTestDatabase(t, fromSQL)}, t: t}
	f.admin = f.user(0)
	f.admin.Role = model.RoleAdmin
	f.must(f.DB.Model(f.admin).Update("role", model.RoleAdmin).Error)
	_, err := f.SaveShopBrand(f.admin, model.ShopBrand{ID: "evo", Name: "模拟品牌", Active: true})
	f.must(err)
	return f
}

// grantShop / revokeShop 是波 P31 的商城授权发收口：个人抽屉同款
// user_permissions 覆盖行——发货员场景（多客服分单、停用后回收）用它表达。
func (f *shopFixture) grantShop(u *model.User) {
	f.must(f.DB.Create(&model.UserPermission{UserID: u.ID, Permission: PermShopManage, Allowed: true}).Error)
}

func (f *shopFixture) revokeShop(u *model.User) {
	f.must(f.DB.Where("user_id = ? AND permission = ?", u.ID, PermShopManage).Delete(&model.UserPermission{}).Error)
}

func (f *shopFixture) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}
func (f *shopFixture) expect(err error, status int) {
	f.t.Helper()
	if err == nil || AsAppError(err).Status != status {
		f.t.Fatalf("期望 %d，得到 %v", status, err)
	}
}
func (f *shopFixture) user(credit int64) *model.User {
	f.t.Helper()
	id := uuid.NewString()
	user := &model.User{ID: id, Username: "shop-" + id[:12], Email: id + "@example.invalid", Role: model.RolePlayer, PasswordHash: "disabled"}
	f.must(f.DB.Create(user).Error)
	if credit > 0 {
		f.must(f.DB.Transaction(func(tx *gorm.DB) error {
			return f.ChangeEPTx(tx, EPChange{UserID: id, Kind: "test", Key: "test:" + id, Reason: "测试积分", AvailableDelta: credit})
		}))
	}
	return user
}
func (f *shopFixture) balance(user *model.User, available, frozen, spent int64) {
	f.t.Helper()
	wallet, err := f.EPHistory(user, user.ID, 30, 0)
	f.must(err)
	if wallet.Available != available || wallet.Frozen != frozen || wallet.Spent != spent {
		f.t.Fatalf("期望余额/冻结/消费 %d/%d/%d，实际 %d/%d/%d", available, frozen, spent, wallet.Available, wallet.Frozen, wallet.Spent)
	}
}
func (f *shopFixture) product(id, kind string, stock int) *model.ShopProduct {
	f.t.Helper()
	fulfillment := "auto"
	if kind == model.ShopPhysical {
		fulfillment = "platform"
	}
	p, err := f.SaveShopProduct(f.admin, model.ShopProduct{ID: id, BrandID: "evo", Kind: kind, Fulfillment: fulfillment, Name: "样品" + id, Price: 100, Stock: stock, Category: "样品", Active: true})
	f.must(err)
	return p
}

func shopPurchase(p *model.ShopProduct) ShopOrderInput {
	return ShopOrderInput{Key: uuid.NewString(), ProductID: p.ID, Action: "redeem", Price: p.Price, Fulfillment: p.Fulfillment, ConfirmHours: p.ConfirmHours,
		ShopShipping: model.ShopShipping{Recipient: "模拟收货人", Phone: "10000000000", Address: "虚构地址不发货"}}
}

func TestShopPostgresOrders(t *testing.T) {
	f := shopFixtureFor(t, true)
	p := f.product("pad", model.ShopPhysical, 2)
	p.LimitDays = 180
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	user, other := f.user(250), f.user(0)
	in := shopPurchase(p)
	_, err = f.CreateShopOrder(other, in)
	f.expect(err, 409)
	f.balance(other, 0, 0, 0)
	bad := in
	bad.Phone = "bad"
	_, err = f.CreateShopOrder(user, bad)
	f.expect(err, 400)
	bad = in
	bad.Price = 70
	_, err = f.CreateShopOrder(user, bad)
	f.expect(err, 409)
	f.balance(user, 250, 0, 0)

	f.must(f.SetShopWish(user, p.ID, true))
	f.must(f.SetShopWish(user, p.ID, true))
	me, err := f.MyShop(user)
	f.must(err)
	if len(me.Orders) != 0 || len(me.Wishlist) != 1 || me.CanManage {
		t.Fatal("无效下单未完全回滚，或心愿单有重复项")
	}
	catalog, err := f.ShopCatalog()
	f.must(err)
	if len(catalog.Products) != 1 || catalog.Products[0].Stock != 2 || catalog.Products[0].WishCount != 1 {
		t.Fatalf("库存或心愿单统计异常 %+v", catalog)
	}
	order, err := f.CreateShopOrder(user, in)
	f.must(err)
	if order.Status != model.ShopPending || order.ID == "" {
		t.Fatal("实物未进入待发货")
	}
	first := order.ID
	retry, err := f.CreateShopOrder(user, in)
	f.must(err)
	if retry.ID != first {
		t.Fatal("重复提交创建两笔订单")
	}
	_, err = f.CreateShopOrder(user, shopPurchase(p))
	f.expect(err, 409)
	_, err = f.SaveShopProduct(f.admin, *p)
	f.expect(err, 409)
	f.balance(user, 150, 0, 100)

	_, err = f.ShopShipping(other, first)
	f.expect(err, 403)
	_, err = f.CancelShopOrder(other, first)
	f.expect(err, 404)
	_, err = f.CancelShopOrder(user, first)
	f.expect(err, 409)
	_, err = f.ShopShipping(f.admin, first)
	f.expect(err, 409)
	claimID, err := f.ClaimShopOrder(f.admin, first, nil)
	f.must(err)
	ship, err := f.ShopShipping(f.admin, first)
	f.must(err)
	if ship.Address != in.Address || ship.Phone != in.Phone {
		t.Fatal("地址不匹配")
	}
	dashboard, err := f.ShopAdmin(f.admin)
	f.must(err)
	if dashboard.Stats.Spent != 100 || dashboard.Stats.Pending != 1 || dashboard.Products[0].Redeemed != 1 {
		t.Fatalf("后台统计错误 %+v", dashboard)
	}
	encoded, err := json.Marshal(dashboard)
	f.must(err)
	for _, private := range []string{in.Recipient, in.Phone, in.Address, in.Key} {
		if strings.Contains(string(encoded), private) {
			t.Fatal("后台列表泄露收货或请求信息")
		}
	}
	_, err = f.RefundShopOrder(f.admin, first, "取消测试", claimID)
	f.must(err)
	_, err = f.RefundShopOrder(f.admin, first, "取消测试", claimID)
	f.must(err)
	f.balance(user, 250, 0, 0)
	dashboard, err = f.ShopAdmin(f.admin)
	f.must(err)
	if dashboard.Stats.Spent != 0 || dashboard.Stats.Pending != 0 || dashboard.Products[0].Stock != 2 {
		t.Fatal("退款未归还库存或抵减消费")
	}
	order, err = f.CreateShopOrder(user, shopPurchase(p))
	f.must(err)
	claimID, err = f.ClaimShopOrder(f.admin, order.ID, nil)
	f.must(err)
	dispatch := ShopDispatch{ClaimID: claimID, Carrier: "模拟快递", Tracking: "MOCK-1"}
	_, err = f.ShipShopOrder(f.admin, order.ID, dispatch)
	f.must(err)
	_, err = f.ShipShopOrder(f.admin, order.ID, dispatch)
	f.must(err)
	_, err = f.RefundShopOrder(f.admin, order.ID, "错误退款", claimID)
	f.expect(err, 409)
	_, err = f.ShopShipping(f.admin, order.ID)
	f.expect(err, 409)
	_, err = f.CompleteShopOrder(other, order.ID)
	f.expect(err, 404)
	delivered, err := f.CompleteShopOrder(user, order.ID)
	f.must(err)
	if delivered.Status != model.ShopCompleted || delivered.Tracking != dispatch.Tracking {
		t.Fatal("确认收货失败")
	}
	var n int64
	f.must(f.DB.Model(&model.ShopShipping{}).Count(&n).Error)
	if n != 0 {
		t.Fatal("发货或退款后仍保留收货信息")
	}
	page, err := f.ShopAdminOrders(f.admin, "completed", 1, 0)
	f.must(err)
	if page.Total != 1 || len(page.Orders) != 1 || page.Orders[0].ID != delivered.ID {
		t.Fatal("后台筛选错误")
	}
	f.balance(user, 150, 0, 100)
}

func TestShopPostgresReservations(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("controller", model.ShopPhysical, 0)
	release := shopNow().Add(time.Hour)
	p.Planned, p.Reservable, p.BatchSize, p.NextReleaseAt, p.ReleaseDays = 3, true, 1, &release, 7
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	buyers := []*model.User{f.user(150), f.user(150), f.user(150), f.user(150)}
	orders := make([]*ShopOrderView, 3)
	for i, buyer := range buyers {
		in := shopPurchase(p)
		in.Action = "reserve"
		in.ShopShipping = model.ShopShipping{}
		r, err := f.CreateShopOrder(buyer, in)
		if i == 3 {
			f.expect(err, 409)
			f.balance(buyer, 150, 0, 0)
			continue
		}
		f.must(err)
		orders[i] = r
		if r.Position != int64(i+1) || r.Status != model.ShopQueued {
			t.Fatalf("期望排第 %d 位，实际 %+v", i+1, r)
		}
		f.balance(buyer, 50, 100, 0)
		in.Key = uuid.NewString()
		_, err = f.CreateShopOrder(buyer, in)
		f.expect(err, 409)
	}
	smaller := *p
	smaller.Planned = 2
	_, err = f.SaveShopProduct(f.admin, smaller)
	f.expect(err, 409)
	p.Price = 120
	p, err = f.SaveShopProduct(f.admin, *p)
	f.must(err)
	f.must(f.ProcessShopReleases(release))
	f.must(f.ProcessShopReleases(release))
	first, err := f.MyShop(buyers[0])
	f.must(err)
	if first.Orders[0].Status != model.ShopReady || first.Orders[0].ExpiresAt == nil {
		t.Fatal("首位未收到资格")
	}
	second, err := f.MyShop(buyers[1])
	f.must(err)
	if second.Orders[0].Position != 1 || second.Orders[0].Status != model.ShopQueued {
		t.Fatal("排队未顺延或重复补货")
	}
	_, err = f.CancelShopOrder(buyers[0], orders[0].ID)
	f.must(err)
	_, err = f.CancelShopOrder(buyers[0], orders[0].ID)
	f.must(err)
	f.balance(buyers[0], 150, 0, 0)

	second, err = f.MyShop(buyers[1])
	f.must(err)
	if second.Orders[0].Status != model.ShopReady {
		t.Fatal("取消未递补")
	}
	expiry := *second.Orders[0].ExpiresAt
	f.must(f.ProcessShopReleases(expiry))
	f.must(f.ProcessShopReleases(expiry))
	f.balance(buyers[1], 150, 0, 0)
	_, err = f.ConfirmShopOrder(buyers[1], orders[1].ID, shopPurchase(p))
	f.expect(err, 409)
	_, err = f.ConfirmShopOrder(buyers[2], orders[2].ID, ShopOrderInput{Fulfillment: p.Fulfillment})
	f.expect(err, 400)
	f.balance(buyers[2], 50, 100, 0)
	confirm, err := f.ConfirmShopOrder(buyers[2], orders[2].ID, shopPurchase(p))
	f.must(err)
	if confirm.Price != 100 || confirm.Status != model.ShopPending {
		t.Fatal("未锁定预约价格")
	}
	_, err = f.ConfirmShopOrder(buyers[2], orders[2].ID, shopPurchase(p))
	f.must(err)
	f.balance(buyers[2], 50, 0, 100)
	f.must(f.SetShopWish(buyers[3], p.ID, true))
	early := ShopReleaseInput{Quantity: 1, Key: uuid.NewString()}
	_, err = f.ReleaseShopStock(f.admin, p.ID, early)
	f.must(err)
	after, err := f.ReleaseShopStock(f.admin, p.ID, early)
	f.must(err)
	if after.Stock != 1 || after.Planned != 1 {
		t.Fatal("提前补货重复执行")
	}
	var notifications int64
	f.must(f.DB.Model(&model.Notification{}).Where("user_id=? AND type='shop_restock'", buyers[3].ID).Count(&notifications).Error)
	if notifications != 1 {
		t.Fatalf("补货通知次数 %d", notifications)
	}
}

func TestShopPostgresConcurrency(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("code", model.ShopCodeItem, 0)
	codes := []string{"DEMO-A", "DEMO-B", "DEMO-C"}
	f.must(f.AddShopCodes(f.admin, p.ID, codes))
	f.expect(f.AddShopCodes(f.admin, p.ID, []string{"DEMO-A", "DEMO-D"}), 409)
	const n = 16
	var wg sync.WaitGroup
	start := make(chan struct{})
	winners := make(chan *ShopOrderView, n)
	for i := 0; i < n; i++ {
		buyer := f.user(100)
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			order, err := f.CreateShopOrder(buyer, shopPurchase(p))
			if err == nil {
				winners <- order
				return
			}
			var app *AppError
			if !errors.As(err, &app) || app.Status != 409 {
				t.Errorf("抢兑返回异常 %v", err)
			}
		}()
	}
	close(start)
	wg.Wait()
	close(winners)
	unique := map[string]bool{}
	for order := range winners {
		code, err := f.ShopOrderCode(&model.User{ID: order.UserID}, order.ID)
		f.must(err)
		if code == "" || order.Status != model.ShopCompleted || unique[code] {
			t.Fatal("兑换码错误或同码多发")
		}
		unique[code] = true
	}
	if len(unique) != 3 {
		t.Fatalf("3 个兑换码实际发放 %d 个", len(unique))
	}
	dashboard, err := f.ShopAdmin(f.admin)
	f.must(err)
	if dashboard.Stats.Spent != 300 || dashboard.Products[0].Stock != 0 {
		t.Fatal("发生超卖或扣款错误")
	}
	raw, err := json.Marshal(dashboard)
	f.must(err)
	if strings.Contains(string(raw), "DEMO-") {
		t.Fatal("后台列表泄露兑换码")
	}

	for i := 0; i < 2; i++ {
		f.product(fmt.Sprintf("frame-%d", i), model.ShopCosmetic, 5)
	}
	buyer := f.user(100)
	start = make(chan struct{})
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := f.CreateShopOrder(buyer, ShopOrderInput{ProductID: fmt.Sprintf("frame-%d", i), Price: 100, Key: uuid.NewString(), Action: "redeem", Fulfillment: "auto"})
			if err != nil && AsAppError(err).Status != 409 {
				t.Error(err)
			}
		}()
	}
	close(start)
	wg.Wait()
	me, err := f.MyShop(buyer)
	f.must(err)
	if len(me.Orders) != 1 {
		t.Fatal("可用余额只够一单，实际订单数", len(me.Orders))
	}
	f.balance(buyer, 0, 0, 100)
}

func TestShopPostgresDeletionGuard(t *testing.T) {
	f := shopFixtureFor(t, false)
	f.must(database.Migrate(f.DB))
	p := f.product("held", model.ShopPhysical, 1)
	a, b := f.user(100), f.user(0)
	f.must(f.SetShopWish(b, p.ID, true))
	f.must(f.AdminDeleteUser(f.admin, b.ID))
	var count int64
	f.must(f.DB.Model(&model.ShopWish{}).Where("user_id=?", b.ID).Count(&count).Error)
	if count != 0 {
		t.Fatal("无交易账号删除后遗留心愿单")
	}
	order, err := f.CreateShopOrder(a, shopPurchase(p))
	f.must(err)
	f.expect(f.AdminDeleteUser(f.admin, a.ID), 409)
	claimID, err := f.ClaimShopOrder(f.admin, order.ID, nil)
	f.must(err)
	_, err = f.ShipShopOrder(f.admin, order.ID, ShopDispatch{ClaimID: claimID, Carrier: "模拟", Tracking: "123456"})
	f.must(err)
	f.expect(f.AdminDeleteUser(f.admin, a.ID), 409)
	_, err = f.CompleteShopOrder(a, order.ID)
	f.must(err)
	f.balance(a, 0, 0, 100)
	f.expect(f.AdminDeleteUser(f.admin, a.ID), 409)
	f.balance(a, 0, 0, 100)
}

func TestShopPostgresConcurrentRetries(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("pass", model.ShopCodeItem, 0)
	user := f.user(500)
	f.must(f.AddShopCodes(f.admin, p.ID, []string{"MOCK-1", "MOCK-2", "MOCK-3"}))
	in := shopPurchase(p)
	const retries = 12
	var wg sync.WaitGroup
	start := make(chan struct{})
	ids := make(chan string, retries)
	for i := 0; i < retries; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			order, err := f.CreateShopOrder(user, in)
			if err != nil {
				t.Error(err)
				return
			}
			code, err := f.ShopOrderCode(user, order.ID)
			if err != nil {
				t.Error(err)
				return
			}
			ids <- order.ID + "/" + code
		}()
	}
	close(start)
	wg.Wait()
	close(ids)
	seen := map[string]bool{}
	for id := range ids {
		seen[id] = true
	}
	if len(seen) != 1 {
		t.Fatal("同一请求返回多笔订单或多个码", len(seen))
	}
	f.balance(user, 400, 0, 100)
	another := f.product("cosmetic", model.ShopCosmetic, 3)
	changed := shopPurchase(another)
	changed.Key = in.Key
	_, err := f.CreateShopOrder(user, changed)
	f.expect(err, 409)
	_, err = f.CreateShopOrder(user, shopPurchase(another))
	f.must(err)
	_, err = f.CreateShopOrder(user, shopPurchase(another))
	f.expect(err, 409)
	f.balance(user, 300, 0, 200)
}

func TestShopPostgresConcurrentStockRelease(t *testing.T) {
	f := shopFixtureFor(t, true)
	p := f.product("monthly", model.ShopPhysical, 0)
	release := shopNow().Add(time.Hour)
	p.Planned, p.NextReleaseAt, p.Reservable, p.BatchSize = 4, &release, true, 2
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	user := f.user(250)
	in := shopPurchase(p)
	in.Action = "reserve"
	first, err := f.CreateShopOrder(user, in)
	f.must(err)
	_, err = f.CancelShopOrder(user, first.ID)
	f.must(err)
	f.balance(user, 250, 0, 0)
	in.Key = uuid.NewString()
	order, err := f.CreateShopOrder(user, in)
	f.must(err)
	p.Active = false
	_, err = f.SaveShopProduct(f.admin, *p)
	f.must(err)
	catalog, err := f.ShopCatalog()
	f.must(err)
	if len(catalog.Products) != 0 {
		t.Fatal("下架商品仍出现在目录里")
	}
	_, err = f.CreateShopOrder(f.user(200), in)
	f.expect(err, 409)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if err := f.ProcessShopReleases(release); err != nil {
				t.Error(err)
			}
		}()
	}
	close(start)
	wg.Wait()
	dashboard, err := f.ShopAdmin(f.admin)
	f.must(err)
	out := dashboard.Products[0]
	if out.Stock != 1 || out.Planned != 2 || out.QueueSize != 0 {
		t.Fatalf("多实例重复释放库存 %+v", out)
	}
	var count int64
	f.must(f.DB.Model(&model.Notification{}).Where("user_id=? AND title=?", user.ID, "预约商品已到货").Count(&count).Error)
	if count != 1 {
		t.Fatalf("资格通知 %d 次", count)
	}
	paid, err := f.ConfirmShopOrder(user, order.ID, in)
	f.must(err)
	if paid.Status != model.ShopPending {
		t.Fatal("下架后已保障的订单未继续履约")
	}
	f.balance(user, 150, 0, 100)
}

func TestShopPostgresOwnedFrames(t *testing.T) {
	f := shopFixtureFor(t, true)
	user := f.user(300)
	for _, id := range []string{"ice", "ember"} {
		p := f.product(id, model.ShopCosmetic, 2)
		p.ImageURL = "/assets/" + id + ".svg"
		p, err := f.SaveShopProduct(f.admin, *p)
		f.must(err)
		_, err = f.CreateShopOrder(user, shopPurchase(p))
		f.must(err)
		catalog, err := f.ShopAdmin(f.admin)
		f.must(err)
		for _, v := range catalog.Products {
			if v.ID == id {
				p = &v.ShopProduct
			}
		}
		p.ImageURL = "/assets/changed.svg"
		p.Active = false
		_, err = f.SaveShopProduct(f.admin, *p)
		f.must(err)
		_, err = f.SetShopFrame(user, id)
		f.must(err)
		shown, err := f.ShopFrame(user.ID)
		f.must(err)
		if shown.EquippedFrameID != id || shown.ImageURL != "/assets/"+id+".svg" {
			t.Fatalf("头像框未保留订单快照 %+v", shown)
		}
	}
	f.balance(user, 100, 0, 200)
	mine, err := f.MyShop(user)
	f.must(err)
	if len(mine.Orders) != 2 || mine.EquippedFrameID != "ember" {
		t.Fatal("只能同时装备一件")
	}
}

func TestShopPostgresPlanAndOrderSnapshots(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("snapshot", model.ShopPhysical, 0)
	buyer := f.user(200)
	year := shopNow().Year() + 1
	for time.Date(year, 3, 0, 0, 0, 0, 0, shopLocation).Day() != 29 {
		year++
	}
	jan := time.Date(year, 1, 31, 8, 30, 0, 0, shopLocation)
	p.Planned, p.BatchSize, p.NextReleaseAt, p.Reservable = 9, 2, &jan, true
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	in := shopPurchase(p)
	in.Action = "reserve"
	for _, bad := range []ShopOrderInput{
		{ProductID: p.ID, Price: 100, Key: "missing", Action: "reserve", Fulfillment: "platform"},
		{ProductID: p.ID, Price: 100, Key: "missing", Action: "reserve", ConfirmHours: 48},
	} {
		_, err = f.CreateShopOrder(buyer, bad)
		f.expect(err, 400)
	}
	bad := in
	bad.ConfirmHours = 12
	_, err = f.CreateShopOrder(buyer, bad)
	f.expect(err, 409)
	f.balance(buyer, 200, 0, 0)
	reserved, err := f.CreateShopOrder(buyer, in)
	f.must(err)
	p.Fulfillment, p.ConfirmHours = "sponsor", 3
	p, err = f.SaveShopProduct(f.admin, *p)
	f.must(err)
	f.must(f.ProcessShopReleases(jan))
	me, err := f.MyShop(buyer)
	f.must(err)
	got := me.Orders[0]
	if got.Status != model.ShopReady || got.ConfirmHours != 48 || got.ExpiresAt == nil || !got.ExpiresAt.Equal(jan.Add(48*time.Hour)) || got.Fulfillment != "platform" {
		t.Fatalf("预约后修改商品改变原有权益 %+v", got)
	}
	_, err = f.ConfirmShopOrder(buyer, reserved.ID, shopPurchase(p))
	f.expect(err, 409)
	_, err = f.ConfirmShopOrder(buyer, reserved.ID, in)
	f.must(err)
	other := f.user(100)
	direct := in
	direct.Action = "redeem"
	_, err = f.CreateShopOrder(other, direct)
	f.expect(err, 409)
	direct.Fulfillment = ""
	_, err = f.CreateShopOrder(other, direct)
	f.expect(err, 400)
	f.balance(other, 100, 0, 0)
	var current model.ShopProduct
	f.must(f.DB.Where("id=?", p.ID).Take(&current).Error)
	feb := time.Date(year, 2, 29, 8, 30, 0, 0, shopLocation)
	if !current.NextReleaseAt.Equal(feb) || current.ReleaseDay != 31 {
		t.Fatal("首次补货未持久化计划日")
	}
	later := feb.Add(time.Hour).UTC()
	current.NextReleaseAt = &later
	current.ReleaseDay = 0 // 前端不可见
	changed, err := f.SaveShopProduct(f.admin, current)
	f.must(err)
	_, after := dueShopStock(changed, later)
	if changed.ReleaseDay != 31 || !after.Equal(time.Date(year, 3, 31, 9, 30, 0, 0, shopLocation)) {
		t.Fatal("只改小时丢失月度计划日")
	}
	earlier := later.AddDate(0, 0, -4)
	changed.NextReleaseAt = &earlier
	changed, err = f.SaveShopProduct(f.admin, *changed)
	f.must(err)
	_, after = dueShopStock(changed, earlier)
	if changed.ReleaseDay != 25 || !after.Equal(time.Date(year, 3, 25, 9, 30, 0, 0, shopLocation)) {
		t.Fatal("手动修改计划日期未生效")
	}
}

func TestShopPostgresSponsorConsent(t *testing.T) {
	f := shopFixtureFor(t, true)
	buyer, second := f.user(200), f.user(100)
	p := f.product("sponsor-pad", model.ShopPhysical, 1)
	due := shopNow().Add(time.Hour)
	p.Fulfillment, p.Reservable, p.BatchSize, p.Planned, p.NextReleaseAt = "sponsor", true, 3, 3, &due
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	in := shopPurchase(p)
	_, err = f.CreateShopOrder(buyer, in)
	f.expect(err, 400)
	in.BrandID, in.BrandName = p.BrandID, "其他赞助商"
	_, err = f.CreateShopOrder(buyer, in)
	f.expect(err, 409)
	in.BrandName = "模拟品牌"
	direct, err := f.CreateShopOrder(buyer, in)
	f.must(err)
	if direct.BrandID != in.BrandID || direct.BrandName != in.BrandName {
		t.Fatal("实物订单未保存确认过的赞助商")
	}
	changed := in
	changed.BrandID = "new"
	_, err = f.CreateShopOrder(buyer, changed)
	f.expect(err, 409)
	reserve := in
	reserve.Action, reserve.Key = "reserve", "reserve-pad"
	bad := reserve
	bad.BrandID = ""
	_, err = f.CreateShopOrder(buyer, bad)
	f.expect(err, 400)
	first, err := f.CreateShopOrder(buyer, reserve)
	f.must(err)
	legacy, err := f.CreateShopOrder(second, reserve)
	f.must(err)

	// 换同名品牌后不能用旧请求新下单，原预约仍以原发货方确认。
	other, err := f.SaveShopBrand(f.admin, model.ShopBrand{ID: "new", Name: in.BrandName, Active: true})
	f.must(err)
	f.must(f.DB.Where("id=?", p.ID).Take(p).Error)
	p.BrandID = other.ID
	_, err = f.SaveShopProduct(f.admin, *p)
	f.must(err)
	f.must(f.ProcessShopReleases(due))
	stale := in
	stale.Key = "stale"
	_, err = f.CreateShopOrder(f.user(100), stale)
	f.expect(err, 409)
	_, err = f.ConfirmShopOrder(buyer, first.ID, changed)
	f.expect(err, 409)
	changed.BrandID, changed.BrandName = in.BrandID, "改名赞助商"
	_, err = f.ConfirmShopOrder(buyer, first.ID, changed)
	f.expect(err, 409)
	_, err = f.ConfirmShopOrder(buyer, first.ID, bad)
	f.expect(err, 400)
	f.balance(buyer, 0, 100, 100)
	paid, err := f.ConfirmShopOrder(buyer, first.ID, in)
	f.must(err)
	if paid.BrandID != in.BrandID || paid.BrandName != in.BrandName || paid.Status != model.ShopPending {
		t.Fatal("预约确认时不应替换下单时同意的赞助商")
	}
	_, err = f.ClaimShopOrder(f.admin, paid.ID, nil)
	f.must(err)
	_, err = f.ShopShipping(f.admin, paid.ID)
	f.must(err)
	f.balance(buyer, 0, 0, 200)

	// 缺少快照的旧单禁止将地址交给未知赞助商，用户可取消、运营可退款。
	f.must(f.DB.Model(&model.ShopOrder{}).Where("id=?", legacy.ID).Update("brand_name", "").Error)
	f.must(f.DB.Model(&model.ShopOrder{}).Where("id=?", direct.ID).Update("brand_id", "").Error)
	_, err = f.ConfirmShopOrder(second, legacy.ID, in)
	f.expect(err, 409)
	_, err = f.CancelShopOrder(second, legacy.ID)
	f.must(err)
	f.balance(second, 100, 0, 0)
	_, err = f.ShopShipping(f.admin, direct.ID)
	f.expect(err, 409)
	_, err = f.ShipShopOrder(f.admin, direct.ID, ShopDispatch{Carrier: "模拟快递", Tracking: "MOCK"})
	f.expect(err, 409)
	_, err = f.RefundShopOrder(f.admin, direct.ID, "旧单缺少赞助信息", "")
	f.must(err)
	f.balance(buyer, 100, 0, 100)
}

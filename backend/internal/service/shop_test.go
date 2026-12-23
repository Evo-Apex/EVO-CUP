package service

import (
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestShopCatalogValidation(t *testing.T) {
	for _, input := range []string{"https://example.com/g.png", "/uploads/asset.webp", "/assets/evo/ep.svg", ""} {
		if !shopURL(input, true) {
			t.Errorf("拒绝了可用图片 %q", input)
		}
	}
	for _, input := range []string{"//other.test", "javascript:alert(1)", "data:text/html,x", "/assets/%2e%2e/private", "https://u:p@127.0.0.1", "https://example.com/\n", "/uploads/..\\private"} {
		if shopURL(input, true) {
			t.Errorf("错误放行 %q", input)
		}
	}
	if shopURL("/uploads/file", false) {
		t.Error("官网链接须为 HTTPS")
	}
	p := model.ShopProduct{ID: "shop-1", Name: "主机手柄", Category: "外设", BrandID: "evo", Price: 3600, Kind: model.ShopPhysical, Fulfillment: "sponsor"}
	if err := validateShopProduct(&p); err != nil || p.ConfirmHours != 48 || p.DisplayTier != "standard" || p.Gallery == nil {
		t.Fatal("缺省确认时间", p.ConfirmHours, err)
	}
	for _, edit := range []func(*model.ShopProduct){
		func(p *model.ShopProduct) { p.Kind = "mystery" },
		func(p *model.ShopProduct) { p.Price = -10 },
		func(p *model.ShopProduct) { p.Stock = -1 },
		func(p *model.ShopProduct) { p.Fulfillment = "auto" },
		func(p *model.ShopProduct) { p.ID = "invalid/id" },
		func(p *model.ShopProduct) { p.Planned = 3; p.Reservable = true },
		func(p *model.ShopProduct) { p.Planned = 3; next := time.Now(); p.NextReleaseAt = &next },
		func(p *model.ShopProduct) { p.ConfirmHours = 9000 },
		func(p *model.ShopProduct) { p.Name = strings.Repeat("名", 101) },
		func(p *model.ShopProduct) { p.BuyURL = "http://example.com/" },
		func(p *model.ShopProduct) { p.DetailURL = "/private/detail" },
		func(p *model.ShopProduct) { p.DisplayTier = "unknown" },
		func(p *model.ShopProduct) { p.DeliveryNote = strings.Repeat("字", 1001) },
		func(p *model.ShopProduct) { p.Gallery = model.StringList{"/assets/a.png", " "} },
		func(p *model.ShopProduct) { p.Gallery = model.StringList{"http://example.com/image.png"} },
		func(p *model.ShopProduct) {
			p.Gallery = model.StringList{"/assets/a", "/assets/b", "/assets/c", "/assets/d", "/assets/e", "/assets/f", "/assets/g", "/assets/h", "/assets/i"}
		},
	} {
		item := p
		edit(&item)
		if err := validateShopProduct(&item); err == nil {
			t.Errorf("未拒绝错误商品 %+v", item)
		}
	}
}

func TestShopBatchCalendar(t *testing.T) {
	first := time.Date(2027, 1, 31, 8, 0, 0, 0, time.FixedZone("UTC+8", 8*60*60))
	p := model.ShopProduct{BatchSize: 2, Planned: 9, NextReleaseAt: &first}
	for _, tc := range []struct {
		now  time.Time
		qty  int
		next string
	}{
		{first.Add(-time.Second), 0, "2027-01-31"},
		{first, 2, "2027-02-28"},
		{first.AddDate(0, 0, 29), 4, "2027-03-31"},
		{first.AddDate(0, 0, 31*5), 9, ""},
	} {
		qty, next := dueShopStock(&p, tc.now)
		actual := ""
		if next != nil {
			actual = next.Format("2006-01-02")
		}
		if qty != tc.qty || actual != tc.next {
			t.Errorf("now=%v，得到 %d/%s，预期 %d/%s", tc.now, qty, actual, tc.qty, tc.next)
		}
	}
	p.ReleaseDays = 7
	qty, next := dueShopStock(&p, first.Add(15*24*time.Hour))
	if qty != 6 || next == nil || !next.Equal(first.AddDate(0, 0, 21)) {
		t.Fatalf("应补齐三批并保持原补货日期，实际 %d %v", qty, next)
	}
}

func TestShopShippingValidation(t *testing.T) {
	valid := model.ShopShipping{Recipient: "测试", Phone: "+86 100 0000 0000", Address: "测试地址"}
	if err := cleanShopShipping(&valid); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "no-number", "12345", "0000000000000000", "123456/78"} {
		shipping := valid
		shipping.Phone = bad
		if cleanShopShipping(&shipping) == nil {
			t.Errorf("错误放行 %q", bad)
		}
	}
}

func TestShopManagerGrantsAreSeparate(t *testing.T) {
	svc := &Service{}
	// 波 P31：两键进权限矩阵——admin 默认全 true 即持有两把钥匙；
	// 「EP 有、商城没有」的分权由矩阵页 / 个人抽屉的覆盖行表达
	// （见 httpapi/shop_handlers_test 的 user_permissions 发放）。
	admin := &model.User{ID: "admin", Role: model.RoleAdmin}
	if !svc.CanManageEP(admin) || !svc.CanManageShop(admin) {
		t.Fatal("admin 应经角色默认矩阵持有两把钥匙")
	}
	player := &model.User{ID: "player", Role: model.RolePlayer}
	if _, err := svc.ShopAdmin(player); AsAppError(err).Status != 403 {
		t.Fatal("普通玩家不应进入商城管理")
	}
	if _, err := svc.SaveShopBrand(player, model.ShopBrand{}); AsAppError(err).Status != 403 {
		t.Fatal("普通玩家不可改商品")
	}
	if _, err := svc.ShopShipping(player, "x"); AsAppError(err).Status != 403 {
		t.Fatal("普通玩家不可看收货地址")
	}
}

func TestShopMonthlySchedulePreservesDay(t *testing.T) {
	// 即时执行和停服后补发两个月，3 月均应在 31 日释放。
	for _, year := range []int{2027, 2028} {
		first := time.Date(year, 1, 31, 0, 30, 0, 0, shopLocation).UTC()
		item := model.ShopProduct{Planned: 9, BatchSize: 2, NextReleaseAt: &first}
		missed := item
		qty, next := dueShopStock(&item, first)
		lastDay := time.Date(year, 3, 0, 0, 30, 0, 0, shopLocation)
		if qty != 2 || next == nil || !next.Equal(lastDay) {
			t.Fatalf("2 月补货日期错误 %v", next)
		}
		item.NextReleaseAt = next
		item.Planned -= qty
		qty, next = dueShopStock(&item, lastDay)
		total, catchup := dueShopStock(&missed, lastDay)
		march := time.Date(year, 3, 31, 0, 30, 0, 0, shopLocation)
		if qty != 2 || total != 4 || next == nil || catchup == nil || !next.Equal(march) || !next.Equal(*catchup) {
			t.Fatalf("补货日期漂移：按时处理 %v，补发 %v", next, catchup)
		}
	}
	// 北京时间每月 1 日，UTC 实际在前一个月。不能因持久化时区变化而提前。
	utc := time.Date(2026, 12, 31, 16, 10, 0, 0, time.UTC)
	p := model.ShopProduct{Planned: 3, BatchSize: 1, NextReleaseAt: &utc}
	_, next := dueShopStock(&p, utc)
	if p.ReleaseDay != 1 || next == nil || !next.Equal(utc.AddDate(0, 1, 0)) {
		t.Fatalf("跨年目标日错误 %d / %v", p.ReleaseDay, next)
	}
}

func TestShopCampaignValidation(t *testing.T) {
	now := shopNow()
	later := now.Add(time.Hour)
	valid := model.ShopCampaign{ID: "summer", BrandID: "evo", Title: "夏季活动", ImageURL: "/assets/cover.webp", LinkURL: "https://example.com/", StartsAt: &now, EndsAt: &later}
	if err := validateShopCampaign(&valid); err != nil {
		t.Fatal(err)
	}
	for _, edit := range []func(*model.ShopCampaign){
		func(c *model.ShopCampaign) { c.Title = " " },
		func(c *model.ShopCampaign) { c.ID = "bad/id" },
		func(c *model.ShopCampaign) { c.ProductID = "bad/id" },
		func(c *model.ShopCampaign) { c.BrandID = "" },
		func(c *model.ShopCampaign) { c.ImageURL = "//bad" },
		func(c *model.ShopCampaign) { c.LinkURL = "/assets/link" },
		func(c *model.ShopCampaign) { c.LinkURL = "http://example.com/" },
		func(c *model.ShopCampaign) { c.EndsAt = &now },
		func(c *model.ShopCampaign) { c.StartsAt, c.EndsAt = &later, &now },
	} {
		in := valid
		edit(&in)
		if err := validateShopCampaign(&in); err == nil {
			t.Errorf("未拒绝无效宣传位 %+v", in)
		}
	}
}

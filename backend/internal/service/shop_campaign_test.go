package service

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

func TestShopPostgresBrandEvents(t *testing.T) {
	f := shopFixtureFor(t, false)
	f.must(f.DB.AutoMigrate(&model.Tournament{}))
	event := func(status model.TournamentStatus) string {
		id := uuid.NewString()
		f.must(f.DB.Create(&model.Tournament{ID: id, Slug: "event-" + id, Title: "赛事" + id, StartsAt: shopNow(),
			Status: status, CreatedBy: f.admin.ID, CaptainQQGroup: "123456789"}).Error)
		return id
	}
	first, second := event(model.TStatusFinished), event(model.TStatusRegistering)
	in := model.ShopBrand{ID: "sponsor", Name: "赞助品牌", Active: true, StoreURL: "https://example.com/store", CoverURL: "/assets/cover.jpg"}
	for _, ids := range []model.StringList{
		{event(model.TStatusDraft)}, {event(model.TStatusCancelled)}, {event("hidden")}, {uuid.NewString()}, {first, first}, {"bad-id"},
	} {
		in.EventIDs = ids
		_, err := f.SaveShopBrand(f.admin, in)
		f.expect(err, 400)
	}
	in.EventIDs = model.StringList{second, first}
	in.Events = []model.ShopEvent{{ID: "伪造赛事"}}
	in.StoreURL = "http://example.com"
	_, err := f.SaveShopBrand(f.admin, in)
	f.expect(err, 400)
	in.StoreURL = "https://example.com"
	brand, err := f.SaveShopBrand(f.admin, in)
	f.must(err)
	if len(brand.Events) != 2 || brand.Events[0].ID != second || brand.Events[1].ID != first || brand.Events[0].Slug != "event-"+second || brand.Events[0].StartsAt.IsZero() {
		t.Fatalf("品牌未按配置顺序返回公开赛事 %+v", brand)
	}
	_, err = f.SaveShopBrand(f.admin, in)
	f.expect(err, 409)

	f.must(f.DB.Model(&model.Tournament{}).Where("id=?", first).Update("status", model.TStatusCancelled).Error)
	f.must(f.DB.Model(&model.Tournament{}).Where("id=?", second).Update("title", "更名后的赛事").Error)
	public, err := f.ShopCatalog()
	f.must(err)
	admin, err := f.ShopAdmin(f.admin)
	f.must(err)
	for _, catalog := range []*ShopCatalog{public, &admin.ShopCatalog} {
		raw, err := json.Marshal(catalog)
		f.must(err)
		if strings.Contains(string(raw), first) || strings.Contains(string(raw), "123456789") || !strings.Contains(string(raw), "更名后的赛事") {
			t.Fatal("赛事失效后仍返回赛事编号、泄露隐私字段或未使用当前标题")
		}
		b := catalog.Brands[1]
		if len(b.EventIDs) != 1 || len(b.Events) != 1 || b.EventIDs[0] != second || b.Events[0].ID != second {
			t.Fatalf("失效赛事过滤错误 %+v", b)
		}
	}
	f.must(f.DB.Where("id=?", second).Delete(&model.Tournament{}).Error)
	public, err = f.ShopCatalog()
	f.must(err)
	if len(public.Brands[1].EventIDs) != 0 || public.Brands[1].Events == nil || len(public.Brands[1].Events) != 0 {
		t.Fatal("赛事删除后应返回空数组")
	}
}

func TestShopPostgresCampaigns(t *testing.T) {
	f := shopFixtureFor(t, true)
	p := f.product("pad", model.ShopPhysical, 2)
	p.DisplayTier, p.Gallery, p.DetailURL, p.BuyURL, p.DeliveryNote = "flagship", model.StringList{"/assets/a.webp", "https://example.com/b.jpg"}, "/uploads/detail.webp", "https://example.com/item", "预计三天内发货"
	p, err := f.SaveShopProduct(f.admin, *p)
	f.must(err)
	other, err := f.SaveShopBrand(f.admin, model.ShopBrand{ID: "other", Name: "其他品牌", CoverURL: "/assets/cover.webp", Active: true})
	f.must(err)
	in := model.ShopCampaign{ID: "feature", BrandID: "evo", Title: "新品", Active: true}
	_, err = f.SaveShopCampaign(f.user(0), in)
	f.expect(err, 403)
	_, err = f.SaveShopCampaign(f.admin, in)
	f.expect(err, 400)
	in.BrandID, in.ProductID = other.ID, p.ID
	_, err = f.SaveShopCampaign(f.admin, in)
	f.expect(err, 400)
	in.BrandID = p.BrandID
	c, err := f.SaveShopCampaign(f.admin, in)
	f.must(err)
	_, err = f.SaveShopCampaign(f.admin, in)
	f.expect(err, 409)
	stale := *c
	c.Title = "新品上市"
	c, err = f.SaveShopCampaign(f.admin, *c)
	f.must(err)
	_, err = f.SaveShopCampaign(f.admin, stale)
	f.expect(err, 409)
	changed := *p
	changed.BrandID = other.ID
	_, err = f.SaveShopProduct(f.admin, changed)
	f.expect(err, 409)

	cover := model.ShopCampaign{ID: "cover", BrandID: other.ID, Title: "品牌封面", Sort: -1, Active: true, LinkURL: "https://example.com/"}
	_, err = f.SaveShopCampaign(f.admin, cover)
	f.must(err)
	noCover := *other
	noCover.CoverURL = ""
	_, err = f.SaveShopBrand(f.admin, noCover)
	f.expect(err, 409)
	now := shopNow()
	later, earlier := now.Add(time.Hour), now.Add(-time.Hour)
	for _, v := range []model.ShopCampaign{
		{ID: "future", StartsAt: &later, Active: true},
		{ID: "past", EndsAt: &earlier, Active: true},
		{ID: "hidden", Active: false},
	} {
		v.BrandID, v.Title, v.ImageURL = p.BrandID, "预设宣传", "/assets/banner.png"
		_, err = f.SaveShopCampaign(f.admin, v)
		f.must(err)
	}
	public, err := f.ShopCatalog()
	f.must(err)
	if len(public.Campaigns) != 2 || public.Campaigns[0].ID != cover.ID || public.Campaigns[1].Title != c.Title {
		t.Fatalf("宣传位筛选或顺序错误 %+v", public.Campaigns)
	}
	item := public.Products[0]
	if len(item.Gallery) != 2 || item.Gallery[1] != p.Gallery[1] || item.BuyURL != p.BuyURL || item.DetailURL != p.DetailURL || item.DeliveryNote != p.DeliveryNote || item.DisplayTier != "flagship" {
		t.Fatalf("展示数据未保留 %+v", item)
	}
	exactEnd, err := shopCampaigns(f.DB, false, earlier)
	f.must(err)
	exactStart, err := shopCampaigns(f.DB, false, later)
	f.must(err)
	if len(exactEnd) != 2 || len(exactStart) != 3 {
		t.Fatal("宣传位显示时间应包含开始，不含结束")
	}
	p.Active, other.Active = false, false
	_, err = f.SaveShopProduct(f.admin, *p)
	f.must(err)
	_, err = f.SaveShopBrand(f.admin, *other)
	f.must(err)
	public, err = f.ShopCatalog()
	f.must(err)
	if len(public.Campaigns) != 0 || public.Campaigns == nil {
		t.Fatal("品牌或商品下架后仍公开宣传位")
	}
	admin, err := f.ShopAdmin(f.admin)
	f.must(err)
	if len(admin.Campaigns) != 5 {
		t.Fatal("后台应保留所有宣传位")
	}
	var count int64
	f.must(f.DB.Model(&model.AuditLog{}).Where("action=? AND actor_id=?", "shop.campaign.save", f.admin.ID).Count(&count).Error)
	if count != 6 {
		t.Fatalf("宣传位更新审计错误 %d", count)
	}
}

func TestShopPostgresCatalogUpgrade(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("old", model.ShopPhysical, 3)
	// 只在测试专用临时 schema 还原先前版本的列集，保留已有商品行。
	f.must(f.DB.Exec("ALTER TABLE shop_brands DROP COLUMN cover_url,DROP COLUMN store_url,DROP COLUMN event_ids").Error)
	f.must(f.DB.Exec("ALTER TABLE shop_products DROP COLUMN gallery,DROP COLUMN detail_url,DROP COLUMN buy_url,DROP COLUMN delivery_note,DROP COLUMN display_tier").Error)
	sql, err := os.ReadFile("../../migrations/0040_shop.sql")
	f.must(err)
	f.must(f.DB.Exec(string(sql)).Error)
	f.must(f.DB.AutoMigrate(model.ShopModels()...))
	catalog, err := f.ShopCatalog()
	f.must(err)
	old := catalog.Products[0]
	if old.ID != p.ID || old.Stock != 3 || old.DisplayTier != "standard" || old.Gallery == nil || len(old.Gallery) != 0 || catalog.Brands[0].EventIDs == nil {
		t.Fatalf("升级后旧商品或品牌默认值错误 %+v", catalog)
	}
}

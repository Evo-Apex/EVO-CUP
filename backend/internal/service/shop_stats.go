package service

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

// 波 P109：品牌曝光统计。beacon 公开写（fire-and-forget），catalog 读取时
// 按 30 天窗口聚合注入——品牌方自助入驻（P110）之前，先把数据底子打出来。

// loadShopBrandStats 给品牌列表注入 30 天曝光统计（公开目录与 admin 共用）。
// 没有记录的品牌 Stats 保持 nil，前端按「-」显示。
func loadShopBrandStats(db *gorm.DB, brands []model.ShopBrand) error {
	if len(brands) == 0 {
		return nil
	}
	ids := make([]string, 0, len(brands))
	for i := range brands {
		ids = append(ids, brands[i].ID)
	}
	since := time.Now().AddDate(0, 0, -29).Format("2006-01-02")
	var rows []struct {
		BrandID string `gorm:"column:brand_id"`
		Day     string
		Views   int64
		Clicks  int64
	}
	if err := db.Table("shop_brand_stat_dailies").
		Select("brand_id, day, views, clicks").
		Where("brand_id IN ? AND day >= ?", ids, since).
		Order("day").Find(&rows).Error; err != nil {
		return err
	}
	byID := make(map[string]*model.ShopBrandStats, len(rows))
	daily := make(map[string][]model.ShopBrandStatDay, len(rows))
	for _, r := range rows {
		v := byID[r.BrandID]
		if v == nil {
			v = &model.ShopBrandStats{}
			byID[r.BrandID] = v
		}
		v.Views += r.Views
		v.Clicks += r.Clicks
		daily[r.BrandID] = append(daily[r.BrandID], model.ShopBrandStatDay{Day: r.Day, Views: r.Views, Clicks: r.Clicks})
	}
	for i := range brands {
		if v := byID[brands[i].ID]; v != nil {
			v.Daily = daily[brands[i].ID]
			brands[i].Stats = v
		}
	}
	return nil
}

// RecordBrandStat 曝光 beacon：kind 为 view（品牌详情页浏览）或 click
// （轮播/商品卡品牌入口点击），按 (brand_id, day) upsert 日聚合 +1。
// 品牌不存在回 400——beacon 是 fire-and-forget，前端不读响应，这条只防脏 id。
func (s *Service) RecordBrandStat(brandID, kind string) error {
	if kind != "view" && kind != "click" {
		return BadRequest("曝光类型只能是 view 或 click")
	}
	var count int64
	if err := s.DB.Model(&model.ShopBrand{}).Where("id = ?", brandID).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return BadRequest("品牌不存在")
	}
	col := "views"
	if kind == "click" {
		col = "clicks"
	}
	day := time.Now().Format("2006-01-02")
	return s.DB.Exec(`INSERT INTO shop_brand_stat_dailies (brand_id, day, `+col+`) VALUES (?, ?, 1)
		ON CONFLICT (brand_id, day) DO UPDATE SET `+col+` = shop_brand_stat_dailies.`+col+` + 1`,
		brandID, day).Error
}

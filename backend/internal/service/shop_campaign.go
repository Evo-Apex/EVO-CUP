package service

import (
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 只保存可见赛事的 ID。在公开目录和后台读取时再次检查，赛事撤回后连 ID 也不返回。
func normalizeShopEvents(brand *model.ShopBrand) error {
	seen := make(map[string]bool, len(brand.EventIDs))
	for i, raw := range brand.EventIDs {
		id, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil {
			return BadRequest("第 %d 项赛事编号无效", i+1)
		}
		key := id.String()
		if seen[key] {
			return BadRequest("请勿重复关联同一赛事")
		}
		seen[key] = true
		brand.EventIDs[i] = key
	}
	return nil
}

func loadShopEvents(db *gorm.DB, brands []model.ShopBrand, saving bool) error {
	ids := make([]string, 0)
	seen := make(map[string]bool)
	for _, b := range brands {
		for _, id := range b.EventIDs {
			if !seen[id] {
				ids = append(ids, id)
				seen[id] = true
			}
		}
	}
	visible := make(map[string]model.ShopEvent, len(ids))
	statuses := []model.TournamentStatus{model.TStatusRegistering, model.TStatusCheckin, model.TStatusOngoing, model.TStatusFinished}
	// 目录中不同品牌可能赞助同一场比赛，按赛事批量查询，再按各品牌配置的顺序组装。
	for len(ids) > 0 {
		n := min(len(ids), 1000)
		var rows []model.ShopEvent
		q := db.Model(&model.Tournament{}).Select("id", "title", "starts_at", "slug").
			Where("id IN ? AND status IN ?", ids[:n], statuses)
		if saving {
			q = q.Clauses(clause.Locking{Strength: "SHARE"})
		}
		if err := q.Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			visible[row.ID] = row
		}
		ids = ids[n:]
	}
	for i := range brands {
		b := &brands[i]
		configured := b.EventIDs
		b.EventIDs = make(model.StringList, 0, len(configured))
		b.Events = make([]model.ShopEvent, 0, len(configured))
		for _, id := range configured {
			event, ok := visible[id]
			if !ok {
				if saving {
					return BadRequest("只能关联当前公开的站内赛事，请刷新赛事列表")
				}
				continue
			}
			b.EventIDs = append(b.EventIDs, id)
			b.Events = append(b.Events, event)
		}
	}
	return nil
}

func validateShopCampaign(c *model.ShopCampaign) error {
	c.Title = strings.TrimSpace(c.Title)
	c.Subtitle = strings.TrimSpace(c.Subtitle)
	c.ImageURL = strings.TrimSpace(c.ImageURL)
	c.LinkURL = strings.TrimSpace(c.LinkURL)
	c.CtaText = strings.TrimSpace(c.CtaText)
	c.CtaURL = strings.TrimSpace(c.CtaURL)
	if !shopSlug.MatchString(c.ID) || !shopSlug.MatchString(c.BrandID) || c.ProductID != "" && !shopSlug.MatchString(c.ProductID) {
		return BadRequest("请检查宣传位、品牌和关联商品代号")
	}
	if !shopText(c.Title, 100) || c.Subtitle != "" && !shopText(c.Subtitle, 180) {
		return BadRequest("请填写宣传标题（最多 100 字），副标题最多 180 字")
	}
	if !shopURL(c.ImageURL, true) || !shopURL(c.LinkURL, false) {
		return BadRequest("请检查宣传图和 HTTPS 跳转链接")
	}
	// 波 P113：附加按钮——开了显示就要有名称（最多 40 字）；链接留空 = 跳关联
	// 商品/品牌，填了就要是 HTTPS。没开显示时名称链接都允许留空（清了不报错）。
	if c.CtaEnabled {
		if !shopText(c.CtaText, 40) {
			return BadRequest("附加按钮已开启，请填写按钮名称（最多 40 字）")
		}
		if !shopURL(c.CtaURL, false) {
			return BadRequest("附加按钮链接需为 HTTPS（留空则跳关联商品/品牌）")
		}
	} else {
		c.CtaURL = ""
	}
	if c.StartsAt != nil && c.EndsAt != nil && !c.EndsAt.Truncate(time.Microsecond).After(c.StartsAt.Truncate(time.Microsecond)) {
		return BadRequest("宣传结束时间必须晚于开始时间")
	}
	return nil
}

// 商品与品牌按兑换流程相同的顺序加锁，避免刚验证过的关联被并发编辑破坏。
func checkShopCampaignLinks(tx *gorm.DB, c *model.ShopCampaign) error {
	if c.ProductID != "" {
		var p model.ShopProduct
		q := tx.Select("id", "brand_id").Clauses(clause.Locking{Strength: "SHARE"}).
			Where("id=?", c.ProductID).Limit(1).Find(&p)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 || p.BrandID != c.BrandID {
			return BadRequest("请选择该品牌下的商品")
		}
	}
	var b model.ShopBrand
	q := tx.Select("id", "cover_url").Clauses(clause.Locking{Strength: "SHARE"}).
		Where("id=?", c.BrandID).Limit(1).Find(&b)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return NotFound("请先创建该品牌")
	}
	if c.ProductID == "" && c.ImageURL == "" && b.CoverURL == "" {
		return BadRequest("未关联商品时，请添加宣传图或品牌封面")
	}
	return nil
}

func (s *Service) SaveShopCampaign(actor *model.User, in model.ShopCampaign) (*model.ShopCampaign, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	if err := validateShopCampaign(&in); err != nil {
		return nil, err
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var last model.ShopCampaign
		q := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", in.ID).Limit(1).Find(&last)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected > 0 && !last.UpdatedAt.Equal(in.UpdatedAt.Truncate(time.Microsecond)) {
			return Conflict("宣传位刚刚更新，请刷新后再修改")
		}
		if err := checkShopCampaignLinks(tx, &in); err != nil {
			return err
		}
		in.CreatedAt = last.CreatedAt
		if q.RowsAffected == 0 {
			in.UpdatedAt = time.Time{}
			result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&in)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("宣传位代号已被使用，请刷新")
			}
		} else if err := tx.Save(&in).Error; err != nil {
			return err
		}
		state := "下架"
		if in.Active {
			state = "启用"
		}
		return shopAudit(tx, actor, "campaign.save", "campaign", in.ID, state+" · "+in.Title)
	})
	return &in, err
}

func shopCampaigns(db *gorm.DB, includeHidden bool, now time.Time) ([]model.ShopCampaign, error) {
	rows := []model.ShopCampaign{}
	q := db.Table("shop_campaigns c").Select("c.*").Order("c.sort, c.id")
	if !includeHidden {
		// 波 P107：品牌合约期传播——品牌到期/未开始，宣传位同步从前台消失。
		q = q.Joins("JOIN shop_brands b ON b.id=c.brand_id AND b.active AND (b.starts_at IS NULL OR b.starts_at<=?) AND (b.ends_at IS NULL OR b.ends_at>?)", now, now).
			Joins("LEFT JOIN shop_products p ON p.id=c.product_id AND p.brand_id=b.id AND p.active").
			Where("c.active AND (c.starts_at IS NULL OR c.starts_at<=?) AND (c.ends_at IS NULL OR c.ends_at>?)", now, now).
			Where("(p.id IS NOT NULL OR (c.product_id='' AND (c.image_url<>'' OR b.cover_url<>'')))")
	}
	err := q.Scan(&rows).Error
	return rows, err
}

package service

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

var (
	shopSlug       = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	shopRequestKey = regexp.MustCompile(`^[A-Za-z0-9:_-]{1,96}$`)
)

// 店铺图片使用站内素材、站内上传图或 HTTPS。官网链接只允许 HTTPS 绝对地址。
func shopURL(raw string, media bool) bool {
	if raw == "" {
		return true
	}
	if utf8.RuneCountInString(raw) > 512 || strings.ContainsAny(raw, "\\\r\n\t ") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
		return false
	}
	if media && (strings.HasPrefix(raw, "/assets/") || strings.HasPrefix(raw, "/uploads/")) {
		return !strings.Contains(u.Path, "..") && !strings.Contains(u.Path, "\\")
	}
	return u.Scheme == "https" && u.Hostname() != ""
}

func shopText(value string, n int) bool {
	return value != "" && !strings.ContainsRune(value, 0) && utf8.RuneCountInString(value) <= n
}

func (s *Service) SaveShopBrand(actor *model.User, in model.ShopBrand) (*model.ShopBrand, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Website = strings.TrimSpace(in.Website)
	in.LogoURL = strings.TrimSpace(in.LogoURL)
	in.CoverURL = strings.TrimSpace(in.CoverURL)
	in.StoreURL = strings.TrimSpace(in.StoreURL)
	if !shopSlug.MatchString(in.ID) {
		return nil, BadRequest("品牌代号需为 1 至 64 位小写字母、数字或连字符")
	}
	if !shopText(in.Name, 80) || in.Description != "" && !shopText(in.Description, 2000) {
		return nil, BadRequest("请填写品牌名（最多 80 字），简介最多 2000 字")
	}
	if !shopURL(in.LogoURL, true) || !shopURL(in.CoverURL, true) || !shopURL(in.Website, false) || !shopURL(in.StoreURL, false) {
		return nil, BadRequest("请检查品牌图片、官网和旗舰店 HTTPS 链接")
	}
	// 波 P107：品牌合约期——结束需晚于开始（check 约束之外的友好提示）。
	if in.StartsAt != nil && in.EndsAt != nil && !in.EndsAt.After(*in.StartsAt) {
		return nil, BadRequest("品牌合约的结束时间需晚于开始时间")
	}
	if err := normalizeShopEvents(&in); err != nil {
		return nil, err
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var last model.ShopBrand
		q := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", in.ID).Limit(1).Find(&last)
		if q.Error != nil {
			return q.Error
		}
		brands := []model.ShopBrand{in}
		if err := loadShopEvents(tx, brands, true); err != nil {
			return err
		}
		in = brands[0]
		in.CreatedAt = last.CreatedAt
		if q.RowsAffected == 0 {
			in.UpdatedAt = time.Time{}
			result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&in)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("品牌代号已被使用，请刷新")
			}
		} else {
			if !last.UpdatedAt.Equal(in.UpdatedAt.Truncate(time.Microsecond)) {
				return Conflict("该品牌已更新，请刷新后再修改")
			}
			if last.CoverURL != "" && in.CoverURL == "" {
				var used int64
				if err := tx.Model(&model.ShopCampaign{}).Where("brand_id=? AND product_id='' AND image_url=''", in.ID).Count(&used).Error; err != nil {
					return err
				}
				if used > 0 {
					return Conflict("宣传位正在使用品牌封面，请先为宣传位添加背景图或关联商品")
				}
			}
			if err := tx.Save(&in).Error; err != nil {
				return err
			}
		}
		return shopAudit(tx, actor, "brand.save", "brand", in.ID, in.Name)
	})
	return &in, err
}

// DeleteShopBrand 删除一个合作品牌（波 P106）：品牌名下没有商品也没有宣传位
// 才删得掉——有挂钩的先删商品/宣传位，或者隐藏品牌（隐藏会连带隐藏商品和
// 宣传位，但品牌行还在）。锁行 + 计数前置校验 + 审计。
func (s *Service) DeleteShopBrand(actor *model.User, id string) error {
	if err := s.shopManager(actor); err != nil {
		return err
	}
	id = strings.TrimSpace(id)
	if !shopSlug.MatchString(id) {
		return BadRequest("品牌代号无效")
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var locked model.ShopBrand
		q := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", id).Limit(1).Find(&locked)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return NotFound("品牌不存在")
		}
		var products int64
		if err := tx.Model(&model.ShopProduct{}).Where("brand_id=?", id).Count(&products).Error; err != nil {
			return err
		}
		if products > 0 {
			return Conflict("%s 名下还有 %d 件商品，先删商品再删品牌", locked.Name, products)
		}
		var campaigns int64
		if err := tx.Model(&model.ShopCampaign{}).Where("brand_id=?", id).Count(&campaigns).Error; err != nil {
			return err
		}
		if campaigns > 0 {
			return Conflict("%s 名下还有 %d 个宣传位，先删宣传位再删品牌", locked.Name, campaigns)
		}
		if err := tx.Delete(&model.ShopBrand{}, "id=?", id).Error; err != nil {
			return err
		}
		return shopAudit(tx, actor, "brand.delete", "brand", id, locked.Name)
	})
}

// ReorderShopBrands 拖拽重排（波 P107）：ids 按新顺序，sort 从 0 顺次写回。
// 全量校验代号 + 存在性，一个事务里逐条 update——品牌量级（百内）足够快。
func (s *Service) ReorderShopBrands(actor *model.User, ids []string) error {
	if err := s.shopManager(actor); err != nil {
		return err
	}
	if len(ids) == 0 || len(ids) > 500 {
		return BadRequest("一次请提交 1 至 500 个品牌代号")
	}
	seen := map[string]bool{}
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if !shopSlug.MatchString(id) {
			return BadRequest("品牌代号无效")
		}
		if seen[id] {
			return BadRequest("品牌代号重复")
		}
		seen[id] = true
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var found int64
		if err := tx.Model(&model.ShopBrand{}).Where("id IN ?", ids).Count(&found).Error; err != nil {
			return err
		}
		if found != int64(len(ids)) {
			return NotFound("有品牌不存在，请刷新后重试")
		}
		for i, raw := range ids {
			if err := tx.Model(&model.ShopBrand{}).Where("id=?", strings.TrimSpace(raw)).Update("sort", i).Error; err != nil {
				return err
			}
		}
		return shopAudit(tx, actor, "brand.reorder", "brand", "", fmt.Sprintf("重排 %d 个品牌", len(ids)))
	})
}

func validateShopProduct(p *model.ShopProduct) error {
	p.Name = strings.TrimSpace(p.Name)
	p.Category = strings.TrimSpace(p.Category)
	p.ImageURL = strings.TrimSpace(p.ImageURL)
	p.DetailURL = strings.TrimSpace(p.DetailURL)
	p.BuyURL = strings.TrimSpace(p.BuyURL)
	p.DeliveryNote = strings.TrimSpace(p.DeliveryNote)
	p.DisplayTier = strings.TrimSpace(p.DisplayTier)
	if !shopSlug.MatchString(p.ID) || !shopSlug.MatchString(p.BrandID) {
		return BadRequest("请填写有效的商品和品牌代号")
	}
	if !shopText(p.Name, 100) || !shopText(p.Category, 40) {
		return BadRequest("请填写商品名（最多 100 字）和分类（最多 40 字）")
	}
	if p.Subtitle != "" && !shopText(p.Subtitle, 180) || p.Description != "" && !shopText(p.Description, 5000) {
		return BadRequest("商品副标题最多 180 字，详情最多 5000 字")
	}
	if !shopURL(p.ImageURL, true) || !shopURL(p.DetailURL, true) {
		return BadRequest("商品图片需为站内素材、上传图片或 HTTPS 地址")
	}
	if !shopURL(p.BuyURL, false) {
		return BadRequest("官方购买渠道需使用 HTTPS 链接")
	}
	if len(p.Gallery) > 8 {
		return BadRequest("除主图外，最多可添加 8 张商品图")
	}
	if p.Gallery == nil {
		p.Gallery = model.StringList{}
	}
	for i, raw := range p.Gallery {
		image := strings.TrimSpace(raw)
		if image == "" || !shopURL(image, true) {
			return BadRequest("请检查第 %d 张商品图的地址", i+1)
		}
		p.Gallery[i] = image
	}
	if p.DeliveryNote != "" && !shopText(p.DeliveryNote, 1000) {
		return BadRequest("发货说明最多 1000 字")
	}
	switch p.DisplayTier {
	case "":
		p.DisplayTier = "standard"
	case "standard", "premium", "flagship", "limited":
	default:
		return BadRequest("请选择有效的商品展示等级")
	}
	if p.Price < 1 || p.Price > 1_000_000_000 {
		return BadRequest("商品价格需为 1 至 10 亿之间的整数 EP")
	}
	switch p.Kind {
	case model.ShopPhysical:
		if p.Fulfillment != "platform" && p.Fulfillment != "sponsor" {
			return BadRequest("实物需选择平台或赞助商发货")
		}
	case model.ShopCodeItem, model.ShopCosmetic:
		if p.Fulfillment != "auto" {
			return BadRequest("兑换码和装扮使用自动发放")
		}
	default:
		return BadRequest("商品类型无效")
	}
	if p.ConfirmHours == 0 {
		p.ConfirmHours = 48
	}
	if p.ConfirmHours < 1 || p.ConfirmHours > 8760 || p.LimitDays < 0 || p.LimitDays > 36500 || p.ReleaseDays < 0 || p.ReleaseDays > 36500 {
		return BadRequest("请检查预约确认时限、限兑天数和补货间隔")
	}
	if min(p.Stock, p.Planned, p.MaxQueue, p.BatchSize) < 0 || max(p.Stock, p.Planned, p.MaxQueue, p.BatchSize) > 100_000_000 {
		return BadRequest("请填写有效的库存、每批数量和预约人数")
	}
	if p.Planned == 0 {
		p.NextReleaseAt = nil
	} else if p.NextReleaseAt != nil && p.BatchSize < 1 {
		return BadRequest("定时补货需要指定每批数量")
	} else if p.Reservable && p.NextReleaseAt == nil {
		return BadRequest("允许预约的计划库存需要指定补货时间")
	}
	return nil
}

func (s *Service) SaveShopProduct(actor *model.User, in model.ShopProduct) (*model.ShopProduct, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	if err := validateShopProduct(&in); err != nil {
		return nil, err
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var last model.ShopProduct
		q := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", in.ID).Limit(1).Find(&last)
		if q.Error != nil {
			return q.Error
		}
		in.ReleaseDay = targetShopDay(&in, &last)
		var brand model.ShopBrand
		found := tx.Select("id").Where("id=?", in.BrandID).Limit(1).Find(&brand)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 0 {
			return NotFound("请先创建该品牌")
		}
		in.CreatedAt = last.CreatedAt
		if q.RowsAffected == 0 {
			if in.Kind == model.ShopCodeItem && in.Stock+in.Planned != 0 {
				return BadRequest("请先以零库存创建商品，再导入兑换码")
			}
			in.UpdatedAt = time.Time{}
			result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&in)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("商品代号已被使用，请刷新")
			}
		} else {
			// 用户兑换、退款和系统补货也会更新此时间。过期编辑不能把刚兑换掉的库存写回去。
			if !last.UpdatedAt.Equal(in.UpdatedAt.Truncate(time.Microsecond)) {
				return Conflict("商品或库存刚刚变动，请刷新后再修改")
			}
			if last.BrandID != in.BrandID {
				var linked int64
				if err := tx.Model(&model.ShopCampaign{}).Where("product_id=?", in.ID).Count(&linked).Error; err != nil {
					return err
				}
				if linked > 0 {
					return Conflict("此商品仍有关联宣传位，请先解除关联再修改品牌")
				}
			}
			if last.Kind != in.Kind {
				return Conflict("商品类型不能变更，请另建新商品")
			}
			if in.Kind == model.ShopCodeItem && in.Stock+in.Planned != last.Stock+last.Planned {
				return Conflict("兑换码总库存由导入和发放决定")
			}
			n, err := shopQueuedCount(tx, in.ID)
			if err != nil {
				return err
			}
			if n > 0 && (int64(in.Planned+in.Stock) < n || in.Planned > 0 && in.NextReleaseAt == nil) {
				return Conflict("已有 %d 人预约，请保留足够的库存和补货计划", n)
			}
			if err := allocateShopStock(tx, &in, last.Stock, shopNow()); err != nil {
				return err
			}
			if err := tx.Save(&in).Error; err != nil {
				return err
			}
		}
		detail := fmt.Sprintf("%s，%d EP，现货 %d，计划 %d", in.Name, in.Price, in.Stock, in.Planned)
		return shopAudit(tx, actor, "product.save", "product", in.ID, detail)
	})
	return &in, err
}

// 兑换码、收件信息与快递单号不能出现在慢查询和错误 SQL 中。
func shopPrivate(tx *gorm.DB) *gorm.DB {
	return tx.Session(&gorm.Session{Logger: logger.Discard})
}

func (s *Service) AddShopCodes(actor *model.User, id string, codes []string) error {
	if err := s.shopManager(actor); err != nil {
		return err
	}
	if len(codes) == 0 || len(codes) > 1000 {
		return BadRequest("每次请导入 1 至 1000 个兑换码")
	}
	rows := make([]model.ShopCode, len(codes))
	for i, code := range codes {
		code = strings.TrimSpace(code)
		if !shopText(code, 256) || strings.IndexFunc(code, unicode.IsControl) >= 0 {
			return BadRequest("第 %d 个兑换码为空、过长或含控制字符", i+1)
		}
		rows[i] = model.ShopCode{ID: uuid.NewString(), ProductID: id, Code: code}
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		p, err := lockShopProduct(tx, id)
		if err != nil {
			return err
		}
		if p.Kind != model.ShopCodeItem {
			return BadRequest("只能为兑换码商品导入兑换码")
		}
		inserted := shopPrivate(tx).Clauses(clause.OnConflict{DoNothing: true}).Create(&rows)
		if inserted.Error != nil {
			return inserted.Error
		}
		if inserted.RowsAffected != int64(len(rows)) {
			return Conflict("兑换码存在重复，本批未导入")
		}
		previous := p.Stock
		p.Stock += len(rows)
		if err := allocateShopStock(tx, p, previous, shopNow()); err != nil {
			return err
		}
		if err := tx.Save(p).Error; err != nil {
			return err
		}
		return shopAudit(tx, actor, "codes.add", "product", id, fmt.Sprintf("导入 %d 个兑换码", len(rows)))
	})
}

package service

import (
	"errors"
	"fmt"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func shopQueuedCount(tx *gorm.DB, id string) (int64, error) {
	var n int64
	err := tx.Model(&model.ShopOrder{}).Where("product_id=? AND status=?", id, model.ShopQueued).Count(&n).Error
	return n, err
}

// 持有商品锁时，先把现货分给队首，再让剩余数量进入可兑换库存。
// 预约处理不碰 EP。资格在确认时扣除，在取消或过期时解冻。
func allocateShopStock(tx *gorm.DB, p *model.ShopProduct, oldStock int, now time.Time) error {
	if p.Stock <= 0 {
		return nil
	}
	var queue []model.ShopOrder
	if err := tx.Where("product_id=? AND status=?", p.ID, model.ShopQueued).
		Order("created_at, id").Limit(p.Stock).Find(&queue).Error; err != nil {
		return err
	}
	for i := range queue {
		o := &queue[i]
		expiry := now.Add(time.Duration(o.ConfirmHours) * time.Hour)
		if err := tx.Model(o).Updates(map[string]any{"status": model.ShopReady, "expires_at": expiry}).Error; err != nil {
			return err
		}
		if err := shopNotice(tx, o, "预约商品已到货", fmt.Sprintf("已为你预留 1 件，请在 %d 小时内确认兑换", o.ConfirmHours)); err != nil {
			return err
		}
		p.Stock--
	}
	// 有现货才通知心愿单订阅者，已在预约队列内的选手会收到专属通知。
	if oldStock == 0 && p.Stock > 0 && p.Active {
		return tx.Exec(`INSERT INTO notifications (id,user_id,type,title,body,link,is_read,created_at)
            SELECT gen_random_uuid(),w.user_id,'shop_restock','心愿单商品已补货',?,?,false,?
            FROM shop_wishes w WHERE w.product_id=? AND EXISTS (SELECT 1 FROM shop_brands WHERE id=? AND active)
            AND NOT EXISTS (SELECT 1 FROM shop_orders o WHERE o.product_id=w.product_id AND o.user_id=w.user_id
              AND o.status IN ('ready','queued'))`,
			p.Name+" · 已有现货，可前往商城查看", "/store/products/"+p.ID, now, p.ID, p.BrandID).Error
	}
	return nil
}

func (s *Service) releaseShopReservation(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder, now time.Time, expired bool) error {
	actorID, status, reason := o.UserID, model.ShopCancelled, "取消预约"
	if expired {
		actorID, status, reason = "", model.ShopExpired, "预约已过期"
	}
	if err := s.postShopEP(tx, o, "release", actorID, reason); err != nil {
		return err
	}
	wasReady := o.Status == model.ShopReady
	if err := tx.Model(o).Updates(map[string]any{"status": status, "expires_at": nil}).Error; err != nil {
		return err
	}
	if expired {
		if err := shopNotice(tx, o, "预约已过期", fmt.Sprintf("已自动解冻 %d EP", o.Price)); err != nil {
			return err
		}
	}
	if !wasReady {
		return nil
	}
	p.Stock++
	if err := allocateShopStock(tx, p, p.Stock-1, now); err != nil {
		return err
	}
	return tx.Save(p).Error
}

type ShopReleaseInput struct {
	Quantity int    `json:"quantity"`
	Key      string `json:"key"`
}

// 提前释放已入库的计划库存，不增加库存总数，也不推迟原定的补货时间。
func (s *Service) ReleaseShopStock(actor *model.User, id string, in ShopReleaseInput) (*model.ShopProduct, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	if in.Quantity < 1 || !shopRequestKey.MatchString(in.Key) {
		return nil, BadRequest("请填写补货数量并提供请求编号")
	}
	var out *model.ShopProduct
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		p, err := lockShopProduct(tx, id)
		if err != nil {
			return err
		}
		out = p
		record := model.ShopRelease{ActorID: actor.ID, RequestKey: in.Key, ProductID: id, Quantity: in.Quantity}
		res := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&record)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			var last model.ShopRelease
			if err := tx.Where("actor_id=? AND request_key=?", actor.ID, in.Key).Take(&last).Error; err != nil {
				return err
			}
			if last.ProductID != id || last.Quantity != in.Quantity {
				return Conflict("该补货编号已用于其他操作")
			}
			return nil
		}
		if in.Quantity > p.Planned {
			return Conflict("计划库存不足，可提前释放 %d 件", p.Planned)
		}
		if err := movePlannedStock(tx, p, in.Quantity, shopNow()); err != nil {
			return err
		}
		return shopAudit(tx, actor, "release", "product", id, fmt.Sprintf("提前释放库存 %d 件", in.Quantity))
	})
	return out, err
}

func movePlannedStock(tx *gorm.DB, p *model.ShopProduct, n int, now time.Time) error {
	p.Planned -= n
	p.Stock += n
	if p.Planned == 0 {
		p.NextReleaseAt = nil
		p.ReleaseDay = 0
	}
	if err := allocateShopStock(tx, p, p.Stock-n, now); err != nil {
		return err
	}
	return tx.Save(p).Error
}

var shopLocation = time.FixedZone("UTC+8", 8*60*60)

// 按北京时间判断是否改了日期。只改时分、换时区表示或编辑商品资料，仍然保留原计划日。
func targetShopDay(p, last *model.ShopProduct) int {
	if p.NextReleaseAt == nil || p.ReleaseDays != 0 {
		return 0
	}
	y, m, d := p.NextReleaseAt.In(shopLocation).Date()
	if last.NextReleaseAt != nil && last.ReleaseDays == 0 && last.ReleaseDay > 0 {
		ly, lm, ld := last.NextReleaseAt.In(shopLocation).Date()
		if ly == y && lm == m && ld == d {
			return last.ReleaseDay
		}
	}
	return d
}

// 0 天按北京时间每月一次，短月只临时落到月末。按原日期推进，服务重启后补齐错过的批次。
func dueShopStock(p *model.ShopProduct, now time.Time) (int, *time.Time) {
	if p.NextReleaseAt == nil || p.BatchSize <= 0 || p.Planned <= 0 || p.NextReleaseAt.After(now) {
		return 0, p.NextReleaseAt
	}
	first := p.NextReleaseAt.In(shopLocation)
	if p.ReleaseDays == 0 && p.ReleaseDay == 0 {
		// 演示数据等也可直接写入，首批补货时一并记住计划日。
		p.ReleaseDay = first.Day()
	}
	next := first
	periods := 0
	for !next.After(now) {
		periods++
		if periods*p.BatchSize >= p.Planned {
			return p.Planned, nil
		}
		if p.ReleaseDays > 0 {
			next = first.AddDate(0, 0, periods*p.ReleaseDays)
		} else {
			last := time.Date(first.Year(), first.Month()+time.Month(periods)+1, 0, first.Hour(), first.Minute(), first.Second(), first.Nanosecond(), first.Location())
			next = last.AddDate(0, 0, min(p.ReleaseDay, last.Day())-last.Day())
		}
	}
	next = next.UTC()
	return periods * p.BatchSize, &next
}

// 每分钟一次。跨实例重复调用时重新检查订单状态、确认期限和下一批日期。
// 每笔超时各用一个事务，避免某个账号异常阻塞其他人的补货和解冻。
func (s *Service) ProcessShopReleases(now time.Time) error {
	var errorsSeen []error
	var stale []model.ShopOrder
	if err := s.DB.Select("id", "product_id").Where("status=? AND expires_at<=?", model.ShopReady, now).
		Order("expires_at, id").Find(&stale).Error; err != nil {
		return err
	}
	for _, ref := range stale {
		err := s.DB.Transaction(func(tx *gorm.DB) error {
			p, err := lockShopProduct(tx, ref.ProductID)
			if err != nil {
				return err
			}
			var o model.ShopOrder
			if err := tx.Where("id=?", ref.ID).Take(&o).Error; err != nil {
				return err
			}
			if o.Status != model.ShopReady || o.ExpiresAt == nil || o.ExpiresAt.After(now) {
				return nil
			}
			return s.releaseShopReservation(tx, p, &o, now, true)
		})
		if err != nil {
			errorsSeen = append(errorsSeen, fmt.Errorf("expire shop order %s: %w", ref.ID, err))
		}
	}
	var products []string
	if err := s.DB.Model(&model.ShopProduct{}).Where("next_release_at<=? AND planned>0", now).Pluck("id", &products).Error; err != nil {
		return err
	}
	for _, id := range products {
		err := s.DB.Transaction(func(tx *gorm.DB) error {
			p, err := lockShopProduct(tx, id)
			if err != nil {
				return err
			}
			n, next := dueShopStock(p, now)
			if n == 0 {
				return nil
			}
			p.NextReleaseAt = next
			return movePlannedStock(tx, p, n, now)
		})
		if err != nil {
			errorsSeen = append(errorsSeen, fmt.Errorf("release stock %s: %w", id, err))
		}
	}
	return errors.Join(errorsSeen...)
}

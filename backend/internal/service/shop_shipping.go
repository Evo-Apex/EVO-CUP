package service

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

type ShopDispatch struct {
	ClaimID  string `json:"claimId"`
	Carrier  string `json:"carrier"`
	Tracking string `json:"tracking"`
}

// 收货信息只按单查看，单独审计。后台列表、通知、EP 流水都不含联系信息。
func (s *Service) ShopShipping(actor *model.User, id string) (*model.ShopShipping, error) {
	var shipping model.ShopShipping
	err := s.withShippingOrder(actor, id, "SHARE", func(tx *gorm.DB, order *model.ShopOrder) error {
		if order.ClaimedBy == nil || *order.ClaimedBy != actor.ID || order.ClaimID == nil {
			return Conflict("只有办理该单的管理员可以查看收货信息")
		}
		if err := shopPrivate(tx).Where("order_id=?", order.ID).Take(&shipping).Error; err != nil {
			return err
		}
		return shopAudit(tx, actor, "shipping.read", "order", order.ID, "查看发货所需的收件信息")
	})
	if err != nil {
		return nil, err
	}
	return &shipping, nil
}

func (s *Service) ShipShopOrder(actor *model.User, id string, in ShopDispatch) (*ShopOrderView, error) {
	in.Carrier = strings.TrimSpace(in.Carrier)
	in.Tracking = strings.TrimSpace(in.Tracking)
	return s.shopOrderTx(actor, id, true, func(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder) error {
		if err := s.checkShippingManager(tx, actor); err != nil {
			return err
		}
		if !shopText(in.Carrier, 64) || !shopText(in.Tracking, 80) || strings.IndexFunc(in.Carrier+in.Tracking, unicode.IsControl) >= 0 {
			return BadRequest("请填写快递公司（最多 64 字）和运单号（最多 80 字）")
		}
		if (o.Status == model.ShopShipped || o.Status == model.ShopCompleted) && o.Carrier == in.Carrier && o.Tracking == in.Tracking {
			return nil
		}
		if o.Status != model.ShopPending || o.Kind != model.ShopPhysical {
			return Conflict("仅待发货的实物订单可发货")
		}
		if err := checkShopShipper(o); err != nil {
			return err
		}
		if err := requireShopClaim(actor, o, in.ClaimID); err != nil {
			return err
		}
		if err := shopPrivate(tx).Model(o).Updates(map[string]any{
			"status": model.ShopShipped, "carrier": in.Carrier, "tracking": in.Tracking,
			"claimed_by": nil, "claim_id": nil,
		}).Error; err != nil {
			return err
		}
		if err := tx.Where("order_id=?", o.ID).Delete(&model.ShopShipping{}).Error; err != nil {
			return err
		}
		if err := shopNotice(tx, o, "商品已发货", "可前往我的订单查看运单号"); err != nil {
			return err
		}
		return shopAudit(tx, actor, "ship", "order", o.ID, "实物已发货")
	})
}

// 付款后的撤单只支持未发货实物。已交付的数字权益和已发货商品不能通过此路径退款。
func (s *Service) RefundShopOrder(actor *model.User, id, reason, claimID string) (*ShopOrderView, error) {
	reason = strings.TrimSpace(reason)
	return s.shopOrderTx(actor, id, true, func(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder) error {
		if err := s.checkShippingManager(tx, actor); err != nil {
			return err
		}
		if !shopText(reason, 200) {
			return BadRequest("请填写撤单原因，最多 200 字")
		}
		if o.Status == model.ShopCancelled && o.PaidAt != nil {
			return nil
		}
		if o.Status != model.ShopPending || o.Kind != model.ShopPhysical {
			return Conflict("只有待发货的实物订单可取消并退回 EP")
		}
		if o.ClaimedBy != nil || o.ClaimID != nil || claimID != "" {
			if err := requireShopClaim(actor, o, claimID); err != nil {
				return err
			}
		}
		if err := s.postShopEP(tx, o, "refund", actor.ID, "订单退款"); err != nil {
			return err
		}
		if err := tx.Model(o).Updates(map[string]any{"status": model.ShopCancelled, "claimed_by": nil, "claim_id": nil}).Error; err != nil {
			return err
		}
		if err := tx.Where("order_id=?", o.ID).Delete(&model.ShopShipping{}).Error; err != nil {
			return err
		}
		p.Stock++
		if err := allocateShopStock(tx, p, p.Stock-1, shopNow()); err != nil {
			return err
		}
		if err := tx.Save(p).Error; err != nil {
			return err
		}
		if err := shopNotice(tx, o, "订单已取消", fmt.Sprintf("已退回 %d EP", o.Price)); err != nil {
			return err
		}
		return shopAudit(tx, actor, "refund", "order", o.ID, reason)
	})
}

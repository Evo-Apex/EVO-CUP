package service

import (
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 仅在后台订单列表添加处理信息，玩家接口仍使用 ShopOrderView。
type ShopAdminOrder struct {
	ShopOrderView
	ShippingClaim *ShopShippingClaim `json:"shippingClaim,omitempty"`
}

type ShopShippingClaim struct {
	ClaimID     string `json:"claimId"`
	Mine        bool   `json:"mine"`
	Username    string `json:"username"`
	CanTakeOver bool   `json:"canTakeOver"`
}

type ShopTakeover struct {
	ClaimID  string `json:"claimId"`
	Verified bool   `json:"verified"`
	Reason   string `json:"reason"`
}

func (s *Service) activeShopManager(u *model.User) bool {
	return s.CanManageShop(u) && u.Status != "suspended"
}

// 请求可能已等待行锁。获取订单以后再看一次在职账号和角色，避免沿用旧会话的权限。
func (s *Service) checkShippingManager(tx *gorm.DB, actor *model.User) error {
	var current model.User
	if err := tx.Select("id", "role", "status").Where("id=?", actor.ID).Limit(1).Find(&current).Error; err != nil {
		return err
	}
	if !s.activeShopManager(&current) {
		return Forbidden("此账号已无商城管理权限")
	}
	return nil
}

// 批量读取处理人。列表只作提示，交易内重新检查权限及领取编号。
func (s *Service) ShopAdminClaims(actor *model.User, orders []ShopOrderView) ([]ShopAdminOrder, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	ids := make([]string, 0)
	for _, order := range orders {
		if order.ClaimedBy != nil {
			ids = append(ids, *order.ClaimedBy)
		}
	}
	users := make(map[string]model.User)
	if len(ids) > 0 {
		var rows []model.User
		if err := s.DB.Select("id", "username", "role", "status").Where("id IN ?", ids).Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, user := range rows {
			users[user.ID] = user
		}
	}
	out := make([]ShopAdminOrder, len(orders))
	for i, order := range orders {
		out[i].ShopOrderView = order
		if order.ClaimedBy == nil || order.ClaimID == nil {
			continue
		}
		holder := users[*order.ClaimedBy]
		mine := *order.ClaimedBy == actor.ID
		out[i].ShippingClaim = &ShopShippingClaim{
			ClaimID: *order.ClaimID, Mine: mine, Username: holder.Username,
			CanTakeOver: !mine && !s.activeShopManager(&holder),
		}
	}
	return out, nil
}

// 和发货、退款共用订单行锁。操作只涉及订单和审计，不另取商品锁。
// 只有收件信息读取使用共享锁，防止与释放、接管或完成发货交错。
func (s *Service) withShippingOrder(actor *model.User, id, lock string, fn func(*gorm.DB, *model.ShopOrder) error) error {
	if err := s.shopManager(actor); err != nil {
		return err
	}
	key, err := uuid.Parse(id)
	if err != nil {
		return NotFound("订单不存在")
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var order model.ShopOrder
		q := tx.Clauses(clause.Locking{Strength: lock}).Where("id=?", key).Limit(1).Find(&order)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return NotFound("订单不存在")
		}
		if err := s.checkShippingManager(tx, actor); err != nil {
			return err
		}
		if order.Status != model.ShopPending || order.Kind != model.ShopPhysical {
			return Conflict("仅待发货的实物单可办理发货")
		}
		if err := checkShopShipper(&order); err != nil {
			return err
		}
		return fn(tx, &order)
	})
}

// 只在明确领取或交接时生成编号。同一处理人重进页面可继续，不按时间自动释放。
func (s *Service) ClaimShopOrder(actor *model.User, id string, takeover *ShopTakeover) (string, error) {
	var claimID string
	err := s.withShippingOrder(actor, id, "UPDATE", func(tx *gorm.DB, o *model.ShopOrder) error {
		action, detail := "shipping.claim", "领取待发货订单"
		if takeover != nil {
			reason := strings.TrimSpace(takeover.Reason)
			if !takeover.Verified || !shopText(reason, 200) {
				return BadRequest("请核实寄送状态并填写接管原因，最多 200 字")
			}
			if o.ClaimedBy == nil || *o.ClaimedBy == actor.ID || o.ClaimID == nil || *o.ClaimID != takeover.ClaimID {
				return Conflict("处理人已变动，请刷新订单后重新核实")
			}
			var previous model.User
			if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Select("id", "role", "status").
				Where("id=?", *o.ClaimedBy).Limit(1).Find(&previous).Error; err != nil {
				return err
			}
			if s.activeShopManager(&previous) {
				return Conflict("原处理人仍有商城权限，请联系本人核实寄送情况并放回订单")
			}
			action, detail = "shipping.takeover", "接管原处理人 "+*o.ClaimedBy+" 的订单，原因："+reason
		} else if o.ClaimedBy != nil {
			if *o.ClaimedBy != actor.ID || o.ClaimID == nil {
				return Conflict("已有其他管理员办理发货，请勿重复寄送")
			}
			claimID = *o.ClaimID
			return nil
		}
		claimID = uuid.NewString()
		if err := tx.Model(o).Updates(map[string]any{"claimed_by": actor.ID, "claim_id": claimID}).Error; err != nil {
			return err
		}
		return shopAudit(tx, actor, action, "order", o.ID, detail)
	})
	if err != nil {
		return "", err
	}
	return claimID, nil
}

func requireShopClaim(actor *model.User, o *model.ShopOrder, id string) error {
	if o.ClaimedBy == nil || *o.ClaimedBy != actor.ID || o.ClaimID == nil || *o.ClaimID != id {
		return Conflict("请刷新订单并由当前处理人操作，切勿重复寄送")
	}
	return nil
}

func (s *Service) ReleaseShopClaim(actor *model.User, id, claimID string, unshipped bool) error {
	return s.withShippingOrder(actor, id, "UPDATE", func(tx *gorm.DB, o *model.ShopOrder) error {
		if err := requireShopClaim(actor, o, claimID); err != nil {
			return err
		}
		if !unshipped {
			return BadRequest("请先确认尚未寄出且未委托发货")
		}
		if err := tx.Model(o).Updates(map[string]any{"claimed_by": nil, "claim_id": nil}).Error; err != nil {
			return err
		}
		return shopAudit(tx, actor, "shipping.release", "order", o.ID, "已确认尚未寄出且未委托发货，放回订单")
	})
}

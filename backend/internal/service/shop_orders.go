package service

import (
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ShopOrderInput struct {
	BrandID      string `json:"brandId"`
	BrandName    string `json:"brandName"`
	Fulfillment  string `json:"fulfillment"`
	ConfirmHours int    `json:"confirmHours"`
	ProductID    string `json:"productId"`
	Action       string `json:"action"`
	Price        int64  `json:"price"`
	Key          string `json:"key"`
	model.ShopShipping
}

var shopPhone = regexp.MustCompile(`^\+?[0-9() -]+$`)

// 旧订单不能按商品当前关联的赞助方倒推买家曾同意的收件信息接收方。
func checkShopShipper(o *model.ShopOrder) error {
	if o.Kind == model.ShopPhysical && o.Fulfillment != "platform" && o.Fulfillment != "sponsor" {
		return Conflict("订单缺少原发货方式，请取消预约或联系管理员退回 EP")
	}
	if o.Fulfillment == "sponsor" && (!shopSlug.MatchString(o.BrandID) || strings.TrimSpace(o.BrandName) == "") {
		return Conflict("订单缺少原赞助商信息，请取消预约或联系管理员退回 EP")
	}
	return nil
}

func (in ShopOrderInput) checkFulfillment(o *model.ShopOrder) error {
	if in.Fulfillment == "" {
		return BadRequest("请确认发货方式")
	}
	if in.Fulfillment != o.Fulfillment {
		return Conflict("发货方式已变，请刷新后重新确认收货信息的接收方")
	}
	if err := checkShopShipper(o); err != nil {
		return err
	}
	if o.Fulfillment != "sponsor" {
		return nil
	}
	if in.BrandID == "" || in.BrandName == "" {
		return BadRequest("请确认负责发货的赞助商")
	}
	if in.BrandID != o.BrandID || in.BrandName != o.BrandName {
		return Conflict("发货赞助商与订单信息不符，请刷新后重新确认")
	}
	return nil
}

func cleanShopShipping(in *model.ShopShipping) error {
	in.Recipient = strings.TrimSpace(in.Recipient)
	in.Address = strings.TrimSpace(in.Address)
	in.Phone = strings.TrimSpace(in.Phone)
	if !shopText(in.Recipient, 64) || strings.IndexFunc(in.Recipient, unicode.IsControl) >= 0 {
		return BadRequest("请填写收件人姓名，最多 64 字")
	}
	digits := 0
	for _, ch := range in.Phone {
		if ch >= '0' && ch <= '9' {
			digits++
		}
	}
	if len(in.Phone) > 32 || !shopPhone.MatchString(in.Phone) || digits < 6 || digits > 15 {
		return BadRequest("请填写有效的联系电话")
	}
	if !shopText(in.Address, 300) || utf8.RuneCountInString(in.Address) < 3 {
		return BadRequest("请填写完整的收货地址，最多 300 字")
	}
	return nil
}

func checkShopLimit(tx *gorm.DB, p *model.ShopProduct, userID string, now time.Time) error {
	var orders []model.ShopOrder
	if err := tx.Select("status", "paid_at").Where("user_id=? AND product_id=? AND status NOT IN ?", userID, p.ID, []string{model.ShopExpired, model.ShopCancelled}).
		Order("created_at DESC").Limit(1).Find(&orders).Error; err != nil {
		return err
	}
	if len(orders) == 0 {
		return nil
	}
	prior := orders[0]
	if prior.Status == model.ShopQueued || prior.Status == model.ShopReady {
		return Conflict("你已预约此商品，请在我的预约中查看")
	}
	if p.Kind == model.ShopCosmetic {
		return Conflict("你已拥有此装扮")
	}
	if p.LimitDays > 0 && prior.PaidAt != nil {
		until := prior.PaidAt.AddDate(0, 0, p.LimitDays)
		if now.Before(until) {
			return Conflict("已达限兑次数，每 %d 天可兑换一次", p.LimitDays)
		}
	}
	return nil
}

func (s *Service) postShopEP(tx *gorm.DB, o *model.ShopOrder, kind, actorID, reason string) error {
	change := EPChange{UserID: o.UserID, Kind: "shop_" + kind, Reference: o.ID, ActorID: actorID, Key: "shop:" + kind + ":" + o.ID, Reason: reason + " · " + o.Name}
	switch kind {
	case "reserve":
		change.AvailableDelta, change.FrozenDelta = -o.Price, o.Price
	case "release":
		change.AvailableDelta, change.FrozenDelta = o.Price, -o.Price
	case "redeem":
		if o.Reservation {
			change.FrozenDelta = -o.Price
		} else {
			change.AvailableDelta = -o.Price
		}
	case "refund":
		change.AvailableDelta = o.Price
	default:
		return fmt.Errorf("unknown shop entry type %q", kind)
	}
	return s.ChangeEPTx(tx, change)
}

// 下单和预约确认共用付款、履约逻辑。兑换码分配失败时在同一事务内撤回扣款、订单与库存变更。
func (s *Service) payShopOrder(tx *gorm.DB, o *model.ShopOrder, shipping model.ShopShipping, now time.Time) error {
	o.PaidAt = &now
	o.ExpiresAt = nil
	o.Status = model.ShopCompleted
	msg := "装扮已加入你的账户"
	switch o.Kind {
	case model.ShopPhysical:
		if err := cleanShopShipping(&shipping); err != nil {
			return err
		}
		shipping.OrderID = o.ID
		if err := shopPrivate(tx).Create(&shipping).Error; err != nil {
			return err
		}
		o.Status = model.ShopPending
		msg = "已提交实物订单，等待发货"
	case model.ShopCodeItem:
		var code model.ShopCode
		q := tx.Select("id").Clauses(clause.Locking{Strength: "UPDATE"}).Where("product_id=? AND order_id IS NULL", o.ProductID).Order("id").Limit(1).Find(&code)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return Conflict("兑换码暂时缺货，未扣除 EP")
		}
		if err := tx.Model(&code).Update("order_id", o.ID).Error; err != nil {
			return err
		}
		msg = "兑换码已发放，请在我的订单中查看"
	case model.ShopCosmetic:
		// 已完成的装扮订单即为归属凭据；重复兑换由 checkShopLimit 拦截。
	default:
		return Conflict("商品类型已失效")
	}
	if err := s.postShopEP(tx, o, "redeem", o.UserID, "兑换商品"); err != nil {
		return err
	}
	if err := tx.Save(o).Error; err != nil {
		return err
	}
	return shopNotice(tx, o, "兑换成功", msg)
}

func (s *Service) CreateShopOrder(actor *model.User, in ShopOrderInput) (*ShopOrderView, error) {
	if actor == nil || actor.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	if !shopSlug.MatchString(in.ProductID) || !shopRequestKey.MatchString(in.Key) || in.Price < 1 {
		return nil, BadRequest("商品、价格或请求编号有误，请刷新后重试")
	}
	if in.Action != "redeem" && in.Action != "reserve" {
		return nil, BadRequest("请选择兑换或预约")
	}
	reserve := in.Action == "reserve"
	if in.Fulfillment == "" || reserve && in.ConfirmHours <= 0 {
		return nil, BadRequest("请确认发货方式和预约时限")
	}
	var orderID string
	replayed := false
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		p, err := lockShopProduct(tx, in.ProductID)
		if err != nil {
			return err
		}
		var prior model.ShopOrder
		q := tx.Where("user_id=? AND request_key=?", actor.ID, in.Key).Limit(1).Find(&prior)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 0 {
			if prior.ProductID != p.ID || prior.Price != in.Price || prior.Reservation != reserve || reserve && prior.ConfirmHours != in.ConfirmHours {
				return Conflict("该请求编号已用于其他订单")
			}
			if err := in.checkFulfillment(&prior); err != nil {
				return err
			}
			orderID = prior.ID
			replayed = true
			return nil
		}
		if !p.Active {
			return Conflict("该商品已下架")
		}
		var brand model.ShopBrand
		q = tx.Select("id", "name").Clauses(clause.Locking{Strength: "SHARE"}).
			Where("id=? AND active", p.BrandID).Limit(1).Find(&brand)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return Conflict("该品牌已暂停兑换")
		}
		if reserve && p.ConfirmHours != in.ConfirmHours {
			return Conflict("预约确认时限已变，请刷新后重新确认")
		}
		if p.Price != in.Price {
			return Conflict("商品价格已变，请刷新后重新确认")
		}
		now := shopNow()
		o := model.ShopOrder{
			BrandID: brand.ID, BrandName: brand.Name,
			ID: uuid.NewString(), UserID: actor.ID, RequestKey: in.Key, ProductID: p.ID, Name: p.Name, ImageURL: p.ImageURL, Kind: p.Kind,
			Fulfillment: p.Fulfillment, Price: p.Price, Reservation: reserve, ConfirmHours: p.ConfirmHours, Status: model.ShopPending, CreatedAt: now,
		}
		if err := in.checkFulfillment(&o); err != nil {
			return err
		}
		if err := checkShopLimit(tx, p, actor.ID, now); err != nil {
			return err
		}
		if reserve {
			if p.Stock > 0 {
				return Conflict("已有现货，请直接兑换")
			}
			if !p.Reservable || p.Planned < 1 || p.NextReleaseAt == nil || p.BatchSize < 1 {
				return Conflict("该商品暂无可预约的补货计划")
			}
			n, err := shopQueuedCount(tx, p.ID)
			if err != nil {
				return err
			}
			if n >= int64(p.Planned) || p.MaxQueue > 0 && n >= int64(p.MaxQueue) {
				return Conflict("本期预约已满")
			}
			o.Status = model.ShopQueued
		} else if p.Stock <= 0 {
			return Conflict("本期库存已兑完，未扣除 EP")
		}
		created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&o)
		if created.Error != nil {
			return created.Error
		}
		if created.RowsAffected != 1 {
			return Conflict("该请求编号已用于其他订单")
		}
		orderID = o.ID
		if reserve {
			return s.postShopEP(tx, &o, "reserve", actor.ID, "预约冻结")
		}
		if err := s.payShopOrder(tx, &o, in.ShopShipping, now); err != nil {
			return err
		}
		return tx.Model(p).Update("stock", p.Stock-1).Error
	})
	if err != nil {
		return nil, err
	}
	view, err := s.shopOrderView(actor.ID, orderID)
	if err == nil {
		view.Replayed = replayed
	}
	return view, err
}

func (s *Service) shopOrderView(ownerID, id string) (*ShopOrderView, error) {
	var out ShopOrderView
	q := shopOrderRows(s.DB, ownerID).Where("o.id=?", id).Scan(&out)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, NotFound("订单不存在")
	}
	return &out, nil
}

// 先验证订单归属，不向其他选手透露该单是否存在。拿到商品锁后重读订单，防止与取消、补货、超时并发。
func (s *Service) shopOrderTx(actor *model.User, id string, admin bool, fn func(*gorm.DB, *model.ShopProduct, *model.ShopOrder) error) (*ShopOrderView, error) {
	if actor == nil || actor.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	if admin {
		if err := s.shopManager(actor); err != nil {
			return nil, err
		}
	}
	key, err := uuid.Parse(id)
	if err != nil {
		return nil, NotFound("订单不存在")
	}
	id = key.String()
	var ownerID string
	q := s.DB.Model(&model.ShopOrder{}).Select("product_id").Where("id=?", id)
	if !admin {
		ownerID = actor.ID
		q = q.Where("user_id=?", ownerID)
	}
	var info model.ShopOrder
	result := q.Limit(1).Find(&info)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, NotFound("订单不存在")
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		p, err := lockShopProduct(tx, info.ProductID)
		if err != nil {
			return err
		}
		var o model.ShopOrder
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", id).Take(&o).Error; err != nil {
			return err
		}
		return fn(tx, p, &o)
	})
	if err != nil {
		return nil, err
	}
	return s.shopOrderView(ownerID, id)
}

func (s *Service) ConfirmShopOrder(actor *model.User, id string, in ShopOrderInput) (*ShopOrderView, error) {
	replayed := false
	view, err := s.shopOrderTx(actor, id, false, func(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder) error {
		if err := in.checkFulfillment(o); err != nil {
			return err
		}
		if o.Reservation && o.PaidAt != nil && o.Status != model.ShopCancelled {
			replayed = true
			return nil
		}
		if o.Status != model.ShopReady || o.ExpiresAt == nil {
			return Conflict("当前预约不可确认，请刷新订单")
		}
		now := shopNow()
		if !now.Before(*o.ExpiresAt) {
			return Conflict("预约已过期，系统将自动解冻 EP")
		}
		return s.payShopOrder(tx, o, in.ShopShipping, now)
	})
	if err == nil {
		view.Replayed = replayed
	}
	return view, err
}

func (s *Service) CancelShopOrder(actor *model.User, id string) (*ShopOrderView, error) {
	return s.shopOrderTx(actor, id, false, func(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder) error {
		if o.Status == model.ShopCancelled {
			return nil
		}
		if o.Status != model.ShopQueued && o.Status != model.ShopReady {
			return Conflict("仅排队中或待确认的预约可自行取消")
		}
		return s.releaseShopReservation(tx, p, o, shopNow(), false)
	})
}

func (s *Service) CompleteShopOrder(actor *model.User, id string) (*ShopOrderView, error) {
	return s.shopOrderTx(actor, id, false, func(tx *gorm.DB, p *model.ShopProduct, o *model.ShopOrder) error {
		if o.Status == model.ShopCompleted {
			return nil
		}
		if o.Status != model.ShopShipped {
			return Conflict("仅已发货的订单可确认收货")
		}
		return tx.Model(o).Update("status", model.ShopCompleted).Error
	})
}

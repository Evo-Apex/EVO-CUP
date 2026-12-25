package service

import (
	"database/sql"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 公开目录仅含商品汇总数。兑换码和收货信息放在单独的表里，绝不随商品或订单返回后台。
type ShopProductView struct {
	model.ShopProduct
	QueueSize int64 `json:"queueSize"`
	WishCount int64 `json:"wishCount"`
	Redeemed  int64 `json:"redeemed"`
}

type ShopCatalog struct {
	Brands    []model.ShopBrand    `json:"brands"`
	Products  []ShopProductView    `json:"products"`
	Campaigns []model.ShopCampaign `json:"campaigns"`
	// Ads 站点小广告（波 P111）：按 position 平铺，前端 AdSlot 按位置取数。
	Ads []model.ShopAd `json:"ads"`
}

type ShopOrderView struct {
	model.ShopOrder
	Position  int64  `json:"position"`
	RequestID string `gorm:"-" json:"requestId,omitempty"`
	Replayed  bool   `gorm:"-" json:"replayed,omitempty"`
}

type ShopMe struct {
	EquippedFrameID string          `json:"equippedFrameId"`
	Wishlist        []string        `json:"wishlist"`
	Orders          []ShopOrderView `json:"orders"`
	CanManage       bool            `json:"canManage"`
}

type ShopOrderList struct {
	Orders []ShopOrderView `json:"orders"`
	Total  int64           `json:"total"`
}

type ShopStats struct {
	Orders  int64 `json:"orders"`
	Spent   int64 `json:"spent"`
	Pending int64 `json:"pending"`
	Queued  int64 `json:"queued"`
}

type ShopDashboard struct {
	ShopCatalog
	Orders []ShopOrderView `json:"orders"`
	Stats  ShopStats       `json:"stats"`
}

func (s *Service) shopManager(actor *model.User) error {
	if !s.CanManageShop(actor) {
		return Forbidden("此账号没有商城管理权限")
	}
	return nil
}

func shopAudit(tx *gorm.DB, actor *model.User, action, target, id, detail string) error {
	return tx.Create(&model.AuditLog{
		ID: uuid.NewString(), ActorID: actor.ID, ActorName: clipRunes(actor.Username, auditActorNameMax),
		Action: "shop." + action, TargetType: "shop_" + target, TargetID: id, Detail: clipRunes(detail, auditDetailMax),
	}).Error
}

func shopNotice(tx *gorm.DB, order *model.ShopOrder, title, body string) error {
	return (&Service{DB: tx}).Notify(order.UserID, "shop_order", title, order.Name+" · "+body, "/store/orders")
}

// 目录的多次查询共用一个数据库快照，避免品牌刚被隐藏时出现缺少品牌的商品或宣传位。
func readShopCatalog(db *gorm.DB, includeHidden bool, out *ShopCatalog) error {
	out.Brands, out.Products = []model.ShopBrand{}, []ShopProductView{}
	brands := db.Order("sort, id")
	products := db.Table("shop_products p").
		Select(`p.*, COALESCE(q.queue_size,0) AS queue_size, COALESCE(w.wish_count,0) AS wish_count,
        COALESCE(q.redeemed,0) AS redeemed`).
		Joins(`LEFT JOIN (
            SELECT product_id, COUNT(*) FILTER (WHERE status = 'queued') AS queue_size,
            COUNT(*) FILTER (WHERE status IN ('pending','shipped','completed')) AS redeemed
            FROM shop_orders GROUP BY product_id
        ) q ON q.product_id = p.id`).
		Joins(`LEFT JOIN (SELECT product_id, COUNT(*) AS wish_count FROM shop_wishes GROUP BY product_id) w
            ON w.product_id = p.id`).Order("p.sort, p.id")
	if !includeHidden {
		// 波 P107：合约期到期自动下架——与宣传位展示期同构，admin 侧 includeHidden 全量返回。
		now := shopNow()
		brands = brands.Where("active AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?)", now, now)
		products = products.Joins("JOIN shop_brands b ON b.id=p.brand_id AND b.active AND (b.starts_at IS NULL OR b.starts_at <= ?) AND (b.ends_at IS NULL OR b.ends_at > ?)", now, now).Where("p.active")
	}
	if err := brands.Find(&out.Brands).Error; err != nil {
		return err
	}
	if err := loadShopEvents(db, out.Brands, false); err != nil {
		return err
	}
	// 波 P109：曝光统计注入（30 天窗口，公开目录与 admin 共用）。
	if err := loadShopBrandStats(db, out.Brands); err != nil {
		return err
	}
	if err := products.Scan(&out.Products).Error; err != nil {
		return err
	}
	campaigns, err := shopCampaigns(db, includeHidden, shopNow())
	out.Campaigns = campaigns
	if err != nil {
		return err
	}
	// 波 P111：小广告注入——公开侧带品牌合约期传播，admin 侧全量。
	ads, err := shopAds(db, includeHidden, shopNow(), "")
	out.Ads = ads
	return err
}

func (s *Service) ShopCatalog() (*ShopCatalog, error) {
	var out ShopCatalog
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		return readShopCatalog(tx, false, &out)
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// 先在完整队列里排名，再按当前选手筛选，避免每个人都看到自己是第一位。
// 订单列表、付款回执和后台汇总都不接触兑换码。
func shopOrderRows(db *gorm.DB, ownerID string) *gorm.DB {
	q := db.Table("shop_orders o").Joins(`LEFT JOIN (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY created_at, id) AS position
        FROM shop_orders WHERE status='queued'
    ) r ON r.id=o.id`).Order("o.created_at DESC, o.id DESC")
	fields := "o.*, COALESCE(r.position,0) AS position"
	if ownerID != "" {
		return q.Where("o.user_id = ?", ownerID).Select(fields)
	}
	return q.Select(fields)
}

// ShopOrderCode 只在本人主动查看或复制时取出这一单的码，不参与订单轮询和后台操作。
func (s *Service) ShopOrderCode(actor *model.User, id string) (string, error) {
	if actor == nil || actor.ID == "" {
		return "", Unauthorized("请先登录")
	}
	key, err := uuid.Parse(id)
	if err != nil {
		return "", NotFound("未找到可查看的兑换码")
	}
	var row struct{ Code string }
	result := shopPrivate(s.DB).Table("shop_codes AS c").Select("c.code").
		Joins("JOIN shop_orders AS o ON o.id=c.order_id AND o.product_id=c.product_id").
		Where("o.id=? AND o.user_id=? AND o.kind=? AND o.status=? AND o.paid_at IS NOT NULL",
			key, actor.ID, model.ShopCodeItem, model.ShopCompleted).
		Limit(1).Scan(&row)
	if result.Error != nil {
		return "", result.Error
	}
	if result.RowsAffected != 1 || row.Code == "" {
		return "", NotFound("未找到可查看的兑换码")
	}
	return row.Code, nil
}

func (s *Service) MyShop(actor *model.User) (*ShopMe, error) {
	if actor == nil || actor.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	out := &ShopMe{CanManage: s.CanManageShop(actor), Wishlist: []string{}, Orders: []ShopOrderView{}}
	if err := s.DB.Model(&model.ShopWish{}).Where("user_id=?", actor.ID).
		Order("created_at DESC").Pluck("product_id", &out.Wishlist).Error; err != nil {
		return nil, err
	}
	frame, err := s.ShopFrame(actor.ID)
	if err != nil {
		return nil, err
	}
	out.EquippedFrameID = frame.EquippedFrameID
	if err := shopOrderRows(s.DB, actor.ID).Scan(&out.Orders).Error; err != nil {
		return nil, err
	}
	// 仅本人能按请求编号找回丢失回执的订单。后台和其他接口不返回此编号。
	for i := range out.Orders {
		out.Orders[i].RequestID = out.Orders[i].RequestKey
	}
	return out, nil
}

func (s *Service) SetShopWish(actor *model.User, id string, wished bool) error {
	if actor == nil || actor.ID == "" {
		return Unauthorized("请先登录")
	}
	if !wished {
		return s.DB.Where("user_id=? AND product_id=?", actor.ID, id).Delete(&model.ShopWish{}).Error
	}
	var count int64
	if err := s.DB.Table("shop_products p").Joins("JOIN shop_brands b ON b.id=p.brand_id").
		Where("p.id=? AND p.active AND b.active", id).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return NotFound("商品不存在或已下架")
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var user model.User
		if err := tx.Select("id").Clauses(clause.Locking{Strength: "KEY SHARE"}).Where("id=?", actor.ID).Take(&user).Error; err != nil {
			return err
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&model.ShopWish{UserID: actor.ID, ProductID: id}).Error
	})
}

// 先锁账号，与 EP 记账和心愿单写入时的 KEY SHARE 互斥。即使余额已花完，
// 后续退款和赛事更正仍要关联原账号。只清理没有交易或权益的账号的心愿单。
func guardShopUserDeletion(tx *gorm.DB, id string) error {
	var user model.User
	if err := tx.Select("id").Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", id).Take(&user).Error; err != nil {
		return err
	}
	var holds struct{ OpenOrder, Ledger bool }
	if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM shop_orders WHERE user_id = ?
        AND status IN ('queued','ready','pending','shipped')) AS open_order,
        EXISTS(SELECT 1 FROM ep_entries WHERE user_id = ?) OR
        EXISTS(SELECT 1 FROM ep_accounts WHERE user_id = ? AND (available > 0 OR frozen > 0)) AS ledger`, id, id, id).Scan(&holds).Error; err != nil {
		return err
	}
	if holds.OpenOrder {
		return userDeleteBlocked("该账号还有未完成的预约或订单，请先处理订单。如需限制登录，请改为停用账号")
	}
	if holds.Ledger {
		return userDeleteBlocked("该账号有 EP 余额或历史流水，退款和赛果更正仍需关联原账号，请改为停用")
	}
	return tx.Where("user_id=?", id).Delete(&model.ShopWish{}).Error
}

func (s *Service) ShopAdmin(actor *model.User) (*ShopDashboard, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	out := &ShopDashboard{Orders: []ShopOrderView{}}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := readShopCatalog(tx, true, &out.ShopCatalog); err != nil {
			return err
		}
		if err := tx.Table("shop_orders").Select(`COUNT(*) AS orders,
            COALESCE(SUM(price) FILTER (WHERE status IN ('pending','shipped','completed')),0) AS spent,
            COUNT(*) FILTER (WHERE status='pending') AS pending,
            COUNT(*) FILTER (WHERE status='queued') AS queued`).Scan(&out.Stats).Error; err != nil {
			return err
		}
		return shopOrderRows(tx, "").Limit(100).Scan(&out.Orders).Error
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) ShopAdminOrders(actor *model.User, status string, limit, offset int) (*ShopOrderList, error) {
	if err := s.shopManager(actor); err != nil {
		return nil, err
	}
	out := &ShopOrderList{Orders: []ShopOrderView{}}
	count := s.DB.Model(&model.ShopOrder{})
	list := shopOrderRows(s.DB, "")
	status = strings.TrimSpace(status)
	switch status {
	case "", "all":
	case model.ShopQueued, model.ShopReady, model.ShopPending, model.ShopShipped, model.ShopCompleted, model.ShopCancelled, model.ShopExpired:
		count = count.Where("status=?", status)
		list = list.Where("o.status=?", status)
	default:
		return nil, BadRequest("订单状态无效")
	}
	if err := count.Count(&out.Total).Error; err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	if err := list.Offset(max(0, offset)).Limit(min(100, limit)).Scan(&out.Orders).Error; err != nil {
		return nil, err
	}
	return out, nil
}

// 商品行锁覆盖发放、扣库存、排队、取消与配送。凡需要再写订单和账本的地方都先锁商品。
func lockShopProduct(tx *gorm.DB, id string) (*model.ShopProduct, error) {
	var item model.ShopProduct
	result := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=?", id).Limit(1).Find(&item)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, NotFound("商品不存在")
	}
	return &item, nil
}

func shopNow() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }

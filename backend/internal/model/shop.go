package model

import "time"

// ShopEvent 只返回公开赛事的必要字段。每次请求按实际可见性读取，不复制赛事资料。
type ShopEvent struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	StartsAt time.Time `json:"startsAt"`
	Slug     string    `json:"slug"`
}

// 商品和品牌使用可分享的短名称作主键，按 sort 从小到大陈列。
// 品牌合约期（波 P107）：StartsAt/EndsAt 可选，到期自动从商城前台下架——
// 与 ShopCampaign 的展示期同构，check 约束防倒挂。
type ShopBrand struct {
	ID          string      `gorm:"size:64;primaryKey" json:"id"`
	Name        string      `gorm:"size:80;not null" json:"name"`
	LogoURL     string      `gorm:"size:512;not null" json:"logoUrl"`
	Description string      `gorm:"size:2000;not null" json:"description"`
	Website     string      `gorm:"size:512;not null" json:"website"`
	CoverURL    string      `gorm:"size:512;not null;default:''" json:"coverUrl"`
	StoreURL    string      `gorm:"size:512;not null;default:''" json:"storeUrl"`
	EventIDs    StringList  `gorm:"type:jsonb;not null;default:'[]'" json:"eventIds"`
	Events      []ShopEvent `gorm:"-" json:"events"`
	StartsAt    *time.Time  `json:"startsAt"`
	EndsAt      *time.Time  `gorm:"check:shop_brand_period,ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at" json:"endsAt"`
	// Stats 曝光统计（波 P109）：catalog 读取时按 30 天窗口注入，不落品牌表。
	Stats     *ShopBrandStats `gorm:"-" json:"stats,omitempty"`
	Active    bool            `gorm:"not null" json:"active"`
	Sort      int             `gorm:"not null" json:"sort"`
	CreatedAt time.Time       `json:"createdAt"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

// ShopBrandStats 品牌曝光 30 天窗口视图（波 P109）：views 是品牌详情页浏览，
// clicks 是轮播/商品卡品牌入口点击；Daily 给 BrandHall 的 sparkline。
type ShopBrandStats struct {
	Views  int64              `json:"views"`
	Clicks int64              `json:"clicks"`
	Daily  []ShopBrandStatDay `json:"daily"`
}

// ShopBrandStatDay 单日曝光。
type ShopBrandStatDay struct {
	Day    string `json:"day"`
	Views  int64  `json:"views"`
	Clicks int64  `json:"clicks"`
}

// ShopBrandStatDaily 品牌曝光日聚合（波 P109）：每品牌每天一行，beacon
// POST /shop/brands/:id/view upsert +1；catalog 按 30 天窗口装载。
// brand_id 与 ShopBrand.ID 同构——varchar 短名主键，不是 uuid。
type ShopBrandStatDaily struct {
	BrandID string `gorm:"primaryKey;size:64" json:"brandId"`
	Day     string `gorm:"primaryKey;type:date" json:"day"`
	Views   int64  `gorm:"not null;default:0" json:"views"`
	Clicks  int64  `gorm:"not null;default:0" json:"clicks"`
}

// ShopCampaign 的商品关联和展示时间均可选。未指定商品时使用宣传图或品牌封面。
type ShopCampaign struct {
	ID        string     `gorm:"size:64;primaryKey" json:"id"`
	BrandID   string     `gorm:"size:64;index;not null" json:"brandId"`
	ProductID string     `gorm:"size:64;index;not null" json:"productId"`
	Title     string     `gorm:"size:100;not null" json:"title"`
	Subtitle  string     `gorm:"size:180;not null" json:"subtitle"`
	ImageURL  string     `gorm:"size:512;not null" json:"imageUrl"`
	LinkURL   string     `gorm:"size:512;not null" json:"linkUrl"`
	// 波 P113：宣传位附加按钮——后台自定义名称 + 链接 + 是否显示，
	// 与「前往官网」主按钮并排（比如「专属下载」）。CtaURL 空 = 跳关联商品/品牌。
	// default 是给 AutoMigrate 存量行的：NOT NULL 列不带 default 会在
	// 非空表上加列失败（cta_url contains null values）。
	CtaText    string `gorm:"size:40" json:"ctaText"`
	CtaURL     string `gorm:"size:512;not null;default:''" json:"ctaUrl"`
	CtaEnabled bool   `gorm:"not null;default:false" json:"ctaEnabled"`
	Active     bool   `gorm:"not null" json:"active"`
	StartsAt  *time.Time `json:"startsAt"`
	EndsAt    *time.Time `gorm:"check:shop_campaign_period,ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at" json:"endsAt"`
	Sort      int        `gorm:"not null" json:"sort"`
	CreatedAt time.Time  `json:"-"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

// ShopAd 站点小广告（波 P111）：散布全站各位置的轻量品牌曝光位——与宣传位
// （商城首页 hero）不同，小广告是站点级品牌露出。关联品牌做曝光归属与
// 合约期传播（品牌到期/未开始同步从前台消失，与 ShopCampaign 同构）。
// Position 开放枚举（sidebar/footer/product_detail/store_top），后端只校验
// 非空 + 长度，前端 AdSlot 按已知位置取数渲染，新增位置不改表。
type ShopAd struct {
	ID        string     `gorm:"size:64;primaryKey" json:"id"`
	BrandID   string     `gorm:"size:64;index;not null" json:"brandId"`
	Title     string     `gorm:"size:100;not null" json:"title"`
	ImageURL  string     `gorm:"size:512;not null" json:"imageUrl"`
	LinkURL   string     `gorm:"size:512;not null" json:"linkUrl"`
	Position  string     `gorm:"size:32;not null;index" json:"position"`
	Sort      int        `gorm:"not null;default:0" json:"sort"`
	Active    bool       `gorm:"not null" json:"active"`
	StartsAt  *time.Time `json:"startsAt"`
	EndsAt    *time.Time `gorm:"check:shop_ad_period,ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at" json:"endsAt"`
	CreatedAt time.Time  `json:"-"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

const (
	ShopPhysical = "physical"
	ShopCodeItem = "code"
	ShopCosmetic = "cosmetic"

	ShopQueued    = "queued"
	ShopReady     = "ready"
	ShopPending   = "pending"
	ShopShipped   = "shipped"
	ShopCompleted = "completed"
	ShopCancelled = "cancelled"
	ShopExpired   = "expired"
)

// 已可确认的预约独占一件商品，不再计入 Stock 或 Planned。
// Planned 仅录入已落实的库存，预约人数不能超过该数量。
type ShopProduct struct {
	ID            string     `gorm:"size:64;primaryKey" json:"id"`
	BrandID       string     `gorm:"size:64;index;not null" json:"brandId"`
	Name          string     `gorm:"size:100;not null" json:"name"`
	Subtitle      string     `gorm:"size:180;not null" json:"subtitle"`
	Description   string     `gorm:"size:5000;not null" json:"description"`
	ImageURL      string     `gorm:"size:512;not null" json:"imageUrl"`
	Category      string     `gorm:"size:40;not null" json:"category"`
	Gallery       StringList `gorm:"type:jsonb;not null;default:'[]'" json:"gallery"`
	DetailURL     string     `gorm:"size:512;not null;default:''" json:"detailUrl"`
	BuyURL        string     `gorm:"size:512;not null;default:''" json:"buyUrl"`
	DeliveryNote  string     `gorm:"size:1000;not null;default:''" json:"deliveryNote"`
	DisplayTier   string     `gorm:"size:16;not null;default:standard;check:shop_display_tier,display_tier IN ('standard','premium','flagship','limited')" json:"displayTier"`
	Kind          string     `gorm:"size:16;not null;check:shop_kind,kind IN ('physical','code','cosmetic')" json:"kind"`
	Fulfillment   string     `gorm:"size:16;not null" json:"fulfillment"`
	Price         int64      `gorm:"not null;check:shop_price,price > 0" json:"price"`
	Stock         int        `gorm:"not null;check:shop_stock,stock >= 0" json:"stock"`
	Planned       int        `gorm:"not null;check:shop_planned,planned >= 0" json:"planned"`
	BatchSize     int        `gorm:"not null" json:"batchSize"`
	ReleaseDays   int        `gorm:"not null" json:"releaseDays"`
	ReleaseDay    int        `gorm:"not null;default:0" json:"-"` // 月度锚点，短月后仍回到配置日
	NextReleaseAt *time.Time `gorm:"index" json:"nextReleaseAt"`
	Reservable    bool       `gorm:"not null" json:"reservable"`
	MaxQueue      int        `gorm:"not null" json:"maxQueue"`
	ConfirmHours  int        `gorm:"not null;default:48" json:"confirmHours"`
	LimitDays     int        `gorm:"not null" json:"limitDays"`
	Featured      bool       `gorm:"not null" json:"featured"`
	Active        bool       `gorm:"not null" json:"active"`
	Sort          int        `gorm:"not null" json:"sort"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

type ShopWish struct {
	UserID    string `gorm:"type:uuid;primaryKey"`
	ProductID string `gorm:"size:64;primaryKey;index"`
	CreatedAt time.Time
}

// ShopOrder 的商品、品牌、发货方式和价格按预约或兑换时的快照保存。
// RequestKey 仅用于创建幂等，确认、取消和发货都由订单状态约束。
type ShopOrder struct {
	ID           string     `gorm:"type:uuid;primaryKey" json:"id"`
	UserID       string     `gorm:"type:uuid;not null;uniqueIndex:idx_shop_request" json:"userId"`
	RequestKey   string     `gorm:"size:96;not null;uniqueIndex:idx_shop_request" json:"-"`
	ProductID    string     `gorm:"size:64;not null;index:idx_shop_queue" json:"productId"`
	BrandID      string     `gorm:"size:64;not null;default:''" json:"brandId"`
	BrandName    string     `gorm:"size:80;not null;default:''" json:"brandName"`
	Name         string     `gorm:"size:100;not null" json:"name"`
	ImageURL     string     `gorm:"size:512;not null" json:"imageUrl"`
	Kind         string     `gorm:"size:16;not null" json:"kind"`
	Fulfillment  string     `gorm:"size:16;not null" json:"fulfillment"`
	Price        int64      `gorm:"not null;check:shop_order_price,price > 0" json:"price"`
	Reservation  bool       `gorm:"not null" json:"reservation"`
	ConfirmHours int        `gorm:"not null;default:48" json:"confirmHours"`
	Status       string     `gorm:"size:16;not null;index:idx_shop_queue;check:shop_status,status IN ('queued','ready','pending','shipped','completed','cancelled','expired')" json:"status"`
	ExpiresAt    *time.Time `gorm:"index" json:"expiresAt"`
	PaidAt       *time.Time `json:"paidAt"`
	Carrier      string     `gorm:"size:64;not null" json:"carrier"`
	Tracking     string     `gorm:"size:80;not null" json:"tracking"`
	// 仅履约后台需要。领取人不出现在用户订单中，领取代号防止旧窗口误交接。
	ClaimedBy *string   `gorm:"type:uuid" json:"-"`
	ClaimID   *string   `gorm:"type:uuid" json:"-"`
	CreatedAt time.Time `gorm:"index:idx_shop_queue" json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// 控制收货信息的生命周期。仅实物待发货单有记录，发货或取消后移除。
type ShopShipping struct {
	OrderID   string `gorm:"type:uuid;primaryKey" json:"-"`
	Recipient string `gorm:"size:64;not null" json:"recipient"`
	Phone     string `gorm:"size:32;not null" json:"phone"`
	Address   string `gorm:"size:300;not null" json:"address"`
}

// 兑换码与订单一对一，后台导入后不再返回明码，已发码不能再次使用。
type ShopCode struct {
	ID        string  `gorm:"type:uuid;primaryKey" json:"-"`
	ProductID string  `gorm:"size:64;index;not null" json:"-"`
	Code      string  `gorm:"size:256;not null;uniqueIndex" json:"-"`
	OrderID   *string `gorm:"type:uuid;uniqueIndex" json:"-"`
}

// 手动提前补货的幂等凭据。自动补货以商品的下次释放时间判定。
type ShopRelease struct {
	ActorID    string `gorm:"type:uuid;primaryKey"`
	RequestKey string `gorm:"size:96;primaryKey"`
	ProductID  string `gorm:"size:64;not null"`
	Quantity   int    `gorm:"not null"`
	CreatedAt  time.Time
}

// ShopFrame 仅关联当前穿戴的订单，持有关系以已完成的装扮订单为准。
// 下架不改变既有订单的图片，公开页面只读取穿戴中的一件。
type ShopFrame struct {
	UserID    string `gorm:"type:uuid;primaryKey"`
	OrderID   string `gorm:"type:uuid;uniqueIndex;not null"`
	UpdatedAt time.Time
}

func ShopModels() []any {
	return []any{&ShopBrand{}, &ShopProduct{}, &ShopCampaign{}, &ShopAd{}, &ShopWish{}, &ShopOrder{}, &ShopShipping{}, &ShopCode{}, &ShopRelease{}, &ShopFrame{}, &ShopBrandStatDaily{}}
}

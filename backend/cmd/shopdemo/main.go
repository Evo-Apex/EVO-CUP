// Command shopdemo 只为本机预览创建演示商品、无效测试码和模拟赛果。正式 API 启动不调用此命令。
package main

import (
	"fmt"
	"log"
	"net/url"
	"os"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const art = "/assets/shop/"

func main() {
	raw := os.Getenv("SHOP_PREVIEW_DB")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "postgres" || u.Hostname() != "127.0.0.1" ||
		(u.Path != "/shop_preview" && u.Path != "/shop_integration_test") || u.RawQuery != "sslmode=disable" {
		log.Fatal("仅允许专用的本地预览或集成测试库")
	}
	db, err := database.Open(raw)
	must(err)
	must(database.Migrate(db))
	svc := service.New(db, lobby.NewMemory(), nil, uuid.NewString())
	must(service.SeedDemo(svc))
	must(service.SeedExtraDemo(svc))
	var actor, player model.User
	must(db.First(&actor, "username=? AND role=?", "referee", model.RoleAdmin).Error)
	must(db.First(&player, "username=?", "wraith_king").Error)
	event, err := service.SeedEPDemoTournament(svc, player.ID)
	must(err)
	must(db.Transaction(func(tx *gorm.DB) error {
		brands := []model.ShopBrand{
			{ID: "vora", Name: "VORA", Description: "从摇杆到按键，一起打磨手上的细节。VORA 为本场社区训练赛带来竞技手柄和机械键盘。", Active: true, Sort: 1},
			{ID: "axis", Name: "AXIS", Description: "为高频转身和精细跟枪设计的轻量鼠标、耳机和桌面装备。", Active: true, Sort: 2},
			{ID: "biubiu", Name: "biubiu 加速器", LogoURL: art + "biubiu.svg", CoverURL: art + "biubiu-cover.svg", Description: "EvoCup 合作伙伴 · biubiu 加速器\n用参赛获得的 EP 兑换周卡或月卡，在「我的订单」查看兑换码。", Active: true, Sort: 3},
			{ID: "evo-cup", Name: "EVO CUP", Description: "从赛场带回家的纪念品。用每一次出场攒下的 EP，兑换属于你的社区赛周边。", Active: true, Sort: 4},
		}
		for i := range brands {
			if brands[i].ID == "vora" {
				brands[i].CoverURL = art + "arc-macro.webp"
				brands[i].EventIDs = model.StringList{event}
			}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&brands[i]).Error; err != nil {
				return err
			}
		}
		goods := products(time.Now().UTC())
		for _, p := range goods {
			insert := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&p)
			if insert.Error != nil {
				return insert.Error
			}
			if insert.RowsAffected == 0 || p.Kind != model.ShopCodeItem {
				continue
			}
			for j := 0; j < p.Stock; j++ {
				c := model.ShopCode{ID: uuid.NewString(), ProductID: p.ID, Code: fmt.Sprintf("DEMO-%s-%04d", p.ID, j+1)}
				if err := tx.Create(&c).Error; err != nil {
					return err
				}
			}
		}
		for i, p := range goods {
			if !p.Featured {
				continue
			}
			banner := model.ShopCampaign{ID: "spotlight-" + p.ID, BrandID: p.BrandID, ProductID: p.ID, Title: p.Name, Subtitle: p.Subtitle, Active: true, Sort: i + 1}
			if p.ID == "biubiu-month" {
				banner.Title = "加速器月卡"
				banner.Subtitle = "30 天游戏加速 · 兑换后即时发码"
				banner.ImageURL = art + "biubiu-stage.svg"
			}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&banner).Error; err != nil {
				return err
			}
		}
		for _, id := range []string{player.ID, actor.ID} {
			err := svc.ChangeEPTx(tx, service.EPChange{UserID: id, Kind: "demo", Reference: "preview", Key: "demo:" + id, Reason: "本地演示 · 体验余额", ActorID: actor.ID, AvailableDelta: 4680})
			if err != nil {
				return err
			}
		}
		return nil
	}))
	fmt.Printf("SHOP_DEMO_ADMIN=%s\nSHOP_DEMO_PLAYER=%s\nSHOP_DEMO_EVENT=%s\n", actor.ID, player.ID, event)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func products(now time.Time) []model.ShopProduct {
	next := now.AddDate(0, 0, 7).Truncate(time.Hour)
	later := next.AddDate(0, 0, 7)
	items := []model.ShopProduct{
		{ID: "arc-s1", BrandID: "vora", Name: "ARC S1", Subtitle: "无线竞技手柄", Category: "游戏外设", Price: 3600, Stock: 3, LimitDays: 180, Fulfillment: "sponsor", Featured: true, ImageURL: art + "arc.webp", Description: "烟透面板搭配雾白握把，深蓝金属环包住两侧摇杆。非对称布局为拇指留出空间，握把内侧的细纹让长时间训练时也能稳稳握住。\n\n配色　冰川白 / 钴蓝\n随附　手柄、接收器、充电线"},
		{ID: "glide-m4", BrandID: "axis", Name: "GLIDE M4", Subtitle: "轻量无线鼠标", Category: "游戏外设", Price: 2800, Stock: 0, Planned: 8, BatchSize: 2, NextReleaseAt: &next, Reservable: true, MaxQueue: 8, LimitDays: 90, Featured: true, ImageURL: art + "glide.webp", Description: "日落橙机身，内收侧裙与双侧键。适合在大幅度拉枪之间快速抬起、复位。\n\n本批按预约顺序发放，收到通知后请在时限内确认。"},
		{ID: "biubiu-month", BrandID: "biubiu", Name: "biubiu 月卡", Subtitle: "30 天游戏加速", Category: "数字权益", Price: 400, Stock: 50, Kind: model.ShopCodeItem, Featured: true, ImageURL: art + "biubiu-month.svg"},
		{ID: "echo-h7", BrandID: "axis", Name: "ECHO H7", Subtitle: "无线电竞耳机", Category: "游戏外设", Price: 5000, Stock: 2, LimitDays: 180, ImageURL: art + "echo.webp", Description: "深石墨色封闭耳罩与铝合金支架，贴合头型的记忆海绵让长局训练更舒适。\n\n配色　深空黑\n随附　耳机、无线接收器、收纳袋"},
		{ID: "evo-cap", BrandID: "evo-cup", Name: "EVO CUP", Subtitle: "刺绣棒球帽", Category: "社区周边", Price: 1200, Stock: 16, LimitDays: 30, ImageURL: art + "cap.webp", Description: "蓝白立体刺绣，帽檐配同色走线。后方可调节搭扣，均码。"},
		{ID: "pulse-75", BrandID: "vora", Name: "PULSE 75", Subtitle: "机械键盘", Category: "游戏外设", Price: 3200, Stock: 0, Planned: 4, BatchSize: 2, NextReleaseAt: &later, Featured: true, ImageURL: art + "key.webp", Description: "紧凑键位搭配独立方向键，给鼠标留出更多活动空间。钴蓝旋钮和铝制外框与 ARC 系列同色。"},
		{ID: "contour", BrandID: "axis", Name: "CONTOUR", Subtitle: "等高线鼠标垫", Category: "外设配件", Price: 800, Stock: 14, ImageURL: art + "mat.webp", Description: "等高线图案，细面织物搭配防滑背层，钴蓝包边。\n\n尺寸　900 × 400 mm"},
		{ID: "biubiu-week", BrandID: "biubiu", Name: "biubiu 周卡", Subtitle: "7 天游戏加速", Category: "数字权益", Price: 150, Stock: 32, Kind: model.ShopCodeItem, ImageURL: art + "biubiu-week.svg"},
		{ID: "frame-cobalt", BrandID: "evo-cup", Name: "COBALT", Subtitle: "钴蓝头像框", Category: "个性装扮", Price: 200, Stock: 100, Kind: model.ShopCosmetic, ImageURL: art + "cobalt.svg", Description: "EVO 蓝斜切轮廓，限每位选手拥有一件。"},
	}
	for i := range items {
		p := &items[i]
		switch p.ID {
		case "biubiu-month", "biubiu-week":
			p.DeliveryNote = "本机演示 · 价格、库存和时长为示例。测试码无法在 biubiu 使用。"
			p.Description = "兑换成功后会获得一枚独立兑换码，可在「我的订单」中随时查看和复制。数字权益不需要填写地址，发码后无法撤回。"
		case "arc-s1":
			p.DisplayTier = "flagship"
			p.Gallery = model.StringList{art + "arc-front.webp", art + "arc-macro.webp"}
			p.DeliveryNote = "演示商品，仅供体验兑换与发货流程。"
		case "glide-m4", "echo-h7", "contour":
			p.DisplayTier = "premium"
		case "pulse-75":
			p.DisplayTier = "limited"
		}
		if p.Kind == "" {
			p.Kind = model.ShopPhysical
		}
		if p.Kind != model.ShopPhysical {
			p.Fulfillment = "auto"
		} else if p.Fulfillment == "" {
			p.Fulfillment = "platform"
		}
		p.Active = p.Kind != model.ShopCosmetic
		p.Sort = i + 1
		p.ConfirmHours = 48
	}
	return items
}

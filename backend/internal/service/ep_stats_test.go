package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestEPStatsAccess(t *testing.T) {
	s := &Service{}
	// 波 P31：admin 经角色默认矩阵持有 ep.manage（短路直出，不查库）；
	// 未登录与普通玩家在闸门处 403，走不到查询。
	if !s.CanManageEP(&model.User{ID: "shop", Role: model.RoleAdmin}) {
		t.Fatal("admin 应经角色矩阵持有 EP 管理权")
	}
	for _, actor := range []*model.User{nil, {ID: "player", Role: model.RolePlayer}} {
		if stats, err := s.EPStats(actor); stats != nil || err == nil || AsAppError(err).Status != 403 {
			t.Fatal("仅持有 ep.manage 的角色能查概览")
		}
	}
}

func TestEPStatsPostgres(t *testing.T) {
	db := epTestDB(t)
	s := &Service{DB: db}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(role model.Role) *model.User {
		id := uuid.NewString()
		u := &model.User{ID: id, Username: "stats-" + id[:8], Role: role, Email: id + "@example.invalid", PasswordHash: "disabled"}
		must(db.Create(u).Error)
		return u
	}
	admin, player := user(model.RoleAdmin), user(model.RolePlayer)
	check := func(want EPStats) {
		t.Helper()
		got, err := s.EPStats(admin)
		must(err)
		want.Earned = want.Credited - want.Corrected
		if *got != want || got.Earned != got.Available+got.Frozen+got.Spent {
			t.Fatalf("EP 总量不符，预期 %+v，实际 %+v", want, *got)
		}
	}
	change := func(kind string, available, frozen int64) {
		t.Helper()
		must(db.Transaction(func(tx *gorm.DB) error {
			return s.ChangeEPTx(tx, EPChange{UserID: player.ID, Kind: kind, Key: uuid.NewString(), Reason: "核对 EP 总量",
				AvailableDelta: available, FrozenDelta: frozen})
		}))
	}
	check(EPStats{})
	change("demo", 400, 0)
	for _, amount := range []int64{40, -25} {
		_, err := s.AdjustEP(admin, EPAdjustment{UserID: player.ID, RequestID: uuid.NewString(), Delta: amount, Reason: "核对人工调整"})
		must(err)
	}
	change("shop_reserve", -100, 100)
	check(EPStats{Accounts: 1, Available: 315, Frozen: 100, Credited: 440, Corrected: 25, Entries: 4})
	change("shop_release", 100, -100)
	check(EPStats{Accounts: 1, Available: 415, Credited: 440, Corrected: 25, Entries: 5})
	change("shop_reserve", -200, 200)
	change("shop_redeem", 0, -200)
	check(EPStats{Accounts: 1, Available: 215, Spent: 200, Credited: 440, Corrected: 25, Entries: 7})
	change("shop_refund", 200, 0)
	check(EPStats{Accounts: 1, Available: 415, Credited: 440, Corrected: 25, Entries: 8})
	change("shop_redeem", -60, 0)
	check(EPStats{Accounts: 1, Available: 355, Spent: 60, Credited: 440, Corrected: 25, Entries: 9})

	// 同场赛事先发放，再扣回，再补发，各 7 笔流水。已结算赛事始终只计 1 场。
	event, err := SeedEPDemoTournament(s, player.ID)
	must(err)
	settle := func(rate float64) {
		t.Helper()
		p, err := s.PreviewEP(admin, event, &rate)
		must(err)
		_, err = s.ConfirmEP(admin, event, EPConfirmation{Token: p.Token, Multiplier: &rate, Reason: "核对赛事差额"})
		must(err)
	}
	settle(1.5)
	check(EPStats{Accounts: 7, Available: 1390, Spent: 60, Credited: 1475, Corrected: 25, Entries: 16, Settlements: 1})
	settle(1)
	check(EPStats{Accounts: 7, Available: 1045, Spent: 60, Credited: 1475, Corrected: 370, Entries: 23, Settlements: 1})
	settle(1.5)
	check(EPStats{Accounts: 7, Available: 1390, Spent: 60, Credited: 1820, Corrected: 370, Entries: 30, Settlements: 1})
}

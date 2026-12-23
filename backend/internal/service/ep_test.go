package service

import (
	"math"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

func TestEPRatesAndAwards(t *testing.T) {
	for format, want := range map[model.Format]float64{model.FormatPoints: 1, model.FormatMatchPoint: 1.5} {
		got, err := epRate(format, 0, nil)
		if err != nil || got != want {
			t.Fatalf("%s: got %g, %v", format, got, err)
		}
	}
	if got, err := epRate(model.FormatMatchPoint, 1.25, nil); err != nil || got != 1.25 {
		t.Fatalf("更正必须沿用先前的倍率：%g, %v", got, err)
	}
	for _, bad := range []float64{-1, 0, 0.125, 101, math.NaN(), math.Inf(1)} {
		if _, err := epRate(model.FormatPoints, 0, &bad); err == nil {
			t.Fatalf("接受了无效倍率 %g", bad)
		}
	}
	for i, want := range []int64{120, 110, 100, 90, 90, 80, 80, 80, 70, 70, 60, 60, 60, 60, 60, 40, 40, 40, 40, 40} {
		r := model.EPResult{Rank: i + 1, Games: 6}
		epAward(&r, 6, 1)
		if r.Points != want {
			t.Fatalf("第 %d 名应领 %d，实际 %d", r.Rank, want, r.Points)
		}
	}
	for _, tc := range []struct {
		rank, games int
		want        int64
	}{{1, 8, 180}, {1, 6, 135}, {1, 2, 45}, {2, 4, 83}, {10, 2, 26}} {
		r := model.EPResult{Rank: tc.rank, Games: tc.games}
		epAward(&r, 8, 1.5)
		if r.Points != tc.want {
			t.Fatalf("%+v 计算得 %d", tc, r.Points)
		}
	}
}

func TestEPBalanceBoundaries(t *testing.T) {
	a := model.EPAccount{Available: 20, Frozen: 5}
	for _, d := range []EPChange{{AvailableDelta: -21}, {FrozenDelta: -6}, {AvailableDelta: math.MaxInt64}, {AvailableDelta: math.MinInt64}, {FrozenDelta: maxEP - 24}} {
		if _, _, err := epBalances(a, d); err == nil {
			t.Fatalf("错误放行 %+v", d)
		}
	}
	if x, y, err := epBalances(a, EPChange{AvailableDelta: -20, FrozenDelta: 20}); err != nil || x != 0 || y != 25 {
		t.Fatalf("错误冻结 %d/%d, %v", x, y, err)
	}
}

func TestEPMissingOrAmbiguousParticipation(t *testing.T) {
	roster := []model.Registration{{TeamID: "a", Roster: []model.RosterEntry{{UserID: "u"}, {UserID: "v"}}}}
	standings := []scoring.Row{{TeamID: "a", Rank: 1, Rounds: 1}}
	player := overstat.Player{ID: "001", Team: "A", Name: "P", Games: 1}
	member := overstat.GamePlayer{ID: "001", Team: "A", Name: "P"}
	valid := epBinding{OverstatID: "001", UserID: "u", Name: "U"}
	for _, tc := range []struct {
		name    string
		players []overstat.Player
		game    []overstat.GamePlayer
		bind    []epBinding
	}{
		{"未绑定", []overstat.Player{player}, []overstat.GamePlayer{member}, nil},
		{"阵容不符", []overstat.Player{player}, []overstat.GamePlayer{member}, []epBinding{{OverstatID: "001", UserID: "w"}}},
		{"重复出场", []overstat.Player{player}, []overstat.GamePlayer{member, member}, []epBinding{valid}},
		{"局数不符", []overstat.Player{player}, nil, []epBinding{valid}},
		{"同一账号多绑", []overstat.Player{player, {ID: "002", Team: "A", Games: 1}}, []overstat.GamePlayer{member, {ID: "002", Team: "A"}}, []epBinding{valid, {OverstatID: "002", UserID: "u"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			imp := model.OverstatImport{Teams: map[string]string{"A": "a"}, Data: &overstat.Match{
				Played: 1, Players: tc.players, Games: []overstat.Game{{Number: 1, Players: tc.game}},
			}}
			p := EPPreview{EPSettlement: model.EPSettlement{Played: 1, Multiplier: 1}}
			p.fillRows(imp, roster, tc.bind, standings)
			if len(p.Issues) == 0 || p.CanConfirm {
				t.Fatalf("应阻止发放 %+v", p)
			}
		})
	}
}

func TestEPDifferencesIncludeReassignedPlayers(t *testing.T) {
	p := EPPreview{EPSettlement: model.EPSettlement{Rows: []model.EPResult{{UserID: "b", Points: 20}, {UserID: "c", Points: 40}}}}
	p.differences([]model.EPResult{{UserID: "a", Points: 40}, {UserID: "b", Points: 50}})
	if len(p.Rows) != 3 || !p.CanConfirm {
		t.Fatalf("更正不完整 %+v", p)
	}
	for i, delta := range []int64{-40, -30, 40} {
		if p.Rows[i].Delta != delta {
			t.Fatalf("第 %d 项差额应为 %d，实际 %+v", i, delta, p.Rows)
		}
	}
}

func TestEPAdminRights(t *testing.T) {
	s := &Service{}
	admin := &model.User{ID: "u", Role: model.RoleAdmin}
	player := &model.User{ID: "p", Role: model.RolePlayer}
	// 波 P31：admin 经角色矩阵默认持权、过闸进入查询（nil-DB 下是事务炸点，
	// 不再是 403 受试者）；未登录与玩家仍在闸门处 403。
	for _, u := range []*model.User{nil, player} {
		if _, err := s.AdjustEP(u, EPAdjustment{}); AsAppError(err).Status != 403 {
			t.Errorf("手动操作越权")
		}
		if _, err := s.PreviewEP(u, "", nil); AsAppError(err).Status != 403 {
			t.Errorf("结算预览越权")
		}
		if _, err := s.ConfirmEP(u, "", EPConfirmation{}); AsAppError(err).Status != 403 {
			t.Errorf("结算确认越权")
		}
	}
	if _, err := s.EPHistory(player, admin.ID, 1, 0); AsAppError(err).Status != 403 {
		t.Errorf("无 ep.manage 的用户查他人流水越权")
	}
}

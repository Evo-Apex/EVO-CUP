package service

import (
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/google/uuid"
)

func epDeletionFixture(t *testing.T) *shopFixture {
	t.Helper()
	f := shopFixtureFor(t, false)
	f.must(database.Migrate(f.DB))
	f.Alloc = lobby.NewMemory()
	f.SetStoreManagers([]string{f.admin.ID}, []string{f.admin.ID})
	return f
}

func requireEPDeletionBlocked(t *testing.T, err error) {
	t.Helper()
	if err == nil || AsAppError(err).Status != 409 || !strings.Contains(err.Error(), "EP") {
		t.Fatalf("删除 EP 赛事依赖应返回带说明的 409，实际为 %v", err)
	}
}

func TestShopEPDeletionGuard(t *testing.T) {
	f := epDeletionFixture(t)
	captain := f.user(0)
	id, err := SeedEPDemoTournament(f.Service, captain.ID)
	f.must(err)
	var team model.Team
	f.must(f.DB.Where("captain_id=?", captain.ID).First(&team).Error)
	f.must(f.DB.Create(&model.TeamMember{ID: uuid.NewString(), TeamID: team.ID, UserID: captain.ID, Role: model.MemberCaptain}).Error)
	var reg model.Registration
	f.must(f.DB.Where("team_id=? AND tournament_id=?", team.ID, id).First(&reg).Error)
	playerID := reg.Roster[1].UserID
	player := &model.User{ID: playerID}
	f.must(f.SetShopWish(player, f.product("wish", model.ShopPhysical, 1).ID, true))
	check := func() {
		t.Helper()
		requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, playerID))
		requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, captain.ID))
		requireEPDeletionBlocked(t, f.DissolveTeam(captain, team.ID, team.Name))
		requireEPDeletionBlocked(t, f.DeleteTeamByAdmin(f.admin, team.ID))
		requireEPDeletionBlocked(t, f.RemoveTeamMember(captain.ID, team.ID, captain.ID))
		me, err := f.MyShop(player)
		f.must(err)
		if len(me.Wishlist) != 1 {
			t.Fatal("拒绝删号后不应清除心愿单")
		}
	}
	check()
	p, err := f.PreviewEP(f.admin, id, nil)
	f.must(err)
	if !p.CanConfirm || len(p.Rows) != 7 {
		t.Fatalf("拒绝删除后仍应能发放 EP，%v", p.Issues)
	}
	// 删号、两种删队和确认结算同时发生，三个删除请求都必须失败，不能丢失参赛者。
	deletes := make(chan error, 3)
	go func() { deletes <- f.AdminDeleteUser(f.admin, playerID) }()
	go func() { deletes <- f.DissolveTeam(captain, team.ID, team.Name) }()
	go func() { deletes <- f.DeleteTeamByAdmin(f.admin, team.ID) }()
	_, err = f.ConfirmEP(f.admin, id, EPConfirmation{Token: p.Token})
	for range 3 {
		requireEPDeletionBlocked(t, <-deletes)
	}
	f.must(err)
	check()
	rate := 1.25
	p, err = f.PreviewEP(f.admin, id, &rate)
	f.must(err)
	if !p.CanConfirm || len(p.Rows) != 7 {
		t.Fatalf("拒绝删除后仍应能修正 EP，%v", p.Issues)
	}
	_, err = f.ConfirmEP(f.admin, id, EPConfirmation{Token: p.Token, Multiplier: &rate, Reason: "测试更正"})
	f.must(err)
}

type epDeletionCase struct {
	tournament model.Tournament
	team       model.Team
	captain    *model.User
	player     *model.User
}

func seedEPDeletionCase(f *shopFixture, status model.TournamentStatus, reward model.RewardType, registration model.RegistrationStatus) epDeletionCase {
	f.t.Helper()
	id := uuid.NewString()
	c := epDeletionCase{captain: f.user(0), player: f.user(0)}
	c.tournament = model.Tournament{ID: id, Title: "测试赛", Slug: "match-" + id, CreatedBy: f.admin.ID,
		Format: model.FormatPoints, Mode: model.ModeBattleRoyale, RewardType: reward, Status: status}
	f.must(f.DB.Create(&c.tournament).Error)
	c.team = model.Team{ID: uuid.NewString(), Name: "战队-" + id, Tag: id[:8], InviteCode: id[:8], CaptainID: c.captain.ID}
	f.must(f.DB.Create(&c.team).Error)
	f.must(f.DB.Create(&model.TeamMember{ID: uuid.NewString(), TeamID: c.team.ID, UserID: c.captain.ID, Role: model.MemberCaptain}).Error)
	if registration != "" {
		f.must(f.DB.Create(&model.Registration{ID: uuid.NewString(), TournamentID: c.tournament.ID, TeamID: c.team.ID,
			Roster: []model.RosterEntry{{UserID: c.player.ID}}, Status: registration}).Error)
	}
	return c
}

func TestShopEPDeletionRegistrationScope(t *testing.T) {
	base := epDeletionFixture(t)
	for _, tc := range []struct {
		name         string
		status       model.TournamentStatus
		reward       model.RewardType
		registration model.RegistrationStatus
		protected    bool
	}{
		{"完赛尚未导入", model.TStatusFinished, model.RewardTypeEvoPoints, model.RegConfirmed, true},
		{"进行中", model.TStatusOngoing, model.RewardTypeEvoPoints, model.RegConfirmed, true},
		{"取消", model.TStatusCancelled, model.RewardTypeEvoPoints, model.RegConfirmed, false},
		{"非 EP", model.TStatusFinished, model.RewardTypeNone, model.RegConfirmed, false},
		{"退赛", model.TStatusFinished, model.RewardTypeEvoPoints, model.RegWithdrawn, false},
		{"候补未上场", model.TStatusFinished, model.RewardTypeEvoPoints, model.RegWaitlist, false},
		{"未通过报名", model.TStatusFinished, model.RewardTypeEvoPoints, model.RegPending, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &shopFixture{Service: base.Service, t: t, admin: base.admin}
			c := seedEPDeletionCase(f, tc.status, tc.reward, tc.registration)
			if tc.protected {
				// 队长本身不在报名阵容，也没有账本。硬删唯一队长会连带删除战队及他人报名。
				requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, c.captain.ID))
				requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, c.player.ID))
				requireEPDeletionBlocked(t, f.DeleteTeamByAdmin(f.admin, c.team.ID))
				// 在现役名单中但没有参赛的选手可以照常离队、删号。
				extra := f.user(0)
				f.must(f.DB.Create(&model.TeamMember{ID: uuid.NewString(), TeamID: c.team.ID, UserID: extra.ID, Role: model.MemberMember}).Error)
				f.must(f.LeaveTeam(extra, c.team.ID))
				f.must(f.AdminDeleteUser(f.admin, extra.ID))
				return
			}
			f.must(f.AdminDeleteUser(f.admin, c.player.ID))
			if tc.status == model.TStatusCancelled {
				f.must(f.AdminDeleteUser(f.admin, c.captain.ID))
			} else if tc.registration == model.RegPending {
				f.must(f.DeleteTeamByAdmin(f.admin, c.team.ID))
			} else {
				f.must(f.DissolveTeam(c.captain, c.team.ID, c.team.Name))
			}
			var n int64
			f.must(f.DB.Model(&model.Team{}).Where("id=?", c.team.ID).Count(&n).Error)
			if n != 0 {
				t.Fatal("无 EP 参赛依赖的战队应允许删除")
			}
		})
	}
}

func TestShopEPDeletionIndependentEvidence(t *testing.T) {
	f := epDeletionFixture(t)
	seed := func() epDeletionCase {
		return seedEPDeletionCase(f, model.TStatusFinished, model.RewardTypeEvoPoints, "")
	}
	c := seed()
	match := model.Match{ID: uuid.NewString(), TournamentID: c.tournament.ID, MatchNumber: 1, Status: model.MatchCompleted}
	f.must(f.DB.Create(&match).Error)
	f.must(f.DB.Create(&model.MatchResult{ID: uuid.NewString(), MatchID: match.ID, TournamentID: c.tournament.ID, TeamID: c.team.ID, Placement: 1}).Error)
	requireEPDeletionBlocked(t, f.DeleteTeamByAdmin(f.admin, c.team.ID))
	requireEPDeletionBlocked(t, f.RemoveTeamMember(c.captain.ID, c.team.ID, c.captain.ID))

	c = seed()
	bench := f.user(0)
	for _, p := range []model.OverstatPlayer{{OverstatID: "11", UserID: c.player.ID}, {OverstatID: "22", UserID: bench.ID}} {
		f.must(f.DB.Create(&p).Error)
	}
	f.must(f.DB.Create(&model.OverstatImport{ID: uuid.NewString(), TournamentID: c.tournament.ID, Final: true,
		Data:  &overstat.Match{Played: 1, Players: []overstat.Player{{ID: "11", Games: 1}, {ID: "22", Games: 0}}},
		Teams: map[string]string{"测试队": c.team.ID}}).Error)
	requireEPDeletionBlocked(t, f.DissolveTeam(c.captain, c.team.ID, c.team.Name))
	requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, c.player.ID))
	f.must(f.AdminDeleteUser(f.admin, bench.ID))
	var bound model.OverstatPlayer
	f.must(f.DB.First(&bound, "overstat_id=?", "11").Error)
	if bound.UserID != c.player.ID {
		t.Fatal("选手原绑定丢失")
	}
	f.must(f.DB.Model(&c.tournament).Update("status", model.TStatusCancelled).Error)
	f.must(f.AdminDeleteUser(f.admin, c.player.ID))
	f.must(f.DeleteTeamByAdmin(f.admin, c.team.ID))

	c = seed()
	f.must(f.DB.Create(&model.EPSettlement{TournamentID: c.tournament.ID, Revision: 1, Played: 1, Multiplier: 1,
		Rows: []model.EPResult{{UserID: c.player.ID, TeamID: c.team.ID}}, ActorID: f.admin.ID}).Error)
	requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, c.player.ID))
	requireEPDeletionBlocked(t, f.AdminDeleteUser(f.admin, c.captain.ID))
}

package service

import (
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/google/uuid"
)

func TestCommunityGuards(t *testing.T) {
	s := &Service{}
	player := &model.User{ID: uuid.NewString(), Role: model.RolePlayer}
	admin := &model.User{ID: uuid.NewString(), Role: model.RoleAdmin}
	_, err := s.GetPostReview(player, player.ID, "")
	assertAppErrorStatus(t, err, http.StatusForbidden)
	_, err = s.SettlePostReview(player, player.ID, "", "")
	assertAppErrorStatus(t, err, http.StatusForbidden)
	assertAppErrorStatus(t, s.TagPostReview(player, player.ID, ReviewChange{}), http.StatusForbidden)
	assertAppErrorStatus(t, s.AdjustCommunityMedal(player, mvpMedal, player.ID, MetalMedalAdjustment{Action: "grant"}), http.StatusForbidden)
	assertAppErrorStatus(t, s.AdjustCommunityMedal(admin, "other", player.ID, MetalMedalAdjustment{Action: "grant"}), http.StatusBadRequest)
	_, err = s.GetPostReview(admin, "invalid", "")
	assertAppErrorStatus(t, err, http.StatusBadRequest)
	_, err = s.GetPostReview(admin, admin.ID, mvpMedal)
	assertAppErrorStatus(t, err, http.StatusBadRequest)
}

// 使用本机已迁移的 PostgreSQL，在外层事务回滚测试数据。
func TestCommunityReviewPostgres(t *testing.T) {
	url := os.Getenv("COMMUNITY_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("未设置 COMMUNITY_TEST_DATABASE_URL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := database.Open(url)
	check(err)
	pool, err := db.DB()
	check(err)
	defer pool.Close()
	tx := db.Begin()
	check(tx.Error)
	defer tx.Rollback()
	s := &Service{DB: tx}
	save := func(v any) { t.Helper(); check(tx.Create(v).Error) }
	makeUser := func(role model.Role) model.User {
		id := uuid.NewString()
		u := model.User{ID: id, Username: "review-" + id[:10], Email: id + "@example.invalid", Role: role, PasswordHash: "disabled"}
		save(&u)
		return u
	}
	admin := makeUser(model.RoleAdmin)
	star, flagged, bench, holder := makeUser(model.RolePlayer), makeUser(model.RolePlayer), makeUser(model.RolePlayer), makeUser(model.RolePlayer)
	teamID := uuid.NewString()
	save(&model.Team{ID: teamID, Name: "review-" + teamID, Tag: "TEST", CaptainID: star.ID, InviteCode: teamID[:8]})
	makeEvent := func() string {
		id := uuid.NewString()
		save(&model.Tournament{ID: id, Slug: id, Title: "EVO CUP 赛后复核", CreatedBy: admin.ID, StartsAt: time.Now().Add(-time.Hour), Brand: model.TBrandEvoCup, Kind: model.KindOfficial, Status: model.TStatusFinished})
		save(&model.Registration{ID: uuid.NewString(), TeamID: teamID, TournamentID: id, Status: model.RegConfirmed, Roster: []model.RosterEntry{{UserID: star.ID}, {UserID: flagged.ID}, {UserID: bench.ID}, {UserID: holder.ID}}})
		return id
	}
	awards := func(id string) int { t.Helper(); a, err := s.PlayerCommunityMedals(id); check(err); return len(a) }
	adjust := func(kind, id, action string) error {
		return s.AdjustCommunityMedal(&admin, kind, id, MetalMedalAdjustment{Action: action})
	}
	assertAppErrorStatus(t, adjust("green", star.ID, "grant"), http.StatusConflict)
	check(adjust("mvp", star.ID, "grant"))
	assertAppErrorStatus(t, adjust("mvp", star.ID, "grant"), http.StatusConflict)
	if awards(star.ID) != 1 {
		t.Fatal("MVP 未授予")
	}
	event := makeEvent()
	view := func(id string) *PostReviewView {
		t.Helper()
		v, e := s.GetPostReview(&admin, id, "")
		check(e)
		return v
	}
	empty := view(event)
	_, err = s.SettlePostReview(&admin, event, "", empty.Version)
	assertAppErrorStatus(t, err, http.StatusBadRequest)
	game := uuid.NewString()
	save(&model.Match{ID: game, TournamentID: event, MatchNumber: 1, Status: model.MatchCompleted})
	save(&model.MatchResult{ID: uuid.NewString(), TeamID: teamID, TournamentID: event, MatchID: game, Placement: 1, Points: 12})
	for _, u := range []model.User{star, flagged, holder} {
		save(&model.MatchLegendPick{ID: uuid.NewString(), TeamID: teamID, TournamentID: event, MatchID: game, UserID: u.ID, Legend: "wraith"})
	}
	save(&model.CommunityMedal{UserID: holder.ID, Kind: "green", Active: true, AwardedAt: time.Now(), ReviewerID: admin.ID})
	old := view(event)
	if len(old.Rows) != 4 {
		t.Fatalf("roster %+v", old)
	}
	tag := ReviewChange{Version: old.Version, UserIDs: []string{flagged.ID, admin.ID}, Action: "mark", Reason: "触发防炸鱼", Note: "本场不发放"}
	assertAppErrorStatus(t, s.TagPostReview(&admin, event, tag), http.StatusBadRequest)
	if view(event).Version != old.Version {
		t.Fatal("无效批量标记产生了部分写入")
	}
	tag.UserIDs = []string{star.ID, flagged.ID, holder.ID}
	check(s.TagPostReview(&admin, event, tag))
	_, err = s.SettlePostReview(&admin, event, "", old.Version)
	assertAppErrorStatus(t, err, http.StatusConflict)
	check(s.TagPostReview(&admin, event, ReviewChange{Version: view(event).Version, UserIDs: []string{star.ID}, Action: "clear"}))
	if awards(star.ID) != 1 || awards(flagged.ID) != 0 || awards(holder.ID) != 1 {
		t.Fatal("标记阶段不应改变持章状态")
	}
	draft := view(event)
	n, err := s.SettlePostReview(&admin, event, "", draft.Version)
	check(err)
	if n != 1 || awards(star.ID) != 2 || awards(bench.ID) != 0 || awards(flagged.ID) != 0 || awards(holder.ID) != 1 {
		t.Fatalf("发放结果错误 %d", n)
	}
	if v := view(event); v.SettledAt == nil || len(v.Rows) != 4 {
		t.Fatal("结算快照缺失")
	}
	_, err = s.SettlePostReview(&admin, event, "", draft.Version)
	assertAppErrorStatus(t, err, http.StatusConflict)
	assertAppErrorStatus(t, s.TagPostReview(&admin, event, tag), http.StatusConflict)
	check(adjust("green", star.ID, "revoke"))
	if awards(star.ID) != 1 {
		t.Fatal("撤销绿玩影响了 MVP")
	}
	// 同一场接着发金属杯：标记共用，持有状态和结算各算各的，人工撤销过的不自动恢复。
	metal := func() *PostReviewView {
		t.Helper()
		v, e := s.GetPostReview(&admin, event, metalMedal)
		check(e)
		return v
	}
	outcome := func(v *PostReviewView, id string) string {
		for _, r := range v.Rows {
			if r.UserID == id {
				return r.Outcome
			}
		}
		return ""
	}
	hasMetal := func(id string) bool { t.Helper(); a, e := s.PlayerMetalMedal(id); check(e); return a != nil }
	save(&model.MetalMedal{UserID: holder.ID, Exempt: false, AwardedAt: time.Now(), ReviewerID: admin.ID})
	m := metal()
	if m.SettledAt != nil || len(m.SettledMedals) != 1 || m.SettledMedals[0] != greenMedal {
		t.Fatalf("绿玩结算不应影响金属杯 %+v", m)
	}
	if outcome(m, star.ID) != "eligible" || outcome(m, flagged.ID) != "excluded" || outcome(m, holder.ID) != "excluded" || outcome(m, bench.ID) != "absent" {
		t.Fatalf("金属杯名单判定错误 %+v", m.Rows)
	}
	// 绿玩结算后仍可为金属杯改标记，已冻结的绿玩名单不跟着变。
	check(s.TagPostReview(&admin, event, ReviewChange{Medal: metalMedal, Version: m.Version, UserIDs: []string{holder.ID}, Action: "clear"}))
	if outcome(metal(), holder.ID) != "revoked" || outcome(view(event), holder.ID) != "excluded" {
		t.Fatal("撤销过金属杯的选手应单独标出，且不改动绿玩结果")
	}
	check(s.TagPostReview(&admin, event, ReviewChange{Medal: metalMedal, Version: metal().Version, UserIDs: []string{star.ID}, Action: "mark", Reason: "消极比赛"}))
	if outcome(metal(), star.ID) != "excluded" || outcome(view(event), star.ID) != "awarded" {
		t.Fatal("金属杯阶段的标记未生效或改动了绿玩结果")
	}
	check(s.TagPostReview(&admin, event, ReviewChange{Medal: metalMedal, Version: metal().Version, UserIDs: []string{star.ID}, Action: "clear"}))
	_, err = s.SettlePostReview(&admin, event, metalMedal, m.Version)
	assertAppErrorStatus(t, err, http.StatusConflict)
	n, err = s.SettlePostReview(&admin, event, metalMedal, metal().Version)
	check(err)
	if n != 1 || !hasMetal(star.ID) || hasMetal(flagged.ID) || hasMetal(holder.ID) || hasMetal(bench.ID) {
		t.Fatalf("金属杯发放结果错误 %d", n)
	}
	if v := metal(); v.SettledAt == nil || len(v.SettledMedals) != 2 || outcome(v, star.ID) != "awarded" {
		t.Fatalf("金属杯结算快照错误 %+v", v)
	}
	_, err = s.SettlePostReview(&admin, event, metalMedal, metal().Version)
	assertAppErrorStatus(t, err, http.StatusConflict)
	// Overstat 按最终导入与绑定账号逐局认人，不能因重赛自动恢复已撤销资格。
	other := makeEvent()
	a, b := uuid.NewString()[:16], uuid.NewString()[:16]
	save(&model.OverstatPlayer{OverstatID: a, UserID: star.ID})
	save(&model.OverstatPlayer{OverstatID: b, UserID: flagged.ID})
	imp := model.OverstatImport{ID: uuid.NewString(), TournamentID: other, Final: false, PlayedAt: time.Now(), Teams: map[string]string{"team": teamID}, Data: &overstat.Match{Played: 1, Games: []overstat.Game{{Number: 1, Players: []overstat.GamePlayer{{ID: a, Team: "team"}, {ID: b, Team: "team"}, {ID: "missing", Team: "team"}}}}}}
	save(&imp)
	_, err = s.GetPostReview(&admin, other, "")
	assertAppErrorStatus(t, err, http.StatusConflict)
	check(tx.Model(&imp).Update("final", true).Error)
	imported := view(other)
	if imported.Missing != 1 {
		t.Fatalf("未绑定提醒 %+v", imported)
	}
	n, err = s.SettlePostReview(&admin, other, "", imported.Version)
	check(err)
	if n != 1 || awards(star.ID) != 1 || awards(flagged.ID) != 1 {
		t.Fatal("绑定判定或人工撤销错误")
	}
	check(adjust("green", star.ID, "grant"))
	check(adjust("mvp", star.ID, "revoke"))
	list, err := s.AdminCommunityMedals(&admin, "green", star.Username, "active", 25, 0)
	check(err)
	if list.Total != 1 || awards(star.ID) != 1 {
		t.Fatal("绿玩恢复或 MVP 撤销错误")
	}
	list, err = s.AdminCommunityMedals(&admin, "mvp", star.Username, "revoked", 25, 0)
	check(err)
	if list.Total != 1 {
		t.Fatal("撤销列表未更新")
	}
	check(adjust("mvp", star.ID, "grant"))
	if awards(star.ID) != 2 {
		t.Fatal("MVP 重新颁发错误")
	}
	var audits int64
	check(tx.Model(&model.AuditLog{}).Where("actor_id=? AND action='post_review.settle'", admin.ID).Count(&audits).Error)
	if audits != 3 {
		t.Fatalf("结算审计次数 %d", audits)
	}
}

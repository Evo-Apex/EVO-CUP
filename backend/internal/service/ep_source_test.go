package service

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func expectEPConflict(t *testing.T, err error, message string) {
	t.Helper()
	var app *AppError
	if !errors.As(err, &app) || app.Status != 409 || !strings.Contains(app.Message, message) {
		t.Fatalf("期望 409 %s，实际 %v", message, err)
	}
}

func TestEPSettledSource(t *testing.T) {
	db := epTestDB(t)
	s := &Service{DB: db, Alloc: lobby.NewMemory()}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	temporary := func() *gorm.DB {
		tx := db.Begin()
		check(tx.Error)
		t.Cleanup(func() { _ = tx.Rollback().Error })
		return tx
	}
	admin := &model.User{ID: uuid.NewString(), Role: model.RoleAdmin, Username: "organizer", Email: "admin@example.invalid", PasswordHash: "disabled"}
	player := &model.User{ID: uuid.NewString(), Role: model.RolePlayer, Username: "player", Email: "player@example.invalid", PasswordHash: "disabled"}
	check(db.Create(admin).Error)
	check(db.Create(player).Error)
	id, err := SeedEPDemoTournament(s, player.ID)
	check(err)
	var imp model.OverstatImport
	check(db.Where("tournament_id = ?", id).First(&imp).Error)
	var match model.Match
	check(db.Where("tournament_id = ?", id).First(&match).Error)

	// 首次发放前仍可按原流程删局纠错。
	before := temporary()
	editable := *s
	editable.DB = before
	check(editable.DeleteMatch(admin.ID, match.ID))
	check(before.Rollback().Error)

	// 首次发放前，状态、总局数、赛制单独改都应放行并落库。
	open := temporary()
	editable.DB = open
	ongoing, short, format := "ongoing", 7, string(model.FormatPoints)
	for _, patch := range []TournamentPatch{{Status: &ongoing}, {TotalMatches: &short}, {Format: &format}} {
		_, err = editable.UpdateTournament(admin.ID, id, patch)
		check(err)
	}
	var saved model.Tournament
	check(open.First(&saved, "id = ?", id).Error)
	if saved.Status != model.TStatusOngoing || saved.TotalMatches != short || saved.Format != model.FormatPoints {
		t.Fatalf("未结算赛事的修改没有落库 %s/%d/%s", saved.Status, saved.TotalMatches, saved.Format)
	}
	// 取消时一并改名、改时间，收藏者只收取消通知，标题用改后的。
	check(open.Create(&model.TournamentFavorite{UserID: player.ID, TournamentID: id}).Error)
	cancelled, title, startsAt := "cancelled", "改名后取消的训练赛", time.Now().UTC().Add(48*time.Hour)
	_, err = editable.UpdateTournament(admin.ID, id, TournamentPatch{Status: &cancelled, Title: &title, StartsAt: &startsAt})
	check(err)
	var notices []model.Notification
	check(open.Where("user_id = ? AND type IN ?", player.ID, []string{NotifyFavoriteCancelled, NotifyFavoriteTimeChanged}).Find(&notices).Error)
	if len(notices) != 1 || notices[0].Type != NotifyFavoriteCancelled || !strings.Contains(notices[0].Body, title) {
		t.Fatalf("取消赛事的收藏通知有误 %+v", notices)
	}
	check(open.Rollback().Error)

	// 非 EP 赛事仍可撤销导入。用子事务回滚，后续再验证同一场已发 EP 的保护。
	tx := temporary()
	plain := *s
	plain.DB = tx
	check(tx.Model(&model.Tournament{}).Where("id = ?", id).Update("reward_type", model.RewardTypeNone).Error)
	check(plain.DeleteOverstatImport(admin, imp.ID))
	check(tx.Rollback().Error)

	// 兼容已有结算记录的旧库，重复迁移不改原凭证。
	tx = temporary()
	check(tx.Create(&model.EPSettlement{TournamentID: id, Revision: 1, ActorID: admin.ID, Rows: []model.EPResult{}}).Error)
	check(model.ProtectEPLedger(tx))
	check(model.ProtectEPLedger(tx))
	var source model.EPSource
	check(tx.First(&source, "fingerprint = ?", imp.Fingerprint).Error)
	if source.TournamentID != id {
		t.Fatal("迁移未保留原指纹归属")
	}
	check(tx.Rollback().Error)

	p, err := s.PreviewEP(admin, id, nil)
	check(err)
	_, err = s.ConfirmEP(admin, id, EPConfirmation{Token: p.Token})
	check(err)
	expectEPConflict(t, s.DeleteOverstatImport(admin, imp.ID), epSourceLocked)
	expectEPConflict(t, s.DeleteMatch(admin.ID, match.ID), epSourceLocked)
	for _, status := range []string{"registering", "checkin", "ongoing", "cancelled"} {
		_, err = s.UpdateTournament(admin.ID, id, TournamentPatch{Status: &status})
		expectEPConflict(t, err, epSourceLocked)
	}
	if err := db.Exec("DELETE FROM ep_sources WHERE fingerprint = ?", imp.Fingerprint).Error; err == nil {
		t.Fatal("已结算指纹可以被删除")
	}
	// 对旧库已被退回报名中的错误状态，硬删除也必须单独保护。
	tx = temporary()
	plain.DB = tx
	check(tx.Model(&model.Tournament{}).Where("id = ?", id).Update("status", model.TStatusRegistering).Error)
	expectEPConflict(t, plain.DeleteTournament(admin, id), epSourceLocked)
	check(tx.Rollback().Error)
	p, err = s.PreviewEP(admin, id, nil)
	check(err)
	if p.Revision != 1 || p.CanConfirm || len(p.Issues) != 0 || p.Played != 8 {
		t.Fatalf("原始结算依据受损 %+v", p)
	}
	// 赛点制不按总局数截断。切换到积分制时不能丢掉已经打过的加赛。
	total, points := 7, string(model.FormatPoints)
	_, err = s.UpdateTournament(admin.ID, id, TournamentPatch{TotalMatches: &total})
	check(err)
	_, err = s.UpdateTournament(admin.ID, id, TournamentPatch{Format: &points})
	expectEPConflict(t, err, "实际已完成 8 局")

	// 两场赛事在不同连接同时认领同一指纹，只能有一个归属。
	claim := func(event string) error {
		return db.Transaction(func(tx *gorm.DB) error { return claimEPSource(tx, "parallel", event) })
	}
	out := make(chan error, 2)
	for range 2 {
		go func() { out <- claim(uuid.NewString()) }()
	}
	first, second := <-out, <-out
	if first != nil {
		first, second = second, first
	}
	check(first)
	expectEPConflict(t, second, epSourceUsed)
}

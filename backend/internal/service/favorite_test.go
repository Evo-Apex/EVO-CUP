package service

// 波 P39 收藏测试：幂等开关 + 视图态 + 扇出名册收录收藏者。

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

func TestTournamentFavorite(t *testing.T) {
	db := openTestPG(t)
	svc := New(db, nil, events.NewHub(), "test")
	suffix := uuid.NewString()[:8]

	userID := uuid.NewString()
	tournamentID := uuid.NewString()
	if err := db.Create(&model.User{
		ID: userID, Username: "fav-" + suffix, Email: userID + "@example.invalid",
		Role: model.RolePlayer, PasswordHash: "disabled",
	}).Error; err != nil {
		t.Fatalf("seed user: %v", err)
	}
	if err := db.Create(&model.Tournament{
		ID: tournamentID, Slug: "fav-" + suffix, Title: "收藏测试",
		Status: model.TStatusRegistering, CreatedBy: userID,
	}).Error; err != nil {
		t.Fatalf("seed tournament: %v", err)
	}
	defer func() {
		db.Where("tournament_id = ?", tournamentID).Delete(&model.TournamentFavorite{})
		db.Delete(&model.Tournament{}, tournamentID)
		db.Delete(&model.User{}, userID)
	}()

	// 初始：未收藏、计数 0。
	if svc.TournamentFavorited(userID, tournamentID) {
		t.Fatal("初始就 favorited")
	}
	if n := svc.TournamentFavoriteCount(tournamentID); n != 0 {
		t.Fatalf("初始 count = %d, want 0", n)
	}

	// 收藏：幂等——连收两次只有一行。
	if err := svc.SetTournamentFavorite(userID, tournamentID, true); err != nil {
		t.Fatalf("favorite: %v", err)
	}
	if err := svc.SetTournamentFavorite(userID, tournamentID, true); err != nil {
		t.Fatalf("favorite 二次: %v", err)
	}
	if !svc.TournamentFavorited(userID, tournamentID) {
		t.Fatal("收藏后不 favorited")
	}
	if n := svc.TournamentFavoriteCount(tournamentID); n != 1 {
		t.Fatalf("count = %d, want 1（幂等失效）", n)
	}

	// 扇出名册：收藏者进 tournamentParticipantIDs。
	ids := svc.tournamentParticipantIDs(tournamentID)
	found := false
	for _, id := range ids {
		if id == userID {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("扇出名册缺收藏者: %v", ids)
	}

	// 端到端扇出：挂用户流 + publishTournamentEvent → 收 tournament 事件。
	ch, cancel := svc.Hub.Subscribe(events.UserChannelKey(userID))
	defer cancel()
	svc.publishTournamentEvent(tournamentID, "tournament", map[string]any{"tournamentId": tournamentID})
	select {
	case ev := <-ch:
		if ev.Type != "tournament" {
			t.Fatalf("频道收到 %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("收藏者 2s 没收到扇出")
	}

	// 取消收藏：计数回 0、名册清空。
	if err := svc.SetTournamentFavorite(userID, tournamentID, false); err != nil {
		t.Fatalf("unfavorite: %v", err)
	}
	if svc.TournamentFavorited(userID, tournamentID) {
		t.Fatal("取消后仍 favorited")
	}
	if n := svc.TournamentFavoriteCount(tournamentID); n != 0 {
		t.Fatalf("取消后 count = %d", n)
	}
	if ids := svc.tournamentParticipantIDs(tournamentID); len(ids) != 0 {
		t.Fatalf("取消后名册 %v", ids)
	}

	// 不存在的赛事：NotFound。
	if err := svc.SetTournamentFavorite(userID, uuid.NewString(), true); err == nil {
		t.Fatal("不存在赛事应报错")
	}
}

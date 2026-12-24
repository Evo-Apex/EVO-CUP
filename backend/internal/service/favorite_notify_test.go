package service

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

/* 收藏触达（波 P52）：赛事发布 → 收藏者收站内通知。 */

func TestNotifyFavoritePublishers(t *testing.T) {
	f := shopFixtureFor(t, false)
	if err := f.DB.AutoMigrate(&model.Tournament{}, &model.TournamentFavorite{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	// 两个普通用户：一个收藏、一个没收藏。
	fanID, otherID := uuid.NewString(), uuid.NewString()
	f.must(f.DB.Create(&model.User{ID: fanID, Username: "fan_" + fanID[:6], Email: "fan_" + fanID[:8] + "@test.local"}).Error)
	f.must(f.DB.Create(&model.User{ID: otherID, Username: "fan_" + otherID[:6], Email: "fan_" + otherID[:8] + "@test.local"}).Error)

	tournamentID := uuid.NewString()
	tournament := &model.Tournament{
		ID: tournamentID, Slug: "pub-" + tournamentID[:6], Title: "收藏触达杯",
		StartsAt: time.Now().Add(72 * time.Hour), Status: model.TStatusRegistering,
		CreatedBy: f.admin.ID,
	}
	f.must(f.DB.Create(tournament).Error)
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: fanID, TournamentID: tournamentID}).Error)

	f.Service.notifyFavoritePublishers(tournament)

	var notifs []model.Notification
	f.must(f.DB.Where("type = ?", NotifyFavoritePublished).Find(&notifs).Error)
	if len(notifs) != 1 {
		t.Fatalf("通知数 = %d, want 1", len(notifs))
	}
	if notifs[0].UserID != fanID {
		t.Errorf("收件人 = %s, want 收藏者 %s", notifs[0].UserID, fanID)
	}
	if notifs[0].Link != "/tournaments/"+tournamentID {
		t.Errorf("link = %q", notifs[0].Link)
	}

	// other 也收藏了同一场 → 再发布一次：fan + other 各一条。
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: otherID, TournamentID: tournamentID}).Error)
	f.Service.notifyFavoritePublishers(tournament)
	var total int64
	f.DB.Model(&model.Notification{}).Where("type = ?", NotifyFavoritePublished).Count(&total)
	if total != 3 {
		t.Errorf("两次扇出（1 + 2）= %d 条, want 3", total)
	}
}

package service

import (
	"strings"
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

/* 收藏触达第二档（波 P54）：已发布赛事时间变更 → 收藏者再收一档。 */

func TestNotifyFavoriteTimeChanged(t *testing.T) {
	f := shopFixtureFor(t, false)
	if err := f.DB.AutoMigrate(&model.Tournament{}, &model.TournamentFavorite{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	fanID, otherID := uuid.NewString(), uuid.NewString()
	f.must(f.DB.Create(&model.User{ID: fanID, Username: "tc_" + fanID[:6], Email: "tc_" + fanID[:8] + "@test.local"}).Error)
	f.must(f.DB.Create(&model.User{ID: otherID, Username: "tc_" + otherID[:6], Email: "tc_" + otherID[:8] + "@test.local"}).Error)

	tournamentID := uuid.NewString()
	// 固定 UTC 时刻：12:00Z → 北京 20:00，正文断言用。
	oldAt := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	newAt := time.Date(2026, 12, 30, 13, 0, 0, 0, time.UTC) // → 北京 21:00
	tournament := &model.Tournament{
		ID: tournamentID, Slug: "tc-" + tournamentID[:6], Title: "改期杯",
		StartsAt: oldAt, Status: model.TStatusRegistering,
		CreatedBy: f.admin.ID,
	}
	f.must(f.DB.Create(tournament).Error)
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: fanID, TournamentID: tournamentID}).Error)
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: otherID, TournamentID: tournamentID}).Error)

	f.Service.notifyFavoriteTimeChanged(tournament, oldAt, newAt)

	var notifs []model.Notification
	f.must(f.DB.Where("type = ?", NotifyFavoriteTimeChanged).
		Order("user_id ASC").Find(&notifs).Error)
	if len(notifs) != 2 {
		t.Fatalf("通知数 = %d, want 2（fan + other）", len(notifs))
	}
	for _, n := range notifs {
		if n.UserID != fanID && n.UserID != otherID {
			t.Errorf("收件人 = %s，不在收藏者里", n.UserID)
		}
		if n.Title != "你收藏的赛事时间变了" {
			t.Errorf("title = %q", n.Title)
		}
		if n.Link != "/tournaments/"+tournamentID {
			t.Errorf("link = %q", n.Link)
		}
	}
	// 北京时区呈现：12:00Z → 20:00，13:00Z → 21:00。
	body := notifs[0].Body
	for _, want := range []string{"2026-12-28 20:00", "2026-12-30 21:00"} {
		if !strings.Contains(body, want) {
			t.Errorf("body 缺 %q: %q", want, body)
		}
	}
}

/* 收藏触达第三档（波 P56）：赛事取消 → 收藏者最后一档触达。 */

func TestNotifyFavoriteCancelled(t *testing.T) {
	f := shopFixtureFor(t, false)
	if err := f.DB.AutoMigrate(&model.Tournament{}, &model.TournamentFavorite{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	fanID, otherID := uuid.NewString(), uuid.NewString()
	f.must(f.DB.Create(&model.User{ID: fanID, Username: "cx_" + fanID[:6], Email: "cx_" + fanID[:8] + "@test.local"}).Error)
	f.must(f.DB.Create(&model.User{ID: otherID, Username: "cx_" + otherID[:6], Email: "cx_" + otherID[:8] + "@test.local"}).Error)

	tournamentID := uuid.NewString()
	tournament := &model.Tournament{
		ID: tournamentID, Slug: "cx-" + tournamentID[:6], Title: "取消杯",
		StartsAt: time.Now().Add(72 * time.Hour), Status: model.TStatusRegistering,
		CreatedBy: f.admin.ID,
	}
	f.must(f.DB.Create(tournament).Error)
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: fanID, TournamentID: tournamentID}).Error)
	f.must(f.DB.Create(&model.TournamentFavorite{UserID: otherID, TournamentID: tournamentID}).Error)

	f.Service.notifyFavoriteCancelled(tournament)

	var notifs []model.Notification
	f.must(f.DB.Where("type = ?", NotifyFavoriteCancelled).Find(&notifs).Error)
	if len(notifs) != 2 {
		t.Fatalf("通知数 = %d, want 2（fan + other）", len(notifs))
	}
	for _, n := range notifs {
		if n.Title != "你收藏的赛事取消了" {
			t.Errorf("title = %q", n.Title)
		}
		if n.Link != "/tournaments/"+tournamentID {
			t.Errorf("link = %q", n.Link)
		}
		if !strings.Contains(n.Body, "取消杯") {
			t.Errorf("body 缺标题: %q", n.Body)
		}
	}
}

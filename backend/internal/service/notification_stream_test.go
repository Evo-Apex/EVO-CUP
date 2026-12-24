package service

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// TestNotificationSSEPush 验证波 P36 链路：Notify 落库后经 Hub 用户频道
// 推送 notification 事件（内存 Hub 不起 HTTP，直接测 service→hub 半程；
// handler 半程由 /api/me/stream 的 E2E curl 验证）。
func TestNotificationSSEPush(t *testing.T) {
	db := openTestPG(t)
	svc := New(db, nil, events.NewHub(), "test")
	userID := uuid.NewString()
	// 用户名/邮箱带随机后缀：测试库与本地栈同库，固定名会撞唯一索引。
	suffix := uuid.NewString()[:8]
	if err := db.Create(&model.User{
		ID:           userID,
		Username:     "sse-" + suffix,
		Email:        userID + "@example.invalid",
		Role:         model.RolePlayer,
		PasswordHash: "disabled",
	}).Error; err != nil {
		t.Fatalf("seed user: %v", err)
	}
	defer db.Where("id = ?", userID).Delete(&model.User{})

	ch, cancel := svc.Hub.Subscribe(events.UserChannelKey(userID))
	defer cancel()

	if err := svc.Notify(userID, "shop_restock", "SSE 推送验证", "波 P36 E2E", "/store"); err != nil {
		t.Fatalf("notify: %v", err)
	}

	select {
	case event := <-ch:
		if event.Type != "notification" {
			t.Fatalf("event type = %q, want notification", event.Type)
		}
		if len(event.Data) == 0 {
			t.Fatal("event data 为空")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("2s 内没收到推送")
	}
}

// TestTournamentEventFanout 验证波 P37 扇出：publishTournamentEvent 的
// "tournament" 类型同时推赛事频道与报名队员的用户频道。
func TestTournamentEventFanout(t *testing.T) {
	db := openTestPG(t)
	svc := New(db, nil, events.NewHub(), "test")
	suffix := uuid.NewString()[:8]

	// 用户 + 单人队（Solo 队 = 报名形态之一，TeamID 指向专属队）+ 报名。
	userID := uuid.NewString()
	teamID := uuid.NewString()
	tournamentID := uuid.NewString()
	if err := db.Create(&model.User{
		ID: userID, Username: "fanout-" + suffix, Email: userID + "@example.invalid",
		Role: model.RolePlayer, PasswordHash: "disabled",
	}).Error; err != nil {
		t.Fatalf("seed user: %v", err)
	}
	if err := db.Create(&model.Team{
		ID: teamID, Name: "fanout-" + suffix, Tag: "FN" + strings.ToUpper(suffix[:4]),
		CaptainID: userID, SoloOwnerID: userID, InviteCode: "F" + strings.ToUpper(suffix[:7]),
	}).Error; err != nil {
		t.Fatalf("seed team: %v", err)
	}
	if err := db.Create(&model.TeamMember{ID: uuid.NewString(), TeamID: teamID, UserID: userID, Role: model.MemberCaptain}).Error; err != nil {
		t.Fatalf("seed member: %v", err)
	}
	if err := db.Create(&model.Tournament{
		ID: tournamentID, Slug: "fanout-" + suffix, Title: "扇出测试", Status: model.TStatusRegistering, CreatedBy: userID,
	}).Error; err != nil {
		t.Fatalf("seed tournament: %v", err)
	}
	if err := db.Create(&model.Registration{
		ID: uuid.NewString(), TournamentID: tournamentID, TeamID: teamID, Status: model.RegPending,
	}).Error; err != nil {
		t.Fatalf("seed registration: %v", err)
	}
	defer func() {
		db.Where("tournament_id = ?", tournamentID).Delete(&model.Registration{})
		db.Delete(&model.Tournament{}, tournamentID)
		db.Where("team_id = ?", teamID).Delete(&model.TeamMember{})
		db.Delete(&model.Team{}, teamID)
		db.Delete(&model.User{}, userID)
	}()

	// 挂两个频道：赛事频道 + 用户频道。
	tCh, tCancel := svc.Hub.Subscribe(tournamentID)
	defer tCancel()
	uCh, uCancel := svc.Hub.Subscribe(events.UserChannelKey(userID))
	defer uCancel()

	svc.publishTournamentEvent(tournamentID, "tournament", map[string]any{"tournamentId": tournamentID, "status": "ongoing"})

	// 赛事频道必收。
	select {
	case ev := <-tCh:
		if ev.Type != "tournament" {
			t.Fatalf("赛事频道 type = %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("赛事频道 2s 没收到")
	}
	// 用户频道也收（扇出核心断言）。
	select {
	case ev := <-uCh:
		if ev.Type != "tournament" {
			t.Fatalf("用户频道 type = %q", ev.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("用户频道 2s 没收到扇出")
	}
}

// openTestPG 连测试库（TEST_DATABASE_URL 优先，缺省本地栈 48532）。
func openTestPG(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := "host=localhost port=48532 user=apex password=apex dbname=apexnexus sslmode=disable"
	if v := os.Getenv("TEST_DATABASE_URL"); v != "" {
		dsn = v
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Skipf("测试库不可达: %v", err)
	}
	return db
}

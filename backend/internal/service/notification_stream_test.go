package service

import (
	"os"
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

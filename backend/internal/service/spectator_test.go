package service

import (
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 观战侧只测「谁能拿到房间码」这条纯规则，不碰数据库。

func TestSpectatorRoomCodeGating(t *testing.T) {
	withCode := &model.Tournament{ID: "t1", RoomCode: " AXN-S1-8842 "}

	// 非 approved：即使赛事已解锁也不能拿到任何房间码。
	code, message := spectatorRoomCode(withCode, false, true)
	if code != "" {
		t.Fatalf("non-approved leaked room code: %q", code)
	}
	if message != "" {
		t.Fatalf("non-approved should not get room-code hint, got %q", message)
	}

	// approved 但未解锁：空码 + 开赛前 5 分钟提示。
	code, message = spectatorRoomCode(withCode, true, false)
	if code != "" {
		t.Fatalf("locked tournament leaked room code: %q", code)
	}
	if !strings.Contains(message, "开赛前 5 分钟") {
		t.Fatalf("unlock hint missing, got %q", message)
	}

	// approved + 已解锁 + 已填码：返回去掉首尾空白的房间码。
	code, message = spectatorRoomCode(withCode, true, true)
	if code != "AXN-S1-8842" {
		t.Fatalf("want trimmed room code, got %q", code)
	}
	if message != "" {
		t.Fatalf("unlocked room code should not carry hint, got %q", message)
	}

	// approved + 已解锁但房主没填码：空码 + 提示，不能返回空字符串当成功。
	code, message = spectatorRoomCode(&model.Tournament{ID: "t2"}, true, true)
	if code != "" {
		t.Fatalf("empty room code should stay empty, got %q", code)
	}
	if !strings.Contains(message, "尚未填写") {
		t.Fatalf("missing empty-code hint, got %q", message)
	}

	// 空指针保护：不允许 panic，也不给码。
	if code, message = spectatorRoomCode(nil, true, true); code != "" || message != "" {
		t.Fatalf("nil tournament should yield empty payload, got %q / %q", code, message)
	}
}

func TestSpectatorStatusValid(t *testing.T) {
	for _, status := range []model.SpectatorStatus{
		model.SpectatorApproved, model.SpectatorRejected, model.SpectatorWithdrawn,
	} {
		if !status.Valid() {
			t.Fatalf("%q should be a valid spectator status", status)
		}
	}
	if model.SpectatorStatus("pending").Valid() {
		t.Fatal("pending is not a spectator status (auto-approve only)")
	}
}

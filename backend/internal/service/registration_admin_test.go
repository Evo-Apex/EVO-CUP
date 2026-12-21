package service

import (
	"errors"
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 后台报名管理只测纯逻辑：状态迁移与动作校验都不碰数据库 / Redis，
// 这样「哪个状态能做什么」这张表可以几毫秒跑完，也不需要在 CI 里起外部服务。

// registrationStatusMatrix 是矩阵的全部列：
// model 里真实的五种报名状态，外加一个空串（历史脏数据）。
// 后台列表会把脏数据也展示出来，行为一并钉死，免得运营点到 500。
func registrationStatusMatrix() []model.RegistrationStatus {
	return []model.RegistrationStatus{
		model.RegPending,
		model.RegConfirmed,
		model.RegWaitlist,
		model.RegDisqualified,
		model.RegWithdrawn,
		model.RegistrationStatus(""),
	}
}

func TestPlanRegistrationTransitionDisqualify(t *testing.T) {
	for _, status := range registrationStatusMatrix() {
		next, slotCheck, err := planRegistrationTransition(status, ActionDisqualify, 5, 20)
		if status == model.RegDisqualified {
			if err == nil {
				t.Fatalf("disqualify on %q should fail (already disqualified)", status)
			}
			assertAppErrorStatus(t, err, http.StatusConflict)
			if next != status || slotCheck {
				t.Fatalf("failed transition should not move state: next=%q slotCheck=%v", next, slotCheck)
			}
			continue
		}
		if err != nil {
			t.Fatalf("disqualify on %q: %v", status, err)
		}
		if next != model.RegDisqualified {
			t.Fatalf("disqualify on %q: got %q", status, next)
		}
		// 取消资格不需要临时查名额：它只是释放，不会把队伍塞回名额系统。
		if slotCheck {
			t.Fatalf("disqualify on %q should not require a slot check", status)
		}
	}
}

func TestPlanRegistrationTransitionWithdraw(t *testing.T) {
	for _, status := range registrationStatusMatrix() {
		next, slotCheck, err := planRegistrationTransition(status, ActionWithdraw, 5, 20)
		if status == model.RegWithdrawn {
			if err == nil {
				t.Fatalf("withdraw on %q should fail (already withdrawn)", status)
			}
			assertAppErrorStatus(t, err, http.StatusConflict)
			if next != status || slotCheck {
				t.Fatalf("failed transition should not move state: next=%q slotCheck=%v", next, slotCheck)
			}
			continue
		}
		if err != nil {
			t.Fatalf("withdraw on %q: %v", status, err)
		}
		if next != model.RegWithdrawn {
			t.Fatalf("withdraw on %q: got %q", status, next)
		}
		if slotCheck {
			t.Fatalf("withdraw on %q should not require a slot check", status)
		}
	}
}

func TestPlanRegistrationTransitionRestore(t *testing.T) {
	// 名额充足（5/20）时，只有 withdrawn / disqualified 能恢复成正选。
	for _, status := range registrationStatusMatrix() {
		next, slotCheck, err := planRegistrationTransition(status, ActionRestore, 5, 20)
		switch status {
		case model.RegWithdrawn, model.RegDisqualified:
			if err != nil {
				t.Fatalf("restore on %q: %v", status, err)
			}
			if next != model.RegConfirmed {
				t.Fatalf("restore on %q with free slots: got %q, want confirmed", status, next)
			}
			// 恢复必须重新占位，所以调用方要去名额系统要位置。
			if !slotCheck {
				t.Fatalf("restore on %q must require a slot check", status)
			}
		default:
			if err == nil {
				t.Fatalf("restore on %q should be rejected", status)
			}
			assertAppErrorStatus(t, err, http.StatusConflict)
			if next != status || slotCheck {
				t.Fatalf("failed transition should not move state: next=%q slotCheck=%v", next, slotCheck)
			}
		}
	}
}

// TestPlanRegistrationTransitionCapacityBoundary 钉住「最后一格」的判定：
// confirmedCount < capacity 才能回正选，等于容量时必须排候补，绝不能超卖。
func TestPlanRegistrationTransitionCapacityBoundary(t *testing.T) {
	cases := []struct {
		name           string
		status         model.RegistrationStatus
		confirmedCount int
		capacity       int
		want           model.RegistrationStatus
	}{
		{"空场", model.RegWithdrawn, 0, 20, model.RegConfirmed},
		{"还剩一格", model.RegWithdrawn, 19, 20, model.RegConfirmed},
		{"刚好满员", model.RegWithdrawn, 20, 20, model.RegWaitlist},
		{"已超额", model.RegDisqualified, 25, 20, model.RegWaitlist},
		{"只剩一格但来自取消资格", model.RegDisqualified, 19, 20, model.RegConfirmed},
		{"容量为 1 且已满", model.RegWithdrawn, 1, 1, model.RegWaitlist},
		{"容量为 1 且空着", model.RegWithdrawn, 0, 1, model.RegConfirmed},
		// MaxTeams 在历史数据里可能是 0，按「不限名额」处理比把人卡进候补更合理。
		{"容量未配置视为不限", model.RegWithdrawn, 99, 0, model.RegConfirmed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			next, slotCheck, err := planRegistrationTransition(tc.status, ActionRestore, tc.confirmedCount, tc.capacity)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if next != tc.want {
				t.Fatalf("confirmed %d/%d: got %q, want %q", tc.confirmedCount, tc.capacity, next, tc.want)
			}
			if !slotCheck {
				t.Fatal("restore always needs a slot check")
			}
		})
	}
}

// TestPlanRegistrationTransitionUnknownAction 兜底：动作没经过 normalize 直接进来也不能放行。
func TestPlanRegistrationTransitionUnknownAction(t *testing.T) {
	if _, _, err := planRegistrationTransition(model.RegConfirmed, RegistrationAction("ban"), 0, 20); err == nil {
		t.Fatal("unknown action should be rejected")
	}
}

// TestPlanRegistrationTransitionSelect 钉住波 P23 的圈定动作：
// 池子里（pending）或候补里的队能入选名单，名额交给分配器实时判
// （所以 must slotCheck）；正选、已退赛、已取消资格的入选都没有语义，一律 409。
func TestPlanRegistrationTransitionSelect(t *testing.T) {
	for _, status := range registrationStatusMatrix() {
		next, slotCheck, err := planRegistrationTransition(status, ActionSelect, 5, 20)
		switch status {
		case model.RegPending, model.RegWaitlist:
			if err != nil {
				t.Fatalf("select on %q: %v", status, err)
			}
			if next != model.RegConfirmed {
				t.Fatalf("select on %q: got %q, want confirmed", status, next)
			}
			if !slotCheck {
				t.Fatalf("select on %q must require a slot check", status)
			}
		default:
			if err == nil {
				t.Fatalf("select on %q should be rejected", status)
			}
			assertAppErrorStatus(t, err, http.StatusConflict)
			if next != status || slotCheck {
				t.Fatalf("failed transition should not move state: next=%q slotCheck=%v", next, slotCheck)
			}
		}
	}
}

// TestPlanRegistrationTransitionBench 钉住波 P23 的移回池子：
// 正选 / 候补能移回池子（释放名额走 removing 分支，plan 不碰分配器）；
// 池子里的队本来就在那、已退赛 / 已取消资格的没有顶上的语义，一律 409。
func TestPlanRegistrationTransitionBench(t *testing.T) {
	for _, status := range registrationStatusMatrix() {
		next, slotCheck, err := planRegistrationTransition(status, ActionBench, 5, 20)
		switch status {
		case model.RegConfirmed, model.RegWaitlist:
			if err != nil {
				t.Fatalf("bench on %q: %v", status, err)
			}
			if next != model.RegPending {
				t.Fatalf("bench on %q: got %q, want pending", status, next)
			}
			if slotCheck {
				t.Fatalf("bench on %q should not require a slot check", status)
			}
		default:
			if err == nil {
				t.Fatalf("bench on %q should be rejected", status)
			}
			assertAppErrorStatus(t, err, http.StatusConflict)
			if next != status || slotCheck {
				t.Fatalf("failed transition should not move state: next=%q slotCheck=%v", next, slotCheck)
			}
		}
	}
}

func TestNormalizeRegistrationAction(t *testing.T) {
	valid := map[string]RegistrationAction{
		"disqualify":     ActionDisqualify,
		" DISQUALIFY ":   ActionDisqualify,
		"withdraw":       ActionWithdraw,
		"  Withdraw":     ActionWithdraw,
		"restore":        ActionRestore,
		"select":         ActionSelect,
		"  Bench":        ActionBench,
		"\tRESTORE\n":    ActionRestore,
		"Disqualify\r\n": ActionDisqualify,
	}
	for raw, want := range valid {
		got, err := normalizeRegistrationAction(raw)
		if err != nil {
			t.Fatalf("%q rejected: %v", raw, err)
		}
		if got != want {
			t.Fatalf("%q → %q, want %q", raw, got, want)
		}
	}

	for _, raw := range []string{"", "   ", "ban", "delete", "restored", "withdrawn"} {
		if _, err := normalizeRegistrationAction(raw); err == nil {
			t.Fatalf("%q should be rejected", raw)
		} else {
			// 参数错是 400 而不是 409：这是「传错了」，不是「状态冲突」。
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// assertAppErrorStatus 断言错误是带指定 HTTP 状态的业务错误。
func assertAppErrorStatus(t *testing.T, err error, want int) {
	t.Helper()
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError, got %T: %v", err, err)
	}
	if appErr.Status != want {
		t.Fatalf("expected status %d, got %d (%s)", want, appErr.Status, appErr.Message)
	}
	if appErr.Message == "" {
		t.Fatal("business error should carry a human readable message")
	}
}

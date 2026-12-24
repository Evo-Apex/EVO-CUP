package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/updateclient"
)

/* 自动更新调度器（波 P50）：到点窗口 / 当日去重 / 各 outcome 分支。
 * 用 shopTestDatabase 的 PG 隔离 schema 模式（settings kv 要真库）。 */

type stubUpdater struct {
	check        updateclient.CheckResult
	checkErr     error
	applyErr     error
	applyTarget  string
	applyConfirm bool
	checkCalls   int
	applyCalls   int
}

func (s *stubUpdater) Check(_ context.Context) (updateclient.CheckResult, error) {
	s.checkCalls++
	return s.check, s.checkErr
}

func (s *stubUpdater) Apply(_ context.Context, target string, confirm bool) (string, error) {
	s.applyCalls++
	s.applyTarget, s.applyConfirm = target, confirm
	if s.applyErr != nil {
		return "", s.applyErr
	}
	return "job-1", nil
}

func autoUpdateFixture(t *testing.T) (*Service, *stubUpdater) {
	t.Helper()
	db := shopTestDatabase(t, false)
	if err := db.AutoMigrate(&model.Setting{}); err != nil {
		t.Fatalf("migrate settings: %v", err)
	}
	return &Service{DB: db}, &stubUpdater{}
}

// cstAt 北京时间固定时刻。
func cstAt(year int, month time.Month, day, hh, mm int) time.Time {
	return time.Date(year, month, day, hh, mm, 0, 0, beijingZone)
}

func TestAutoUpdateScheduleViewDefaults(t *testing.T) {
	svc, _ := autoUpdateFixture(t)
	view := svc.AutoUpdateScheduleView()
	if view.Time != defaultAutoUpdateTime {
		t.Errorf("默认时间 = %q, want %q", view.Time, defaultAutoUpdateTime)
	}
	if view.Enabled {
		t.Error("默认应停用")
	}
	if !view.ConfirmMigration {
		t.Error("confirm_migration 默认应 true")
	}
	if view.LastResult != nil {
		t.Error("默认无最近结果")
	}
}

func TestAutoUpdateScheduleSaveRoundTrip(t *testing.T) {
	svc, _ := autoUpdateFixture(t)
	if err := svc.SaveAutoUpdateSchedule(true, "05:15", false); err != nil {
		t.Fatalf("save: %v", err)
	}
	view := svc.AutoUpdateScheduleView()
	if !view.Enabled || view.Time != "05:15" || view.ConfirmMigration {
		t.Errorf("round-trip = %+v", view)
	}
	// 非法时间拒绝
	if err := svc.SaveAutoUpdateSchedule(true, "25:99", true); err == nil {
		t.Error("25:99 应被拒")
	}
}

func TestAutoUpdateTickBranches(t *testing.T) {
	cases := []struct {
		name        string
		enabled     bool
		schedule    string
		now         time.Time
		check       updateclient.CheckResult
		checkErr    error
		applyErr    error
		wantChecks  int
		wantApplies int
		wantOutcome string
		wantTarget  string
		wantConfirm bool
	}{
		{
			name: "停用不开火", enabled: false, schedule: "04:30",
			now: cstAt(2026, 12, 25, 4, 31),
		},
		{
			name: "没到点不开火", enabled: true, schedule: "04:30",
			now: cstAt(2026, 12, 25, 4, 29),
		},
		{
			name: "到点有更新即 apply", enabled: true, schedule: "04:30",
			now: cstAt(2026, 12, 25, 4, 31),
			check: updateclient.CheckResult{
				LatestVersion: "35.12.0", HasUpdate: true, RequiresDBMigrate: true,
			},
			wantChecks: 1, wantApplies: 1, wantOutcome: "applied",
			wantTarget: "35.12.0", wantConfirm: true,
		},
		{
			name: "到点已最新", enabled: true, schedule: "04:30",
			now: cstAt(2026, 12, 25, 4, 31),
			check: updateclient.CheckResult{
				LatestVersion: "35.11.0", HasUpdate: false,
			},
			wantChecks: 1, wantOutcome: "up-to-date",
		},
		{
			name: "check 失败记结果", enabled: true, schedule: "04:30",
			now:        cstAt(2026, 12, 25, 4, 31),
			checkErr:   errors.New("socket 没挂"),
			wantChecks: 1, wantOutcome: "check-failed",
		},
		{
			name: "apply 失败记结果", enabled: true, schedule: "04:30",
			now: cstAt(2026, 12, 25, 4, 31),
			check: updateclient.CheckResult{
				LatestVersion: "35.12.0", HasUpdate: true,
			},
			applyErr:   errors.New("compose 炸了"),
			wantChecks: 1, wantApplies: 1,
			wantOutcome: "apply-failed", wantTarget: "35.12.0",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, stub := autoUpdateFixture(t)
			if err := svc.SaveAutoUpdateSchedule(tc.enabled, tc.schedule, true); err != nil {
				t.Fatalf("save: %v", err)
			}
			stub.check, stub.checkErr, stub.applyErr = tc.check, tc.checkErr, tc.applyErr
			svc.AutoUpdateTick(context.Background(), stub, tc.now)
			if stub.checkCalls != tc.wantChecks {
				t.Errorf("checkCalls = %d, want %d", stub.checkCalls, tc.wantChecks)
			}
			if stub.applyCalls != tc.wantApplies {
				t.Errorf("applyCalls = %d, want %d", stub.applyCalls, tc.wantApplies)
			}
			if tc.wantTarget != "" && stub.applyTarget != tc.wantTarget {
				t.Errorf("target = %q, want %q", stub.applyTarget, tc.wantTarget)
			}
			if tc.wantApplies > 0 && stub.applyConfirm != tc.wantConfirm {
				t.Errorf("confirmMigration = %t, want %t", stub.applyConfirm, tc.wantConfirm)
			}
			if tc.wantOutcome != "" {
				view := svc.AutoUpdateScheduleView()
				if view.LastResult == nil || view.LastResult.Outcome != tc.wantOutcome {
					t.Errorf("outcome = %+v, want %s", view.LastResult, tc.wantOutcome)
				}
			}
		})
	}
}

func TestAutoUpdateTickDedupSameDay(t *testing.T) {
	svc, stub := autoUpdateFixture(t)
	if err := svc.SaveAutoUpdateSchedule(true, "04:30", true); err != nil {
		t.Fatalf("save: %v", err)
	}
	stub.check = updateclient.CheckResult{LatestVersion: "35.12.0", HasUpdate: true}

	// 同一天两个 tick：只开一次火。
	svc.AutoUpdateTick(context.Background(), stub, cstAt(2026, 12, 25, 4, 31))
	svc.AutoUpdateTick(context.Background(), stub, cstAt(2026, 12, 25, 18, 0))
	if stub.applyCalls != 1 {
		t.Errorf("同日 applyCalls = %d, want 1", stub.applyCalls)
	}

	// 第二天到点：再开一枪。
	svc.AutoUpdateTick(context.Background(), stub, cstAt(2026, 12, 26, 4, 31))
	if stub.applyCalls != 2 {
		t.Errorf("次日 applyCalls = %d, want 2", stub.applyCalls)
	}
}

func TestAutoUpdateFailureNotifiesAdmins(t *testing.T) {
	f := shopFixtureFor(t, false)
	if err := f.DB.AutoMigrate(&model.Setting{}, &model.Notification{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	svc := f.Service
	stub := &stubUpdater{
		check:    updateclient.CheckResult{LatestVersion: "35.13.0", HasUpdate: true},
		applyErr: errors.New("compose 炸了"),
	}
	if err := svc.SaveAutoUpdateSchedule(true, "04:30", true); err != nil {
		t.Fatalf("save: %v", err)
	}
	svc.AutoUpdateTick(context.Background(), stub, cstAt(2026, 12, 25, 4, 31))

	// admin 用户应收到一条「自动更新失败」。
	var notifs []model.Notification
	if err := f.DB.Where("type = ?", "system").Find(&notifs).Error; err != nil {
		t.Fatalf("find: %v", err)
	}
	var found bool
	for _, n := range notifs {
		if n.UserID == f.admin.ID && n.Title == "自动更新失败" {
			found = true
			if n.Link != "/admin/update" {
				t.Errorf("link = %q", n.Link)
			}
		}
	}
	if !found {
		t.Errorf("admin 未收到失败通知（共 %d 条）", len(notifs))
	}

	// up-to-date 不打扰：换个 fixture 状态跑一次成功路径。
	f2 := shopFixtureFor(t, false)
	if err := f2.DB.AutoMigrate(&model.Setting{}, &model.Notification{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	stub2 := &stubUpdater{check: updateclient.CheckResult{LatestVersion: "35.12.0", HasUpdate: false}}
	if err := f2.SaveAutoUpdateSchedule(true, "04:30", true); err != nil {
		t.Fatalf("save: %v", err)
	}
	f2.Service.AutoUpdateTick(context.Background(), stub2, cstAt(2026, 12, 25, 4, 31))
	var count int64
	f2.DB.Model(&model.Notification{}).Where("type = ?", "system").Count(&count)
	if count != 0 {
		t.Errorf("up-to-date 不应发通知，实际 %d 条", count)
	}
}

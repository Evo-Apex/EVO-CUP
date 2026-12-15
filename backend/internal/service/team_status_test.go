package service

// 战队停用（active / suspended）的纯逻辑断言：
//
//   - teamStatusOf / isTeamSuspended：状态读取与归一（空串 = 迁移前老数据按 active）；
//   - buildTeamView：Status / SuspendedAt 要透出给前端，空 status 归一成 active；
//
// 与 team_apply_test.go 同一条纪律：这几条规则都压在纯函数上，不起 Postgres
// 也能把矩阵跑完 —— 漏判的表现只是「线上某个按钮 409 说错了话」，排查太贵。
// service 级的 AdminTeamSetStatus / 码入 / 邀请强制点依赖 DB，交给 go test 全量兜底。

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestTeamStatusHelpers(t *testing.T) {
	now := time.Date(2026, 12, 13, 8, 0, 0, 0, time.UTC)
	cases := []struct {
		name      string
		team      *model.Team
		suspended bool
	}{
		{"nil 战队按未停用", nil, false},
		{"空串（迁移前老数据）按 active", &model.Team{}, false},
		{"显式 active", &model.Team{Status: TeamStatusActive}, false},
		{"suspended", &model.Team{Status: TeamStatusSuspended}, true},
		{"suspended 带停用时间", &model.Team{Status: TeamStatusSuspended, SuspendedAt: &now}, true},
	}
	for _, tc := range cases {
		if got := isTeamSuspended(tc.team); got != tc.suspended {
			t.Errorf("%s: isTeamSuspended = %v, want %v", tc.name, got, tc.suspended)
		}
		want := TeamStatusActive
		if tc.suspended {
			want = TeamStatusSuspended
		}
		if got := teamStatusOf(tc.team); got != want {
			t.Errorf("%s: teamStatusOf = %q, want %q", tc.name, got, want)
		}
	}
}

func TestBuildTeamViewCarriesStatus(t *testing.T) {
	now := time.Date(2026, 12, 13, 8, 0, 0, 0, time.UTC)
	team := &model.Team{ID: "t1", Name: "Apex", Status: TeamStatusSuspended, SuspendedAt: &now}
	view := buildTeamView(team, false)
	if view.Status != TeamStatusSuspended {
		t.Errorf("Status = %q, want %q", view.Status, TeamStatusSuspended)
	}
	if view.SuspendedAt == nil || !view.SuspendedAt.Equal(now) {
		t.Errorf("SuspendedAt = %v, want %v", view.SuspendedAt, now)
	}
	// 老数据（空 status）在视图层也要归一成 active，前端才不会画出 undefined 徽章。
	legacy := buildTeamView(&model.Team{ID: "t2"}, false)
	if legacy.Status != TeamStatusActive {
		t.Errorf("legacy Status = %q, want %q", legacy.Status, TeamStatusActive)
	}
	if legacy.SuspendedAt != nil {
		t.Errorf("legacy SuspendedAt = %v, want nil", legacy.SuspendedAt)
	}
}

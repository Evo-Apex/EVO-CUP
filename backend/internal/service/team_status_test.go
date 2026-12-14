package service

// 战队停用（active / suspended）的纯逻辑断言：
//
//   - teamStatusOf / isTeamSuspended：状态读取与归一（空串 = 迁移前老数据按 active）；
//   - buildTeamView：Status / SuspendedAt 要透出给前端，空 status 归一成 active；
//   - authorizeTeamApplication：停用队挡住「申请」这一入口，且提示语压过满员提示。
//
// 与 team_apply_test.go 同一条纪律：这几条规则都压在纯函数上，不起 Postgres
// 也能把矩阵跑完 —— 漏判的表现只是「线上某个按钮 409 说错了话」，排查太贵。
// service 级的 AdminTeamSetStatus / 码入 / 邀请强制点依赖 DB，交给 go test 全量兜底。

import (
	"net/http"
	"strings"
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

// TestAuthorizeTeamApplicationSuspended 钉住申请入口的停用闸门：
// 停用队一律 409；即便同时满员，也先说「停用」—— 那是运营按下的、
// 申请人自己改不了的处置，提示语该压过他自己能解决的名额问题。
func TestAuthorizeTeamApplicationSuspended(t *testing.T) {
	applicant := approvedPlayer("u1")

	suspended := approvedTeam("t1", "Suspended", 0, 0)
	suspended.Status = TeamStatusSuspended
	err := authorizeTeamApplication(teamApplyFacts{Applicant: applicant, Target: suspended})
	if err == nil {
		t.Fatalf("停用空队应当被拦：got nil, want 409")
	}
	if st := AsAppError(err).Status; st != http.StatusConflict {
		t.Errorf("停用应回 409，got %d", st)
	}
	if got := AsAppError(err).Message; got != "战队已停用，暂不接受入队申请" {
		t.Errorf("停用提示语 = %q", got)
	}

	// 停用 + 满员：先撞停用闸门，而不是满员。
	full := approvedTeam("t2", "FullSuspended", 3, 1)
	full.Status = TeamStatusSuspended
	err = authorizeTeamApplication(teamApplyFacts{Applicant: applicant, Target: full})
	if st := AsAppError(err).Status; st != http.StatusConflict {
		t.Fatalf("停用+满员应回 409，got %d", st)
	}
	if msg := AsAppError(err).Message; !strings.Contains(msg, "已停用") {
		t.Errorf("停用+满员应优先提示停用，got %q", msg)
	}

	// 对照组：active 的队不该被这道闸门拦住（空队、无待审）。
	active := approvedTeam("t3", "Active", 0, 0)
	if err := authorizeTeamApplication(teamApplyFacts{Applicant: applicant, Target: active}); err != nil {
		t.Errorf("active 队不应被停用闸门拦下：%v", err)
	}
}

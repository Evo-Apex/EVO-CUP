package service

import (
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 组织者权限是「自助办赛」唯一的安全边界，全部用纯函数断言：
// 不依赖 Postgres，几毫秒就能跑完，改权限时不需要起整套集成环境。

func TestAuthorizeTournamentManageIdentities(t *testing.T) {
	owner := &model.User{ID: "user-organizer", Role: model.RoleOrganizer}
	tournament := &model.Tournament{ID: "t1", CreatedBy: owner.ID}

	cases := []struct {
		name  string
		actor *model.User
		t     *model.Tournament
		want  int
	}{
		{"未登录", nil, tournament, http.StatusUnauthorized},
		{"空 ID", &model.User{Role: model.RoleAdmin}, tournament, http.StatusUnauthorized},
		{"管理员（非创建人）", &model.User{ID: "admin-1", Role: model.RoleAdmin},
			&model.Tournament{ID: "t2", CreatedBy: "someone-else"}, 0},
		{"维护员", &model.User{ID: "maint-1", Role: model.RoleMaintainer}, tournament, 0},
		{"主办人本人", owner, tournament, 0},
		{"主办人非本人", &model.User{ID: "user-organizer-2", Role: model.RoleOrganizer}, tournament, http.StatusForbidden},
		{"普通玩家", &model.User{ID: "player-1", Role: model.RolePlayer}, tournament, http.StatusForbidden},
		// 创建人身份不等于权限：没有 organizer / staff 角色的人，哪怕是 CreatedBy 也要拒绝。
		{"创建人不是主办人角色", &model.User{ID: "player-owner", Role: model.RolePlayer},
			&model.Tournament{ID: "t3", CreatedBy: "player-owner"}, http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, AuthorizeTournamentManage(tc.actor, tc.t), tc.want)
		})
	}
}

// 非本人 organizer 的文案必须与「仅 staff」区分开：
// 前端会把 Message 原样展示给用户，混用会让人误以为需要去申请后台权限。
func TestAuthorizeTournamentManageOrganizerMessage(t *testing.T) {
	actor := &model.User{ID: "user-organizer-2", Role: model.RoleOrganizer}
	tournament := &model.Tournament{ID: "t1", CreatedBy: "user-organizer"}

	err := AuthorizeTournamentManage(actor, tournament)
	if err == nil {
		t.Fatal("非本人 organizer 应被拒绝")
	}
	if got := AsAppError(err).Message; got != "只能管理自己申请办赛的赛事" {
		t.Fatalf("organizer 越权文案不对：%q", got)
	}

	err = AuthorizeTournamentManage(&model.User{ID: "player-1", Role: model.RolePlayer}, tournament)
	if err == nil {
		t.Fatal("普通玩家应被拒绝")
	}
	if got := AsAppError(err).Message; got != "仅管理员、维护员或主办人可执行此操作" {
		t.Fatalf("普通玩家越权文案不对：%q", got)
	}
}

func TestStaffOnlyPatchFields(t *testing.T) {
	str := "x"
	num := 1
	cases := []struct {
		name  string
		patch TournamentPatch
		want  []string
	}{
		{"空 patch", TournamentPatch{}, nil},
		{"只改前台字段", TournamentPatch{
			Title: &str, Description: &str, CoverURL: &str,
			MaxTeams: &num, Format: &str, RoomCode: &str, TotalMatches: &num,
			LandingMode: &str, LandingOrder: &str,
		}, nil},
		{"状态", TournamentPatch{Status: &str}, []string{"status"}},
		{"参赛门槛", TournamentPatch{MinAverageElo: &num}, []string{"minAverageElo"}},
		{"赛点门槛", TournamentPatch{MatchPointThreshold: &num}, []string{"matchPointThreshold"}},
		{"击杀上限", TournamentPatch{KillsCapPerMatch: &num}, []string{"killsCapPerMatch"}},
		{"全部后台字段", TournamentPatch{
			Status: &str, MinAverageElo: &num, MatchPointThreshold: &num, KillsCapPerMatch: &num,
		}, []string{"status", "minAverageElo", "matchPointThreshold", "killsCapPerMatch"}},
		// 后台字段混在前台字段里时，只返回后台字段，且保持固定顺序，便于错误文案稳定断言。
		{"混合字段", TournamentPatch{
			Title: &str, KillsCapPerMatch: &num, Status: &str, TotalMatches: &num,
		}, []string{"status", "killsCapPerMatch"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := staffOnlyPatchFields(tc.patch)
			if len(got) != len(tc.want) {
				t.Fatalf("字段数量不对：got %v, want %v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("字段不对：got %v, want %v", got, tc.want)
				}
			}
		})
	}
}

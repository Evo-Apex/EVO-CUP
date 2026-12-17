package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// TestRankPlayers：按 ELO 排，同分并列；有数据但没有 ELO 的排最后、没有名次。
func TestRankPlayers(t *testing.T) {
	rows := []PointsPlayerRow{
		{UserID: "new", Elo: 2400, PlayerStats: PlayerStats{Events: 3}},
		{UserID: "low", Elo: 2350, EloGames: 6},
		{UserID: "a", Username: "a", Elo: 2500, EloGames: 6},
		{UserID: "b", Username: "b", Elo: 2500, EloGames: 12},
		{UserID: "even", Elo: 2400, EloGames: 6},
	}
	rankPlayers(rows)
	want := []struct {
		id   string
		rank int
	}{{"a", 1}, {"b", 1}, {"even", 3}, {"low", 4}, {"new", 0}}
	for i, w := range want {
		if rows[i].UserID != w.id || rows[i].Rank != w.rank {
			t.Errorf("第 %d 行：want %s #%d，got %s #%d", i+1, w.id, w.rank, rows[i].UserID, rows[i].Rank)
		}
	}
}

// TestRankTeams：照社区排名排，没有排名的放最后。
func TestRankTeams(t *testing.T) {
	rows := []PointsTeamRow{{TeamID: "none", Events: 9}, {TeamID: "2", Rank: 2}, {TeamID: "1", Rank: 1}}
	rankTeams(rows)
	if rows[0].TeamID != "1" || rows[1].TeamID != "2" || rows[2].TeamID != "none" {
		t.Fatalf("got %+v", rows)
	}
}

// TestPlayerLeaders：局数太少的不进局均榜，没有数据的不上榜，最多三个人。
func TestPlayerLeaders(t *testing.T) {
	up := 70.5
	rows := []PointsPlayerRow{
		{UserID: "lucky", PlayerStats: PlayerStats{Events: 1, Games: 1, Kills: 9, BestKills: 9}},
		{UserID: "a", BestDelta: &up, PlayerStats: PlayerStats{Events: 2, Games: 12, Kills: 30, Assists: 6, Damage: 12000, BestKills: 6}},
		{UserID: "b", PlayerStats: PlayerStats{Events: 1, Games: 6, Kills: 6, BestKills: 2}},
		{UserID: "c", PlayerStats: PlayerStats{Events: 1, Games: 6, Kills: 12, BestKills: 4}},
		{UserID: "idle"},
	}
	got := map[string][]PointsLeader{}
	for _, group := range playerLeaders(rows) {
		got[group.Key] = group.Items
	}
	if k := got["killsPerGame"]; len(k) != 3 || k[0].ID != "a" || k[0].Value != 2.5 || k[1].ID != "c" {
		t.Errorf("局均击杀 got %+v", k)
	}
	if k := got["bestKills"]; len(k) != 3 || k[0].ID != "lucky" {
		t.Errorf("单局最高击杀不看局数，got %+v", k)
	}
	if k := got["assistsPerGame"]; len(k) != 1 || k[0].Value != 0.5 {
		t.Errorf("没有助攻的不上榜，got %+v", k)
	}
	if k := got["bestDelta"]; len(k) != 1 || k[0].Value != up {
		t.Errorf("单场涨分 got %+v", k)
	}
}

// TestTopPlayerOf：没打过的按起始分算，同分时打过的优先；全队没打过就没有。
func TestTopPlayerOf(t *testing.T) {
	members := []model.TeamMember{
		{UserID: "new", User: &model.User{Username: "new", EloRating: 2400}},
		{UserID: "low", User: &model.User{Username: "low", EloRating: 2380, EloGames: 6}},
	}
	if top := topPlayerOf(members); top == nil || top.UserID != "new" {
		t.Fatalf("want new（2400 比 2380 高），got %+v", top)
	}
	members[1].User.EloRating = 2400
	if top := topPlayerOf(members); top == nil || top.UserID != "low" {
		t.Fatalf("同分时应取打过比赛的，got %+v", top)
	}
	if top := topPlayerOf(members[:1]); top != nil {
		t.Fatalf("全队没打过时应为空，got %+v", top)
	}
}

func TestNormalizeLimitAndClampRows(t *testing.T) {
	for in, want := range map[int]int{0: 50, -1: 50, 20: 20, 999: 200} {
		if got := normalizeLimit(in); got != want {
			t.Errorf("normalizeLimit(%d)：want %d，got %d", in, want, got)
		}
	}
	if got := clampRows([]int{1, 2, 3}, 2); len(got) != 2 {
		t.Errorf("got %v", got)
	}
}

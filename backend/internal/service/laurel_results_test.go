package service

import (
	"maps"
	"strconv"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
)

func laurelFixture() (model.Tournament, []laurelRound) {
	event := model.Tournament{ID: "cup", Title: "六局常规赛", StartsAt: time.Date(2026, 2, 10, 12, 0, 0, 0, time.UTC)}
	var rounds []laurelRound
	for n := 1; n <= 6; n++ {
		finish := event.StartsAt.Add(time.Duration(n) * time.Minute)
		match := strconv.Itoa(n)
		rounds = append(rounds,
			laurelRound{"cup", match, n, &finish, "a", "A", 1, 0},
			laurelRound{"cup", match, n, &finish, "b", "B", 2, 0})
	}
	return event, rounds
}

func TestLaurelManual(t *testing.T) {
	event, rounds := laurelFixture()
	result, ok := laurelWinner(event, rounds, nil, nil, nil)
	if !ok || len(result.Participants) != 0 {
		t.Fatalf("无出场记录时仅保留赛事给管理员核实：%+v", result)
	}
	picks := map[string][]model.MatchLegendPick{
		"2": {
			{TournamentID: "cup", TeamID: "a", UserID: "played"},
			{TournamentID: "cup", TeamID: "b", UserID: "runner-up"},
			{TournamentID: "elsewhere", TeamID: "a", UserID: "other"},
		},
		"4": {{TournamentID: "cup", TeamID: "a", UserID: "played"}},
		"7": {{TournamentID: "cup", TeamID: "a", UserID: "later"}},
	}
	result, ok = laurelWinner(event, rounds, nil, nil, picks)
	if !ok || !maps.Equal(result.Participants, map[string]bool{"played": true}) || result.TeamID != "a" || !result.AwardedAt.Equal(*rounds[10].FinishedAt) {
		t.Fatalf("只认冠军实际出场，按末局完成时间授予：%+v", result)
	}
	// 两队积分相同，B 单局最高分更高。再启用击杀封顶，A 胜。
	rounds[1].Kills = 18
	result, ok = laurelWinner(event, rounds, nil, nil, picks)
	if !ok || result.TeamID != "b" || !result.Participants["runner-up"] {
		t.Fatalf("同分顺位与积分榜不符：%+v", result)
	}
	event.KillsCapPerMatch = 5
	result, ok = laurelWinner(event, rounds, nil, nil, picks)
	if !ok || result.TeamID != "a" {
		t.Fatalf("未使用本场击杀上限：%+v", result)
	}
}

func TestLaurelIncomplete(t *testing.T) {
	event, rounds := laurelFixture()
	for name, data := range map[string][]laurelRound{
		"缺第一局": rounds[2:],
		"尚未打完": rounds[:10],
		"第七局":  append(rounds[:len(rounds):len(rounds)], laurelRound{MatchNumber: 7, MatchID: "7", TeamID: "a", Placement: 1}),
		"重复局次": append(rounds[:len(rounds):len(rounds)], laurelRound{MatchNumber: 6, MatchID: "7", TeamID: "b", Placement: 1}),
	} {
		if _, ok := laurelWinner(event, data, nil, nil, nil); ok {
			t.Errorf("%s 时误发", name)
		}
	}
	event.ChampionTeamID = "b"
	if _, ok := laurelWinner(event, rounds, nil, nil, nil); ok {
		t.Error("已记录冠军与当前积分第一不一致时误发")
	}
}

func TestLaurelImport(t *testing.T) {
	event, rounds := laurelFixture()
	data := &overstat.Match{
		Played: 6,
		Teams:  []overstat.Team{{Name: "squad"}},
		Players: []overstat.Player{
			{ID: "10", Team: "squad", Games: 1},
			{ID: "11", Team: "squad", Games: 0},
			{ID: "12", Team: "second", Games: 6},
			{ID: "13", Team: "squad", Games: 6},
		},
	}
	imp := &model.OverstatImport{TournamentID: "cup", Final: true, Teams: map[string]string{"squad": "a", "second": "b"}, Data: data}
	bound := map[string]string{"10": "mercenary", "11": "bench", "12": "runner-up"}
	picks := map[string][]model.MatchLegendPick{"1": {{TournamentID: "cup", TeamID: "a", UserID: "stale"}}}
	result, ok := laurelWinner(event, rounds, imp, bound, picks)
	if !ok || !maps.Equal(result.Participants, map[string]bool{"mercenary": true}) {
		t.Fatalf("导入总表出场、队名映射或账号绑定不正确：%+v", result)
	}
	for n := 1; n <= 6; n++ {
		data.Games = append(data.Games, overstat.Game{Number: n, Players: []overstat.GamePlayer{{ID: "13", Team: "squad"}, {ID: "12", Team: "second"}}})
	}
	bound["13"] = "subbed-in"
	result, ok = laurelWinner(event, rounds, imp, bound, picks)
	if !ok || !maps.Equal(result.Participants, map[string]bool{"subbed-in": true}) {
		t.Fatalf("有逐局数据时只认逐局出场：%+v", result)
	}
	imp.Final = false
	if _, ok := laurelWinner(event, rounds, imp, bound, picks); ok {
		t.Error("未结算即发章")
	}
	imp.Final = true
	imp.Teams["squad"] = "b"
	if _, ok := laurelWinner(event, rounds, imp, bound, picks); ok {
		t.Error("导入团队第一与站内第一不符时误发")
	}
}

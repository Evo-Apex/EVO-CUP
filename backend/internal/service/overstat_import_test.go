package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// TestGuessOverstatTeam：不分大小写和空格，括号里外都算；有两支对得上就不猜。
func TestGuessOverstatTeam(t *testing.T) {
	options := []OverstatTeamOption{
		{TeamID: "1", Name: "Paper Plane", Tag: "PPL"},
		{TeamID: "2", Name: "Nine Lives", Tag: "NL"},
		{TeamID: "3", Name: "nl 二队", Tag: "NL"},
	}
	for name, want := range map[string]string{
		"PPL(Paper Plane)": "1", "paperplane": "1", "ppl": "1", "Nine  lives": "2", "NL": "", "没报名的队": "", "": "",
	} {
		if got := guessOverstatTeam(name, options); got != want {
			t.Errorf("%q：want %q，got %q", name, want, got)
		}
	}
}

// TestGuessOverstatUser：EA ID 优先；知道在哪支队时只在队里找；同名的不猜。
func TestGuessOverstatUser(t *testing.T) {
	users := []model.User{
		{ID: "a", Username: "monday", EAID: "x"},
		{ID: "b", Username: "other", EAID: "Monday "},
		{ID: "c", Username: "c", Nickname: "重名"},
		{ID: "d", Username: "d", Nickname: "重名"},
	}
	if got := guessOverstatUser("MONDAY", users, nil); got != "b" {
		t.Errorf("EA ID 应优先，got %q", got)
	}
	if got := guessOverstatUser("monday", users, map[string]bool{"a": true}); got != "a" {
		t.Errorf("只在队里找，got %q", got)
	}
	if got := guessOverstatUser("重名", users, nil); got != "" {
		t.Errorf("同名的不该猜，got %q", got)
	}
	if got := guessOverstatUser("重名", users, map[string]bool{"d": true}); got != "d" {
		t.Errorf("队里只有一个时应认出来，got %q", got)
	}
}

// TestGuessOverstatTeamByPlayers：两个人以上对得上才算，两支队都对得上就不猜。
func TestGuessOverstatTeamByPlayers(t *testing.T) {
	accounts := map[string][]model.User{
		"1": {{ID: "a", EAID: "Monday"}, {ID: "b", Nickname: "雨伞"}, {ID: "c", Username: "x"}},
		"2": {{ID: "d", EAID: "other"}, {ID: "e", EAID: "puddle"}},
	}
	for want, players := range map[string][]string{"1": {"monday", "雨伞", "没注册"}, "": {"monday", "puddle", "没注册"}} {
		if got := guessOverstatTeamByPlayers(players, accounts); got != want {
			t.Errorf("%v：want %q，got %q", players, want, got)
		}
	}
	accounts["3"] = accounts["1"]
	if got := guessOverstatTeamByPlayers([]string{"monday", "雨伞"}, accounts); got != "" {
		t.Errorf("两支队都对得上时不该猜，got %q", got)
	}
}

// TestLedgerEventName：要和 graphics/data.py 里的「赛事名+届」写法一样。
func TestLedgerEventName(t *testing.T) {
	for in, want := range map[string]string{"训练赛 #1": "训练赛1", "训练赛1": "训练赛1", "Evo Cup ＃2": "EvoCup2"} {
		if got := ledgerEventName(in); got != want {
			t.Errorf("%q：want %q，got %q", in, want, got)
		}
	}
}

func TestLegendFromOverstat(t *testing.T) {
	for in, want := range map[string]string{"madmaggie": "mad_maggie", "Loba": "loba", "mad_maggie": "mad_maggie", "": "", "nobody": ""} {
		if got, ok := legendFromOverstat(in); got != want || ok != (want != "") {
			t.Errorf("%q：want %q，got %q", in, want, got)
		}
	}
}

func TestNormalizeEloWeight(t *testing.T) {
	for in, want := range map[float64]float64{0: 1, 0.5: 0.5, 1: 1, 1.25: 1.25, 2: 2} {
		if got, err := normalizeEloWeight(in); err != nil || got != want {
			t.Errorf("%v：want %v，got %v %v", in, want, got, err)
		}
	}
	for _, in := range []float64{0.4, 2.1, -1} {
		if _, err := normalizeEloWeight(in); err == nil {
			t.Errorf("%v 应拒绝", in)
		}
	}
}

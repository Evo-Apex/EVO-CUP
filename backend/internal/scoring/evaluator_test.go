package scoring

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// TestRateLobbyMatchesPython：和规则的 Python 参考实现逐人比对，加减分要一分不差。
// 标准答案由 testdata/make_evaluator_cases.py 生成。
func TestRateLobbyMatchesPython(t *testing.T) {
	raw, err := os.ReadFile("testdata/evaluator_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Weight  float64 `json:"weight"`
		Players []struct {
			Team       string   `json:"team"`
			Rating     float64  `json:"rating"`
			Games      int      `json:"games"`
			EverTop    bool     `json:"ever_top"`
			AvgPlace   float64  `json:"avg_place"`
			LobbyGames int      `json:"lobby_games"`
			Kills      float64  `json:"kills"`
			Damage     float64  `json:"dmg"`
			Assists    float64  `json:"assists"`
			Knocks     float64  `json:"knocks"`
			Survival   float64  `json:"survival"`
			Revives    float64  `json:"revives"`
			KP         *float64 `json:"kp"`
			DamageDiff *float64 `json:"dmg_diff"`
			DmgTaken   *float64 `json:"dmg_taken"`
		} `json:"players"`
		Delta       []float64 `json:"delta"`
		Performance []float64 `json:"performance"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 20 {
		t.Fatalf("标准答案只有 %d 场", len(cases))
	}
	for n, c := range cases {
		players := make([]LobbyPlayer, len(c.Players))
		for i, p := range c.Players {
			players[i] = LobbyPlayer{
				Team: p.Team, Rating: p.Rating, Games: p.Games, EverTop: p.EverTop, AvgPlace: p.AvgPlace, LobbyGames: p.LobbyGames,
				Kills: p.Kills, Damage: p.Damage, Assists: p.Assists, Knocks: p.Knocks, Survival: p.Survival, Revives: p.Revives,
				Participation: p.KP, DamageDiff: p.DamageDiff, DmgTaken: p.DmgTaken,
			}
		}
		got, err := RateLobby(players, EloFullLobby, c.Weight)
		if err != nil {
			t.Fatalf("第 %d 场：%v", n, err)
		}
		for i := range got {
			if got[i].Delta != c.Delta[i] {
				t.Errorf("第 %d 场第 %d 人：ΔR = %v，Python 是 %v", n, i, got[i].Delta, c.Delta[i])
			}
			if math.Abs(got[i].Performance-c.Performance[i]) > 1e-12 {
				t.Errorf("第 %d 场第 %d 人：P = %v，Python 是 %v", n, i, got[i].Performance, c.Performance[i])
			}
		}
	}
}

func TestRateLobbyNeedsTwoTeams(t *testing.T) {
	if _, err := RateLobby([]LobbyPlayer{{Team: "A"}, {Team: "A"}}, EloFullLobby, 1); err == nil {
		t.Fatal("只有一支队时应报错")
	}
}

// TestRoundElo：和 Python 的 round(x, 2) 一致：看二进制真值，不是见 5 就进。
func TestRoundElo(t *testing.T) {
	for in, want := range map[float64]float64{2.675: 2.67, 0.125: 0.12, 0.375: 0.38, -1.005: -1, -0.001: 0, 2400.456: 2400.46} {
		if got := RoundElo(in); got != want || math.Signbit(got) != math.Signbit(want) {
			t.Errorf("RoundElo(%v) = %v，want %v", in, got, want)
		}
	}
}

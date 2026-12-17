package service

import (
	"math"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

func TestPlayerEloSnapshot(t *testing.T) {
	// 选手卡片与积分中心共用这一份读数：0 分回落到起评分，展示保留两位。
	rating, games := playerEloSnapshot(nil)
	if rating != scoring.EloInitRating || games != 0 {
		t.Fatalf("nil 用户应回起评分与 0 局，got %v / %v", rating, games)
	}
	rating, games = playerEloSnapshot(&model.User{EloRating: 0, EloGames: 0})
	if rating != scoring.EloInitRating || games != 0 {
		t.Fatalf("0 分应回落到起评分，got %v / %v", rating, games)
	}
	rating, games = playerEloSnapshot(&model.User{EloRating: 2431.2399999998, EloGames: 12})
	if rating != 2431.24 || games != 12 {
		t.Fatalf("评分应保留两位、局数原样，got %v / %v", rating, games)
	}
	rating, _ = playerEloSnapshot(&model.User{EloRating: 2387.6549, EloGames: 3})
	if rating != 2387.65 {
		t.Fatalf("评分应四舍五入到两位，got %v", rating)
	}
}

func TestRoundEloKeepsTwoDecimals(t *testing.T) {
	cases := []struct {
		in   float64
		want float64
	}{
		{2400, 2400},
		{2431.2399999998, 2431.24},
		{2387.655, 2387.66},
		{2387.6549, 2387.65},
	}
	for _, c := range cases {
		if got := roundElo(c.in); got != c.want {
			t.Fatalf("roundElo(%v)=%v want %v", c.in, got, c.want)
		}
	}
}

// eloNearFloat 是服务层测试的浮点比较容差。
func eloNearFloat(a, b float64) bool { return math.Abs(a-b) <= 1e-9 }

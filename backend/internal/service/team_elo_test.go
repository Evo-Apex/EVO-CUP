package service

import "testing"

// TestTeamEloRanks：同分并列；人不够、没人打过比赛的队不参加排名。
func TestTeamEloRanks(t *testing.T) {
	rows := []teamEloRow{
		{TeamID: "solo", Average: 3000, Members: 1, Rated: 1},
		{TeamID: "new", Average: 2400, Members: 4},
		{TeamID: "a", Average: 2500, Members: 3, Rated: 3},
		{TeamID: "b", Average: 2450.001, Members: 4, Rated: 1},
		{TeamID: "c", Average: 2450.002, Members: 3, Rated: 2},
		{TeamID: "d", Average: 2390, Members: 3, Rated: 3},
	}
	ranks := teamEloRanks(rows)
	if len(ranks) != 4 {
		t.Fatalf("want 4 支有排名，got %d", len(ranks))
	}
	for id, want := range map[string]int{"a": 1, "b": 2, "c": 2, "d": 4, "solo": 0, "new": 0, "gone": 0} {
		if ranks[id] != want {
			t.Errorf("%s：want 第 %d，got 第 %d", id, want, ranks[id])
		}
	}
}

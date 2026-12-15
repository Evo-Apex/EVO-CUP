package service

import (
	"net/http"
	"strings"
	"testing"
)

// TestBuildLegendPicks 录分时带的传奇：留空跳过、只认名单里的传奇、人要是这支队的、
// 一局一人一个、一队最多 3 人。
func TestBuildLegendPicks(t *testing.T) {
	roster := map[string]map[string]bool{
		"team-a": {"u1": true, "u2": true, "u3": true, "u4": true},
		"team-b": {"u5": true},
	}
	ok := []ResultInput{
		{TeamID: "team-a", Placement: 1, Legends: []LegendPickInput{
			{UserID: "u1", Legend: "wraith"},
			{UserID: "u2", Legend: ""}, // 没填的不记
			{UserID: "u3", Legend: " octane "},
		}},
		{TeamID: "team-b", Placement: 2, Legends: []LegendPickInput{{UserID: "u5", Legend: "lifeline"}}},
		{TeamID: "team-c", Placement: 3}, // 整队没填传奇
	}
	picks, err := buildLegendPicks("m1", "t1", ok, roster)
	if err != nil {
		t.Fatalf("合法的传奇应该通过：%v", err)
	}
	if len(picks) != 3 {
		t.Fatalf("应记 3 条，实际 %d：%+v", len(picks), picks)
	}
	if picks[1].UserID != "u3" || picks[1].Legend != "octane" || picks[1].TeamID != "team-a" || picks[1].MatchID != "m1" {
		t.Fatalf("第二条记错了：%+v", picks[1])
	}

	cases := []struct {
		name   string
		inputs []ResultInput
		want   string
	}{
		{"旧的传奇定位不认", []ResultInput{{TeamID: "team-a", Legends: []LegendPickInput{{UserID: "u1", Legend: "assault"}}}}, "未知的传奇"},
		{"不是这支队的人", []ResultInput{{TeamID: "team-b", Legends: []LegendPickInput{{UserID: "u1", Legend: "wraith"}}}}, "不属于这支队"},
		{"同一个人记两次", []ResultInput{{TeamID: "team-a", Legends: []LegendPickInput{
			{UserID: "u1", Legend: "wraith"}, {UserID: "u1", Legend: "octane"},
		}}}, "只能记一个"},
		{"一队超过 3 人", []ResultInput{{TeamID: "team-a", Legends: []LegendPickInput{
			{UserID: "u1", Legend: "wraith"}, {UserID: "u2", Legend: "octane"},
			{UserID: "u3", Legend: "lifeline"}, {UserID: "u4", Legend: "loba"},
		}}}, "最多记 3 名"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := buildLegendPicks("m1", "t1", tc.inputs, roster)
			appErr := requireAppError(t, err, http.StatusBadRequest)
			if !strings.Contains(appErr.Message, tc.want) {
				t.Fatalf("message = %q, want contains %q", appErr.Message, tc.want)
			}
		})
	}
}

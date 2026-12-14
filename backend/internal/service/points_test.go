package service

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这些用例只覆盖纯计算与纯校验逻辑，不依赖数据库，因此可在 CI 里直接跑。

func entry(teamID, name string, points, kills, rounds, rank int, at time.Time) pointsTeamEntry {
	return pointsTeamEntry{
		TeamID: teamID, Name: name, Tag: name[:1], Points: points,
		Kills: kills, Rounds: rounds, Rank: rank, At: at,
	}
}

func TestAggregateTeamsAccumulatesAcrossEvents(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	entries := []pointsTeamEntry{
		entry("t1", "Alpha", 40, 12, 3, 2, base),
		entry("t1", "Alpha", 55, 20, 4, 1, base.Add(24*time.Hour)),
		entry("t2", "Bravo", 60, 9, 3, 1, base),
	}

	aggs := aggregateTeams(entries)
	if len(aggs) != 2 {
		t.Fatalf("expected 2 aggregates, got %d", len(aggs))
	}

	alpha := aggs["t1"]
	if alpha.Points != 95 || alpha.Kills != 32 || alpha.Rounds != 7 {
		t.Fatalf("alpha totals wrong: %+v", alpha)
	}
	if alpha.Tournaments != 2 {
		t.Fatalf("alpha tournaments should be 2, got %d", alpha.Tournaments)
	}
	if alpha.Wins != 1 {
		t.Fatalf("alpha should have 1 win, got %d", alpha.Wins)
	}
	if alpha.BestRank != 1 {
		t.Fatalf("alpha best rank should be 1, got %d", alpha.BestRank)
	}
	if !alpha.LastEventAt.Equal(base.Add(24 * time.Hour)) {
		t.Fatalf("alpha last event should be the later one, got %s", alpha.LastEventAt)
	}

	bravo := aggs["t2"]
	if bravo.Wins != 1 || bravo.Tournaments != 1 || bravo.BestRank != 1 {
		t.Fatalf("bravo aggregate wrong: %+v", bravo)
	}
}

func TestAggregateTeamsIgnoresEmptyTeamID(t *testing.T) {
	aggs := aggregateTeams([]pointsTeamEntry{{TeamID: "", Points: 10}})
	if len(aggs) != 0 {
		t.Fatalf("entries without team id must be skipped, got %d", len(aggs))
	}
	if empty := aggregateTeams(nil); len(empty) != 0 {
		t.Fatalf("nil input should produce empty aggregate, got %d", len(empty))
	}
}

func TestRankTeamRowsOrderingAndLimit(t *testing.T) {
	aggs := map[string]*teamAggregate{
		"t1": {TeamID: "t1", Name: "Alpha", Points: 90, Wins: 1, Kills: 30},
		"t2": {TeamID: "t2", Name: "Bravo", Points: 90, Wins: 2, Kills: 10},
		"t3": {TeamID: "t3", Name: "Charlie", Points: 120, Wins: 0, Kills: 5},
	}

	rows := rankTeamRows(aggs, 0)
	if len(rows) != 3 {
		t.Fatalf("expected 3 rows, got %d", len(rows))
	}
	if rows[0].TeamID != "t3" {
		t.Fatalf("highest points should rank first, got %s", rows[0].TeamID)
	}
	// 同分时先比第一名次数，Bravo(2 胜) 应排在 Alpha(1 胜) 之前。
	if rows[1].TeamID != "t2" || rows[2].TeamID != "t1" {
		t.Fatalf("wins tie-breaker failed: %s then %s", rows[1].TeamID, rows[2].TeamID)
	}
	for i, row := range rows {
		if row.Rank != i+1 {
			t.Fatalf("row %d rank should be %d, got %d", i, i+1, row.Rank)
		}
	}

	limited := rankTeamRows(aggs, 2)
	if len(limited) != 2 || limited[0].TeamID != "t3" {
		t.Fatalf("limit should keep the top rows, got %+v", limited)
	}
}

func TestRankTeamRowsEmptyIsJSONArray(t *testing.T) {
	rows := rankTeamRows(map[string]*teamAggregate{}, 0)
	if rows == nil || len(rows) != 0 {
		t.Fatalf("empty standings must be a non-nil empty slice, got %#v", rows)
	}
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(raw) != "[]" {
		t.Fatalf("empty standings should marshal to [], got %s", raw)
	}
}

func TestRankPlayerRowsAttribution(t *testing.T) {
	aggs := map[string]*teamAggregate{
		"t1": {TeamID: "t1", Name: "Alpha", Tag: "A", LogoURL: "/a.svg", Points: 95, Kills: 32, Rounds: 7, Wins: 2, BestRank: 1},
		"t2": {TeamID: "t2", Name: "Bravo", Tag: "B", Points: 60, Kills: 9, Rounds: 3, Wins: 1, BestRank: 2},
	}
	roster := []playerRoster{
		{UserID: "u1", Username: "alpha_one", TeamID: "t1"},
		{UserID: "u2", Username: "alpha_two", TeamID: "t1"},
		{UserID: "u3", Username: "bravo_one", TeamID: "t2"},
		{UserID: "u4", Username: "no_team", TeamID: "t9"}, // 战队无赛事数据，应被忽略
	}

	rows := rankPlayerRows(roster, aggs, 0)
	if len(rows) != 3 {
		t.Fatalf("expected 3 player rows, got %d: %+v", len(rows), rows)
	}
	// 击杀降序：t1 的两人(32) 在 t2 的那位(9) 之前。
	if rows[0].TeamID != "t1" || rows[1].TeamID != "t1" {
		t.Fatalf("players of the strongest team should lead: %+v", rows)
	}
	if rows[2].UserID != "u3" {
		t.Fatalf("bravo player should rank last, got %s", rows[2].UserID)
	}
	// 同队同数据时按用户名升序。
	if rows[0].Username != "alpha_one" || rows[1].Username != "alpha_two" {
		t.Fatalf("same-team players should sort by username: %s then %s", rows[0].Username, rows[1].Username)
	}

	winner := rows[0]
	if winner.Kills != 32 || winner.Matches != 7 || winner.Points != 95 || winner.Wins != 2 || winner.BestPlacement != 1 {
		t.Fatalf("player stats must mirror team stats: %+v", winner)
	}
	if winner.TeamName != "Alpha" || winner.Tag != "A" || winner.LogoURL != "/a.svg" {
		t.Fatalf("player should inherit team identity: %+v", winner)
	}
	for i, row := range rows {
		if row.Rank != i+1 {
			t.Fatalf("player rank mismatch at %d: %d", i, row.Rank)
		}
	}

	if limited := rankPlayerRows(roster, aggs, 1); len(limited) != 1 {
		t.Fatalf("limit should clamp player rows, got %d", len(limited))
	}
}

func TestRankPlayerRowsKeepsHighestScoringTeam(t *testing.T) {
	aggs := map[string]*teamAggregate{
		"t1": {TeamID: "t1", Name: "Alpha", Points: 10, Kills: 1},
		"t2": {TeamID: "t2", Name: "Bravo", Points: 99, Kills: 50},
	}
	roster := []playerRoster{
		{UserID: "u1", Username: "switcher", TeamID: "t1"},
		{UserID: "u1", Username: "switcher", TeamID: "t2"},
	}
	rows := rankPlayerRows(roster, aggs, 0)
	if len(rows) != 1 {
		t.Fatalf("player should appear once, got %d", len(rows))
	}
	if rows[0].TeamID != "t2" || rows[0].Points != 99 {
		t.Fatalf("player should keep the higher scoring team, got %+v", rows[0])
	}
}

func TestRankPlayerRowsCarriesPersonalElo(t *testing.T) {
	// ELO 是个人读数：同一份战队成绩归到两位选手时，elo 必须各读各的，
	// 不能按战队均分或直接漏成 0（前端靠 eloGames 判「暂无」）。
	aggs := map[string]*teamAggregate{
		"t1": {TeamID: "t1", Name: "Alpha", Tag: "A", Points: 30, Kills: 10, Rounds: 2, BestRank: 1},
	}
	roster := []playerRoster{
		{UserID: "u1", Username: "ace", TeamID: "t1", EloRating: 2431.24, EloGames: 12},
		{UserID: "u2", Username: "rookie", TeamID: "t1", EloRating: 2400, EloGames: 0},
	}
	rows := rankPlayerRows(roster, aggs, 0)
	if len(rows) != 2 {
		t.Fatalf("expected 2 rows, got %d", len(rows))
	}
	byUser := map[string]PlayerStandingRow{}
	for _, row := range rows {
		byUser[row.UserID] = row
	}
	if byUser["u1"].EloRating != 2431.24 || byUser["u1"].EloGames != 12 {
		t.Fatalf("ace 的 ELO 应原样带出：%+v", byUser["u1"])
	}
	if byUser["u2"].EloRating != 2400 || byUser["u2"].EloGames != 0 {
		t.Fatalf("新人的 ELO 应是 2400 / 0 局：%+v", byUser["u2"])
	}
}

func TestPointsDivisionIsMerged(t *testing.T) {
	// 积分中心已合并为总榜：division 参数一律忽略（不报错、不改结果），
	// 传 elite 与不传必须等价 —— 否则同一个总榜会被拆成三份缓存与三套数字。
	for _, raw := range []string{"", "elite", "challenger", "rookie", "all", "bogus", "  ELITE  "} {
		if got := pointsDivisionLabel(raw); got != "all" {
			t.Fatalf("pointsDivisionLabel(%q) 应恒为 all，got %q", raw, got)
		}
	}
}

func TestNormalizeLimitAndClampRows(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{0, 50}, {-3, 50}, {1, 1}, {200, 200}, {201, 200},
	}
	for _, c := range cases {
		if got := normalizeLimit(c.in); got != c.want {
			t.Fatalf("normalizeLimit(%d) = %d, want %d", c.in, got, c.want)
		}
	}
	rows := []int{1, 2, 3}
	if got := clampRows(rows, 0); len(got) != 3 {
		t.Fatalf("limit 0 should not clamp, got %d", len(got))
	}
	if got := clampRows(rows, 2); len(got) != 2 || got[1] != 2 {
		t.Fatalf("limit 2 should clamp, got %+v", got)
	}
}

func TestDivisionHelpers(t *testing.T) {
	if d, err := normalizeDivision(""); err != nil || d != model.DivisionChallenger {
		t.Fatalf("empty division should default to challenger, got %v %v", d, err)
	}
	if d, err := normalizeDivision(" ELITE "); err != nil || d != model.DivisionElite {
		t.Fatalf("division should be trimmed and lowercased, got %v %v", d, err)
	}
	// 自定义组别：2-24 位小写字母/数字/中划线都算合法（silver 是合法自定义组别）。
	if d, err := normalizeDivision("silver"); err != nil || d != model.Division("silver") {
		t.Fatalf("custom division should be accepted, got %v %v", d, err)
	}
	// 「all」只用于筛选，创建赛事时应拒绝。
	if _, err := normalizeDivision("all"); err == nil {
		t.Fatal("division all should be rejected on create")
	}
	// 非法自定义组别：含中文/大写/空格。
	if _, err := normalizeDivision("大师组"); err == nil {
		t.Fatal("non-ascii division should be rejected")
	}

	for _, raw := range []string{"", "all", " ALL "} {
		d, ok, err := divisionFilter(raw)
		if err != nil || ok || d != "" {
			t.Fatalf("divisionFilter(%q) should skip filtering, got %q %v %v", raw, d, ok, err)
		}
	}
	if d, ok, err := divisionFilter("rookie"); err != nil || !ok || d != model.DivisionRookie {
		t.Fatalf("divisionFilter(rookie) failed: %q %v %v", d, ok, err)
	}
	// 自定义组别也可以作为筛选项（列已放宽为 2-24 位小写字母/数字/中划线）。
	if d, ok, err := divisionFilter("diamond"); err != nil || !ok || d != model.Division("diamond") {
		t.Fatalf("custom division filter should be accepted, got %q %v %v", d, ok, err)
	}
	if _, _, err := divisionFilter("大师组"); err == nil {
		t.Fatal("non-ascii division filter should be rejected")
	}

	if got := divisionOrDefault(""); got != string(model.DivisionChallenger) {
		t.Fatalf("empty division should render challenger, got %q", got)
	}
	if got := divisionOrDefault(model.DivisionElite); got != "elite" {
		t.Fatalf("elite should render as elite, got %q", got)
	}
	if got := divisionLabel(""); got != "all" {
		t.Fatalf("empty division label should be all, got %q", got)
	}
}

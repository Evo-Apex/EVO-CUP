package service

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这些用例只覆盖纯聚合 / 组装逻辑，不依赖数据库，因此可在 CI 里直接跑。

func playerMatchRowOf(matchID, teamID string, matchNumber, placement, kills, points int, at time.Time) playerMatchRow {
	return playerMatchRow{
		MatchID:     matchID,
		TeamID:      teamID,
		MatchNumber: matchNumber,
		Placement:   placement,
		Kills:       kills,
		Points:      points,
		CreatedAt:   at,
	}
}

func TestBuildPlayerStatsEmptyResult(t *testing.T) {
	stats := buildPlayerStats(nil)
	if stats.Kills != 0 || stats.Matches != 0 || stats.Points != 0 ||
		stats.Wins != 0 || stats.BestPlacement != 0 || stats.Rank != 0 {
		t.Fatalf("empty rows must yield all-zero stats, got %+v", stats)
	}

	// 脏行（缺 match / team 主键）同样不能污染累计。
	stats = buildPlayerStats([]playerMatchRow{
		{MatchID: "", TeamID: "t1", Kills: 5, Points: 20, Placement: 2},
		{MatchID: "m1", TeamID: "", Kills: 5, Points: 20, Placement: 2},
	})
	if stats.Matches != 0 || stats.Kills != 0 || stats.Points != 0 || stats.BestPlacement != 0 {
		t.Fatalf("dirty rows must be skipped, got %+v", stats)
	}
}

func TestBuildPlayerStatsSingleMatch(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	stats := buildPlayerStats([]playerMatchRow{
		playerMatchRowOf("m1", "t1", 1, 4, 6, 25, at),
	})
	if stats.Kills != 6 || stats.Matches != 1 || stats.Points != 25 {
		t.Fatalf("single match totals wrong: %+v", stats)
	}
	if stats.Wins != 0 || stats.BestPlacement != 4 {
		t.Fatalf("single non-win match must keep placement 4, got %+v", stats)
	}
	if stats.Rank != 0 {
		t.Fatalf("rank must stay 0 (cross-event leaderboard is not computed here), got %d", stats.Rank)
	}
}

func TestBuildPlayerStatsBestPlacementIsMin(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	stats := buildPlayerStats([]playerMatchRow{
		playerMatchRowOf("m1", "t1", 1, 5, 2, 10, base),
		playerMatchRowOf("m2", "t1", 2, 1, 8, 30, base.Add(24*time.Hour)),
		playerMatchRowOf("m3", "t1", 3, 3, 4, 18, base.Add(48*time.Hour)),
	})
	if stats.BestPlacement != 1 {
		t.Fatalf("best placement must be the minimum (1), got %d", stats.BestPlacement)
	}
	if stats.Wins != 1 || stats.Matches != 3 || stats.Kills != 14 || stats.Points != 58 {
		t.Fatalf("aggregates wrong: %+v", stats)
	}
}

func TestBuildPlayerStatsCountsDistinctMatches(t *testing.T) {
	// 历史数据里同一个人可能同时挂在两支队伍上，同一 match_id 只计一场。
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	stats := buildPlayerStats([]playerMatchRow{
		playerMatchRowOf("m1", "t1", 1, 2, 5, 20, at),
		playerMatchRowOf("m1", "t2", 1, 7, 3, 8, at),
	})
	if stats.Matches != 1 {
		t.Fatalf("matches must count distinct match ids, got %d", stats.Matches)
	}
	if stats.Kills != 8 || stats.Points != 28 {
		t.Fatalf("kills/points must sum across teams, got %+v", stats)
	}
}

func TestBuildRecentMatchesOrderingAndLimit(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	later := base.Add(2 * time.Hour)
	rows := []playerMatchRow{
		playerMatchRowOf("m-old", "t1", 1, 10, 0, 0, base),
		playerMatchRowOf("m-new", "t1", 3, 1, 9, 30, later),
		// 与 m-new 同一时间：局号大的排前面（同时间按 match_number DESC）。
		playerMatchRowOf("m-2", "t1", 2, 4, 2, 12, later),
	}
	items := buildRecentMatches(rows, 2)
	if len(items) != 2 {
		t.Fatalf("limit must clamp, got %d", len(items))
	}
	// 对外结构只暴露 key，排序断言直接看 key（key = matchID:teamID）。
	if items[0].Key != "m-new:t1" || items[1].Key != "m-2:t1" {
		t.Fatalf("order must be created_at DESC then match_number DESC, got %s then %s",
			items[0].Key, items[1].Key)
	}
	if items[1].MatchNumber != 2 || items[1].Kills != 2 || items[1].Points != 12 {
		t.Fatalf("row fields must flow through: %+v", items[1])
	}
	if items[0].PlayedAt == nil || !items[0].PlayedAt.Equal(later) {
		t.Fatalf("playedAt must come from matches.created_at, got %v", items[0].PlayedAt)
	}
}

func TestBuildRecentMatchesKeysUniquePerTeam(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	items := buildRecentMatches([]playerMatchRow{
		playerMatchRowOf("m1", "t1", 1, 2, 5, 20, at),
		playerMatchRowOf("m1", "t2", 1, 7, 3, 8, at),
	}, 0)
	if len(items) != 2 || items[0].Key == items[1].Key {
		t.Fatalf("same match in different teams must produce unique keys, got %+v", items)
	}
}

func TestBuildRecentMatchesEmptyIsJSONArray(t *testing.T) {
	items := buildRecentMatches(nil, 0)
	if items == nil || len(items) != 0 {
		t.Fatalf("empty recent matches must be a non-nil empty slice, got %#v", items)
	}
	raw, err := json.Marshal(items)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(raw) != "[]" {
		t.Fatalf("empty recent matches must marshal to [], got %s", raw)
	}
}

// TestPlayerProfileJSONContract 把前端契约钉死：
// 字段名一字不差（frontend/src/lib/types.ts 的 PlayerProfile），且绝不泄露私有字段。
func TestPlayerProfileJSONContract(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	profile := &PlayerProfile{
		UserID:          "u1",
		Username:        "ace",
		AvatarURL:       "/a.png",
		EAID:            "ACE_1",
		RankTier:        "diamond",
		RankTierLabel:   model.RankDiamond.Label(),
		Bio:             "hi",
		FavoriteLegends: []string{"wraith"},
		PreferredRoles:  []string{"assault"},
		CreatedAt:       at,
		Team:            &PlayerTeam{TeamID: "t1", Name: "Alpha", Tag: "A", LogoURL: "/t.svg", Role: "captain"},
		TeamHistory: []PlayerTeamHistoryItem{{
			TeamID: "t1", Name: "Alpha", Tag: "A", LogoURL: "/t.svg",
			Role: "captain", JoinedAt: at, Current: true,
		}},
		Stats:         buildPlayerStats([]playerMatchRow{playerMatchRowOf("m1", "t1", 1, 1, 9, 30, at)}),
		RecentMatches: buildRecentMatches([]playerMatchRow{playerMatchRowOf("m1", "t1", 1, 1, 9, 30, at)}, 0),
	}
	raw, err := json.Marshal(profile)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}

	required := []string{
		`"userId":`, `"username":`, `"avatarUrl":`, `"eaId":`, `"rankTier":`, `"rankTierLabel":`, `"bio":`,
		`"favoriteLegends":`, `"preferredRoles":`, `"createdAt":`, `"team":`, `"teamHistory":`,
		`"stats":`, `"recentMatches":`,
		// ELO 归位：选手卡片要带个人 Elo 读数（与积分中心选手榜同一口径）。
		`"eloRating":`, `"eloGames":`,
		`"kills":`, `"matches":`, `"points":`, `"wins":`, `"bestPlacement":`, `"rank":`,
		`"key":`, `"tournamentId":`, `"tournamentTitle":`, `"matchNumber":`, `"mapName":`,
		`"placement":`, `"playedAt":`, `"teamId":`, `"name":`, `"tag":`, `"logoUrl":`, `"role":`,
		`"joinedAt":`, `"current":`,
	}
	for _, key := range required {
		if !bytes.Contains(raw, []byte(key)) {
			t.Errorf("contract field %s missing in %s", key, raw)
		}
	}

	// rankRp 已随 RP 一起下线：出现在响应里就说明旧字段没清干净。
	forbidden := []string{`"email":`, `"steamId":`, `"steam_id":`, `"password":`, `"rankScreenshotUrl":`, `"inviteCode":`, `"rankRp":`}
	for _, key := range forbidden {
		if bytes.Contains(raw, []byte(key)) {
			t.Errorf("private field %s must not be exposed in player card", key)
		}
	}
}

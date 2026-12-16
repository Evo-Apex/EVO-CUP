package service

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这些用例只覆盖纯聚合 / 组装逻辑，不依赖数据库，因此可在 CI 里直接跑。

func playerMatchRowOf(matchID, teamID string, matchNumber, placement, kills, points int, at time.Time) playerMatchRow {
	return playerMatchRow{
		MatchID:      matchID,
		TournamentID: "cup",
		TeamID:       teamID,
		Placement:    placement,
		Kills:        kills,
		Points:       points,
		StartsAt:     at,
	}
}

// playerEloHistoryRowOf 造一行 ELO 走势取数行（纯函数测试用，不碰库）。
func playerEloHistoryRowOf(matchID, title string, ratingAfter, delta float64, at time.Time) playerEloHistoryRow {
	return playerEloHistoryRow{
		MatchID:         matchID,
		TournamentTitle: title,
		RatingAfter:     ratingAfter,
		Delta:           delta,
		CreatedAt:       at,
	}
}

// TestBuildRecentMatchesOneRowPerEvent：一场比赛一行，各局的击杀、积分加在一起。
func TestBuildRecentMatchesOneRowPerEvent(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	row := func(cup, match string, kills, points int, at time.Time) playerMatchRow {
		item := playerMatchRowOf(match, "t1", 1, 2, kills, points, at)
		item.TournamentID = cup
		return item
	}
	rows := []playerMatchRow{
		row("old", "a1", 1, 2, base),
		row("new", "c1", 9, 21, base.Add(48*time.Hour)),
		row("new", "c2", 6, 15, base.Add(48*time.Hour)),
		row("new", "c3", 4, 11, base.Add(48*time.Hour)),
		row("mid", "b1", 3, 5, base.Add(24*time.Hour)),
	}
	items := buildRecentMatches(rows, 2)
	if len(items) != 2 || items[0].TournamentID != "new" || items[1].TournamentID != "mid" {
		t.Fatalf("want newest two events, got %+v", items)
	}
	if items[0].Games != 3 || items[0].Kills != 19 || items[0].Points != 47 {
		t.Fatalf("games of one event must be summed, got %+v", items[0])
	}
	if items[0].EloDelta != nil {
		t.Fatalf("ELO stays null until settled, got %v", *items[0].EloDelta)
	}
}

func TestBuildRecentMatchesKeysUniquePerTeam(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	items := buildRecentMatches([]playerMatchRow{
		playerMatchRowOf("m1", "t1", 1, 2, 5, 20, at),
		playerMatchRowOf("m1", "t2", 1, 7, 3, 8, at),
	}, 0)
	if len(items) != 2 || items[0].Key == items[1].Key {
		t.Fatalf("same event in different teams must produce unique keys, got %+v", items)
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
		PreferredRoles:  []string{"slot1"},
		CreatedAt:       at,
		Team:            &PlayerTeam{TeamID: "t1", Name: "Alpha", Tag: "A", LogoURL: "/t.svg", Role: "captain"},
		TeamHistory: []PlayerTeamHistoryItem{{
			TeamID: "t1", Name: "Alpha", Tag: "A", LogoURL: "/t.svg",
			Role: "captain", JoinedAt: at, Current: true,
		}},
		Stats:         PlayerStats{Events: 1, Games: 6, Kills: 9, Assists: 4, Damage: 5200, BestKills: 5},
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
		`"events":`, `"kills":`, `"points":`, `"assists":`, `"damage":`, `"bestKills":`,
		`"key":`, `"tournamentId":`, `"tournamentTitle":`, `"games":`, `"eloDelta":`,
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

// TestNormalizeEloHistoryLimit 钉死走势条数归一：默认 20、上限 50，非法值不报错。
func TestNormalizeEloHistoryLimit(t *testing.T) {
	cases := []struct{ in, want int }{
		{0, eloHistoryDefaultLimit},
		{-7, eloHistoryDefaultLimit},
		{1, 1},
		{10, 10},
		{eloHistoryDefaultLimit, eloHistoryDefaultLimit},
		{eloHistoryMaxLimit, eloHistoryMaxLimit},
		{eloHistoryMaxLimit + 1, eloHistoryMaxLimit},
		{1000, eloHistoryMaxLimit},
	}
	for _, tc := range cases {
		if got := normalizeEloHistoryLimit(tc.in); got != tc.want {
			t.Errorf("normalizeEloHistoryLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

// TestBuildEloHistoryEmptyIsJSONArray 空数据必须是 []：null 会让前端折线直接崩。
func TestBuildEloHistoryEmptyIsJSONArray(t *testing.T) {
	for _, limit := range []int{0, -1, 3} {
		items := buildEloHistory(nil, limit)
		if items == nil || len(items) != 0 {
			t.Fatalf("empty history (limit=%d) must be a non-nil empty slice, got %#v", limit, items)
		}
	}

	raw, err := json.Marshal(buildEloHistory(nil, 0))
	if err != nil {
		t.Fatalf("marshal items: %v", err)
	}
	if string(raw) != "[]" {
		t.Fatalf("empty items must marshal to [], got %s", raw)
	}

	// 完整响应：{"items":[]}，与 E2E 里的 data.items 断言同一口径。
	raw, err = json.Marshal(PlayerEloHistory{Items: buildEloHistory(nil, 0)})
	if err != nil {
		t.Fatalf("marshal history: %v", err)
	}
	if string(raw) != `{"items":[]}` {
		t.Fatalf("empty history must marshal to {\"items\":[]}, got %s", raw)
	}
}

// TestBuildEloHistoryOrdersAscending 走势按 created_at 升序：折线从旧到新。
func TestBuildEloHistoryOrdersAscending(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	rows := []playerEloHistoryRow{
		playerEloHistoryRowOf("m2", "第二场", 2430.5, 12.3, base.Add(2*time.Hour)),
		playerEloHistoryRowOf("m1", "第一场", 2418.2, -8.5, base),
		playerEloHistoryRowOf("m3", "", 2440.4, 9.9, base.Add(3*time.Hour)),
	}
	items := buildEloHistory(rows, 0)
	if len(items) != 3 {
		t.Fatalf("expected 3 points, got %d", len(items))
	}
	for i := 1; i < len(items); i++ {
		if items[i-1].CreatedAt.After(items[i].CreatedAt) {
			t.Fatalf("history must be ascending by createdAt, got %v before %v",
				items[i-1].CreatedAt, items[i].CreatedAt)
		}
	}
	if items[0].MatchID != "m1" || items[0].RatingAfter != 2418.2 || items[0].Delta != -8.5 {
		t.Fatalf("oldest settlement must be the first point, got %+v", items[0])
	}
	if items[2].MatchID != "m3" || items[2].TournamentTitle != "" {
		t.Fatalf("newest settlement must be the last point, got %+v", items[2])
	}

	// 纯函数：不能就地重排调用方传进来的行集。
	if rows[0].MatchID != "m2" || rows[1].MatchID != "m1" || rows[2].MatchID != "m3" {
		t.Fatalf("buildEloHistory must not reorder the input rows, got %v", []string{rows[0].MatchID, rows[1].MatchID, rows[2].MatchID})
	}
}

// TestBuildEloHistoryKeepsMostRecentAndRounds 截断保留「最近」N 条，并沿用卡片两位精度。
func TestBuildEloHistoryKeepsMostRecentAndRounds(t *testing.T) {
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	rows := []playerEloHistoryRow{
		playerEloHistoryRowOf("m1", "第一场", 2401.115, 1.115, base),
		playerEloHistoryRowOf("m2", "第二场", 2405.55, -3.2, base.Add(time.Hour)),
		playerEloHistoryRowOf("m3", "第三场", 2410.444, 4.9, base.Add(2*time.Hour)),
	}
	items := buildEloHistory(rows, 2)
	if len(items) != 2 {
		t.Fatalf("limit must clamp to the most recent 2 points, got %d", len(items))
	}
	// 丢掉的是最旧的一条，留下的仍按升序排列。
	if items[0].MatchID != "m2" || items[1].MatchID != "m3" {
		t.Fatalf("must keep the most recent points in ascending order, got %v then %v",
			items[0].MatchID, items[1].MatchID)
	}
	if items[0].RatingAfter != 2405.55 || items[0].Delta != -3.2 {
		t.Fatalf("point fields must flow through, got %+v", items[0])
	}
	if items[1].RatingAfter != 2410.44 {
		t.Fatalf("rating must keep the same 2 decimals as the player card, got %v", items[1].RatingAfter)
	}
}

// TestBuildEloHistoryTieBreakIsDeterministic 同一时刻的行必须有稳定顺序，否则折线会抖。
func TestBuildEloHistoryTieBreakIsDeterministic(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	items := buildEloHistory([]playerEloHistoryRow{
		playerEloHistoryRowOf("m-b", "B", 2401, 1, at),
		playerEloHistoryRowOf("m-a", "A", 2400, 0, at),
		playerEloHistoryRowOf("m-c", "C", 2402, 2, at),
	}, 0)
	want := []string{"m-a", "m-b", "m-c"}
	for i, id := range want {
		if items[i].MatchID != id {
			t.Fatalf("same timestamp must be ordered by matchId, want %v got %v", want, []string{items[0].MatchID, items[1].MatchID, items[2].MatchID})
		}
	}
}

// TestBuildEloHistoryTournamentTitleAndMatchID 联表字段：标题没了省略、matchId 恒下发。
func TestBuildEloHistoryTournamentTitleAndMatchID(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	raw, err := json.Marshal(buildEloHistory([]playerEloHistoryRow{
		playerEloHistoryRowOf("m1", "ALGS 冬季赛", 2430.25, 30.5, at),
		playerEloHistoryRowOf("", "", 2400, 0, at.Add(time.Hour)),
	}, 0))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}

	if !bytes.Contains(raw, []byte(`"tournamentTitle":"ALGS 冬季赛"`)) {
		t.Errorf("tournament title from the joined tournaments row must be exposed, got %s", raw)
	}
	// 赛事被删 / 旧数据联表不到标题：省略字段，别把空串渲染成一条横线。
	if bytes.Contains(raw, []byte(`"tournamentTitle":""`)) {
		t.Errorf("empty tournament title must be omitted, got %s", raw)
	}
	// matchId 始终存在：旧版合并结算的历史行是空串，前端据此判断不可跳转。
	if !bytes.Contains(raw, []byte(`"matchId":""`)) {
		t.Errorf("legacy row without a match must still expose matchId, got %s", raw)
	}
}

// TestPlayerEloHistoryJSONContract 钉死走势的 JSON 契约（前端 PlayerEloHistory 类型）。
func TestPlayerEloHistoryJSONContract(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	raw, err := json.Marshal(PlayerEloHistory{Items: buildEloHistory([]playerEloHistoryRow{
		playerEloHistoryRowOf("m1", "冬季赛", 2430, 30, at),
	}, 0)})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	required := []string{
		`"items":`, `"ratingAfter":`, `"delta":`, `"createdAt":`, `"tournamentTitle":`, `"matchId":`,
	}
	for _, key := range required {
		if !bytes.Contains(raw, []byte(key)) {
			t.Errorf("contract field %s missing in %s", key, raw)
		}
	}
	// 首点没有「上一局」：ratingBefore 不下发，避免前端把 0 当成真实前值；
	// userId 也不必带 —— 路径 :id 已经指明这是谁的走势。
	forbidden := []string{`"ratingBefore":`, `"userId":`, `"placementScore":`, `"expectedScore":`}
	for _, key := range forbidden {
		if bytes.Contains(raw, []byte(key)) {
			t.Errorf("internal field %s must not be exposed in elo history", key)
		}
	}
}

// TestPlayerEloHistoryMissingOrMalformedIDIsNotFound 非法 / 缺失 id 回 404（不是 500）。
//
// 不连库：这两个分支在取数之前就该返回，所以 DB 为 nil 也不会被碰到。
func TestPlayerEloHistoryMissingOrMalformedIDIsNotFound(t *testing.T) {
	svc := &Service{}
	for _, id := range []string{"", "   ", "not-a-uuid", "m1"} {
		_, err := svc.PlayerEloHistory(id, 10)
		if err == nil {
			t.Fatalf("id %q must not resolve to a player", id)
		}
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
}

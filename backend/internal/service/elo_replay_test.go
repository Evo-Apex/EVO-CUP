package service

import (
	"encoding/csv"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/overstat"
)

func exampleMatch(t *testing.T) *overstat.Match {
	t.Helper()
	var files []overstat.File
	for _, name := range []string{"teams", "players", "game1", "game2", "game3", "game4", "game5", "game6"} {
		raw, err := os.ReadFile("../overstat/testdata/" + name + ".csv")
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, overstat.File{Name: name, Text: string(raw)})
	}
	match, _, err := overstat.Parse(files, false)
	if err != nil {
		t.Fatal(err)
	}
	return match
}

func exampleLedger(t *testing.T, name string) []map[string]string {
	t.Helper()
	raw, err := os.ReadFile("../overstat/testdata/" + name + ".csv")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(raw), "\ufeff"))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	out := make([]map[string]string, 0, len(rows)-1)
	for _, row := range rows[1:] {
		item := map[string]string{}
		for i, column := range rows[0] {
			item[column] = row[i]
		}
		out = append(out, item)
	}
	return out
}

// TestExampleMatchMatchesGraphics：同一场比赛，网站算的和赛果图（graphics/）的标准图分数一分不差。
// 数据是 graphics/example/示例赛1，队伍和选手都是编的，里面有人没打满。
func TestExampleMatchMatchesGraphics(t *testing.T) {
	match := exampleMatch(t)
	start := map[string]*eloState{}
	for _, row := range exampleLedger(t, "elo_before") {
		rating, _ := strconv.ParseFloat(row["分数"], 64)
		best, _ := strconv.ParseFloat(row["最高分"], 64)
		games, _ := strconv.Atoi(row["累计局数"])
		start[row["选手编号"]] = &eloState{Rating: rating, Games: games, Best: best}
	}
	got, err := settleExample(match, start)
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, row := range exampleLedger(t, "elo_after") {
		if row["变动"] == "" {
			continue // 这场没上场的人
		}
		change, ok := got[row["选手编号"]]
		if !ok {
			t.Errorf("没算到 %s", row["选手"])
			continue
		}
		checked++
		if delta := fmt.Sprintf("%+.2f", change.Delta); delta != row["变动"] {
			t.Errorf("%s：变动 %s，标准图是 %s", row["选手"], delta, row["变动"])
		}
		if after := fmt.Sprintf("%.2f", change.After.Rating); after != row["分数"] {
			t.Errorf("%s：分数 %s，标准图是 %s", row["选手"], after, row["分数"])
		}
		if games := strconv.Itoa(change.After.Games); games != row["累计局数"] {
			t.Errorf("%s：累计 %s 局，标准图是 %s", row["选手"], games, row["累计局数"])
		}
	}
	if checked != len(match.Players) || checked < 30 {
		t.Fatalf("只核对了 %d 人，这场有 %d 人", checked, len(match.Players))
	}
}

// settleExample 从给定的赛前分数结算一场，返回 Overstat 编号 → 变化。
func settleExample(match *overstat.Match, start map[string]*eloState) (map[string]eloChange, error) {
	replay, err := replayFrom([]eloEvent{{ID: "m", Title: "示例赛", Weight: 1, Match: match}}, nil, start)
	if err != nil {
		return nil, err
	}
	out := map[string]eloChange{}
	for _, change := range replay.Changes {
		out[change.OverstatID] = change
	}
	return out, nil
}

// TestReplayIsOrderedAndRepeatable：先后导入的顺序不影响结果；撤销中间一场等于它没打过。
func TestReplayIsOrderedAndRepeatable(t *testing.T) {
	match := exampleMatch(t)
	day := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	event := func(id string, days int, weight float64) eloEvent {
		return eloEvent{ID: id, Title: id, At: day.AddDate(0, 0, days), Weight: weight, Match: match}
	}
	who := eloGuestKey(match.Players[0].ID)
	bonus := eloEvent{ID: "x", Title: "手动", At: day.AddDate(0, 0, 2), PlayerKey: who, Delta: 100}
	run := func(events ...eloEvent) map[string]*eloState {
		replay, err := replayElo(events, nil)
		if err != nil {
			t.Fatal(err)
		}
		return replay.States
	}
	a := run(event("a", 1, 1), bonus, event("b", 3, 1.5))
	b := run(event("b", 3, 1.5), event("a", 1, 1), bonus)
	for key, st := range a {
		if *b[key] != *st {
			t.Fatalf("%s：导入顺序不同，结果不一样：%v / %v", key, *st, *b[key])
		}
	}
	if only, again := run(event("a", 1, 1), bonus), run(event("a", 1, 1), bonus); *only[who] != *again[who] || *only[who] == *a[who] {
		t.Fatalf("撤销后面一场应回到它之前的分数")
	}
	total := 0.0
	for _, st := range run(event("a", 1, 1.5)) {
		total += st.Rating - 2400
	}
	if total > 0.5 || total < -0.5 {
		t.Fatalf("一场打完全场合计应接近 0，got %v", total)
	}
}

// TestReplayBinding：两个编号绑同一个账号，分数算在一起；同一场里同时出现要拦下。
func TestReplayBinding(t *testing.T) {
	match := exampleMatch(t)
	first, second := match.Players[0].ID, match.Players[1].ID
	if _, err := replayElo([]eloEvent{{ID: "a", Title: "甲", Weight: 1, Match: match}}, map[string]string{first: "u1", second: "u1"}); err == nil {
		t.Fatal("同一场里两个人绑同一个账号应报错")
	}
	renamed := *match
	renamed.Players = append([]overstat.Player(nil), match.Players...)
	renamed.Players[0].ID = "new-account"
	events := []eloEvent{{ID: "a", Title: "甲", Weight: 1, Match: match}, {ID: "b", Title: "乙", At: time.Unix(1, 0), Weight: 1, Match: &renamed}}
	replay, err := replayElo(events, map[string]string{first: "u1", "new-account": "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if games := replay.States[eloUserKey("u1")].Games; games != match.Players[0].Games*2 {
		t.Fatalf("换过号的两场应算在一起，got %d 局", games)
	}
}

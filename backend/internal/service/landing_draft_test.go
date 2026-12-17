package service

import (
	"slices"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

var landingT0 = time.Date(2026, 12, 20, 18, 0, 0, 0, time.UTC)

func startLanding(order []string, rounds int, snake bool) *model.LandingState {
	st := newLandingState(order, rounds, snake)
	nextLandingTurn(st, landingT0)
	return st
}

// playLanding 让每支在场的队轮到就选，记下顺序。
func playLanding(st *model.LandingState) []string {
	var got []string
	for open := st.Current != ""; open; open = finishLandingTurn(st, landingT0) {
		got = append(got, st.Current)
	}
	return got
}

// TestLandingOrder：蛇形下一轮倒过来；按成绩排的每一轮都一样。
func TestLandingOrder(t *testing.T) {
	if got := playLanding(startLanding([]string{"a", "b", "c"}, 3, true)); !slices.Equal(got, []string{"a", "b", "c", "c", "b", "a", "a", "b", "c"}) {
		t.Errorf("蛇形 got %v", got)
	}
	if got := playLanding(startLanding([]string{"a", "b", "c"}, 2, false)); !slices.Equal(got, []string{"a", "b", "c", "a", "b", "c"}) {
		t.Errorf("固定顺序 got %v", got)
	}
}

// TestLandingTimeout：超时跳过并标成离开，后面的轮次直接跳过；没人打开页面时时间照样往前走。
func TestLandingTimeout(t *testing.T) {
	st := startLanding([]string{"a", "b", "c"}, 2, true)
	if !advanceLanding(st, landingT0.Add(59*time.Second), time.Minute) || st.Current != "a" {
		t.Fatalf("没到时间不该跳，got %s", st.Current)
	}
	if !advanceLanding(st, landingT0.Add(90*time.Second), time.Minute) || st.Current != "b" {
		t.Fatalf("a 超时后该 b，got %s", st.Current)
	}
	if want := landingT0.Add(time.Minute); !st.TurnAt.Equal(want) {
		t.Errorf("b 从 a 到点那一刻开始计时，want %v，got %v", want, st.TurnAt)
	}
	finishLandingTurn(st, landingT0.Add(100*time.Second)) // b 选了
	var rest []string
	for open := true; open; open = finishLandingTurn(st, landingT0) {
		rest = append(rest, st.Current)
	}
	if !slices.Equal(rest, []string{"c", "c", "b"}) {
		t.Errorf("a 离开后第二轮不该再等它，got %v", rest)
	}
	if !slices.Equal(st.Owed, []string{"a", "a"}) {
		t.Errorf("a 欠两轮，got %v", st.Owed)
	}
	// 全场没人：一路超时到结束
	st = startLanding([]string{"a", "b"}, 3, true)
	if advanceLanding(st, landingT0.Add(time.Hour), time.Minute) || len(st.Owed) != 6 {
		t.Errorf("没人选时应该结束，欠 6 轮，got %v", st.Owed)
	}
}

// TestLandingReturn：回来以后等当前的队选完就补选；同时回来的按原来的顺序；欠几轮补几轮。
func TestLandingReturn(t *testing.T) {
	st := startLanding([]string{"a", "b", "c", "d"}, 2, true)
	advanceLanding(st, landingT0.Add(2*time.Minute), time.Minute) // a、b 超时，轮到 c
	if !returnLandingTeam(st, "b") || !returnLandingTeam(st, "a") {
		t.Fatal("离开的队应该能回来")
	}
	if st.Current != "c" {
		t.Fatalf("不打断正在选的队，got %s", st.Current)
	}
	var got []string
	for open := true; open; open = finishLandingTurn(st, landingT0) {
		got = append(got, st.Current)
	}
	if !slices.Equal(got, []string{"c", "a", "b", "d", "d", "c", "b", "a"}) {
		t.Errorf("got %v", got)
	}
	if len(st.Owed) != 0 || returnLandingTeam(st, "c") {
		t.Errorf("都补上了，没离开的队不能点回来，欠 %v", st.Owed)
	}

	// 欠了两轮才回来，连着补两次；补选又超时，再标成离开，不多记
	st = startLanding([]string{"a", "b"}, 2, false)
	advanceLanding(st, landingT0.Add(time.Minute), time.Minute)
	finishLandingTurn(st, landingT0) // b 选第一轮，第二轮 a 直接跳过，轮到 b
	returnLandingTeam(st, "a")
	finishLandingTurn(st, landingT0)
	if st.Current != "a" || !st.Makeup || len(st.Owed) != 2 {
		t.Fatalf("该 a 补选，got %+v", st)
	}
	finishLandingTurn(st, landingT0)
	if st.Current != "a" || len(st.Owed) != 1 {
		t.Fatalf("a 还欠一轮，got %+v", st)
	}
	if advanceLanding(st, landingT0.Add(time.Hour), time.Minute) || !slices.Equal(st.Owed, []string{"a"}) {
		t.Errorf("补选超时后应该结束，仍欠一轮，got %+v", st)
	}
}

// TestLandingTeamsChange：退赛的去掉，正在选的退赛就轮到下一队；补进来的排最后。
func TestLandingTeamsChange(t *testing.T) {
	st := startLanding([]string{"a", "b", "c"}, 2, true)
	if syncLandingTeams(st, []string{"c", "b", "a"}, 2, landingT0) {
		t.Error("名单没变不该有变化")
	}
	if !syncLandingTeams(st, []string{"b", "c", "new"}, 2, landingT0.Add(time.Second)) || st.Current != "b" {
		t.Fatalf("a 退赛后该 b，got %s", st.Current)
	}
	if got := playLanding(st); !slices.Equal(got, []string{"b", "c", "c", "b", "new", "new"}) {
		t.Errorf("got %v", got)
	}
}

// TestLandingMapsData：每张图至少 20 个点、编号和名字不重复、位置在图里。
func TestLandingMapsData(t *testing.T) {
	for _, m := range model.LandingMaps {
		if len(m.Spots) < 20 {
			t.Errorf("%s 只有 %d 个落点，不够 20 支队分", m.Name, len(m.Spots))
		}
		ids, names := map[string]bool{}, map[string]bool{}
		for _, spot := range m.Spots {
			if ids[spot.ID] || names[spot.Name] {
				t.Errorf("%s 的 %s 重复了", m.Name, spot.Name)
			}
			ids[spot.ID], names[spot.Name] = true, true
			if spot.X <= 5 || spot.X >= 95 || spot.Y <= 5 || spot.Y >= 95 {
				t.Errorf("%s 的 %s 不在地图里：%v, %v", m.Name, spot.Name, spot.X, spot.Y)
			}
		}
		if mapDisplayName(m.ID) != m.Name {
			t.Errorf("%s 和 maps.go 的译名不一样", m.Name)
		}
	}
}

// TestNormalizeLanding：跳伞不用选地图；另外两种必须选，不能重复、不能是没有落点数据的图。
func TestNormalizeLanding(t *testing.T) {
	got, err := normalizeLanding(landingInput{})
	if err != nil || got.Mode != model.LandingShip || got.Lead != 60 || got.Seconds != 60 || got.Order != model.LandingOrderSnake {
		t.Fatalf("默认 got %+v %v", got, err)
	}
	if got, err := normalizeLanding(landingInput{Mode: "draft", Maps: []string{"olympus", "storm-point"}, Lead: 90, Seconds: 30}); err != nil || len(got.Maps) != 2 {
		t.Errorf("got %+v %v", got, err)
	}
	for _, in := range []landingInput{{Mode: "draft"}, {Mode: "random"}, {Mode: "x"}, {Mode: "draft", Maps: []string{"broken-moon"}},
		{Mode: "draft", Maps: []string{"olympus", "olympus"}}, {Mode: "draft", Maps: []string{"olympus"}, Lead: 5}, {Mode: "draft", Maps: []string{"olympus"}, Order: "weak"}} {
		if _, err := normalizeLanding(in); err == nil {
			t.Errorf("%+v 应该拦下", in)
		}
	}
}

// TestLandingPatch：报名截止前能改，之后不能。
func TestLandingPatch(t *testing.T) {
	mode, maps := "random", []string{"olympus"}
	patch := TournamentPatch{LandingMode: &mode, LandingMaps: &maps}
	tour := &model.Tournament{Status: model.TStatusRegistering, StartsAt: landingT0.Add(4 * time.Hour)}
	if got, err := landingPatch(tour, patch, landingT0); err != nil || got["landing_mode"] != "random" {
		t.Errorf("报名中应该能改，got %v %v", got, err)
	}
	if _, err := landingPatch(tour, patch, landingT0.Add(2*time.Hour)); err == nil {
		t.Error("报名截止后不能改")
	}
	if got, err := landingPatch(tour, TournamentPatch{}, landingT0.Add(2*time.Hour)); got != nil || err != nil {
		t.Error("没改到落点时不该拦")
	}
}

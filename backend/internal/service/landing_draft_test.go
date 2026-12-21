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

// TestLandingTimeout：超时记一次轮空、顺延到本轮最后一个选择；本轮其他队选完还给它机会。
func TestLandingTimeout(t *testing.T) {
	st := startLanding([]string{"a", "b", "c"}, 2, true) // 第一轮 a b c，第二轮 c b a
	if !advanceLanding(st, landingT0.Add(59*time.Second), time.Minute) || st.Current != "a" {
		t.Fatalf("没到时间不该跳，got %s", st.Current)
	}
	if !advanceLanding(st, landingT0.Add(90*time.Second), time.Minute) || st.Current != "b" {
		t.Fatalf("a 超时后该 b，got %s", st.Current)
	}
	if want := landingT0.Add(time.Minute); !st.TurnAt.Equal(want) {
		t.Errorf("b 从 a 到点那一刻开始计时，want %v，got %v", want, st.TurnAt)
	}
	if want := []string{"c", "a", "c", "b"}; !slices.Equal(st.Queue, want) {
		t.Errorf("a 顺延到本轮最后（b 已轮走），队列该 %v，got %v", want, st.Queue)
	}
	if st.Miss["a"] != 1 {
		t.Errorf("a 该记一次轮空，got %d", st.Miss["a"])
	}
	finishLandingTurn(st, landingT0.Add(100*time.Second)) // b 选了
	if st.Current != "c" {
		t.Fatalf("b 选完该 c（a 顺延在 c 后面），got %s", st.Current)
	}
}

// TestLandingDefer：顺延是把它最近的未来轮次挪到本轮最后；没有未来轮次就是真轮空。
func TestLandingDefer(t *testing.T) {
	st := startLanding([]string{"a", "b", "c"}, 2, true) // 蛇形两轮 a b c / c b a
	advanceLanding(st, landingT0.Add(90*time.Second), time.Minute)
	// a 超时：Done=1，本轮还剩 b、c，把 a 的第二轮挪到它们后面；b 轮走当当前
	if want := []string{"c", "a", "c", "b"}; !slices.Equal(st.Queue, want) {
		t.Errorf("a 该顺延到本轮最后（b 已轮走），队列该 %v，got %v", want, st.Queue)
	}
	if st.Current != "b" {
		t.Fatalf("该 b，got %s", st.Current)
	}
	// b 也超时：把 b 的第二轮挪到本轮最后（c 后面）
	advanceLanding(st, landingT0.Add(150*time.Second), time.Minute)
	if want := []string{"b", "a", "c"}; !slices.Equal(st.Queue, want) {
		t.Errorf("b 该挪到本轮最后，队列该 %v，got %v", want, st.Queue)
	}
	if st.Current != "c" {
		t.Fatalf("该 c，got %s", st.Current)
	}
}

// TestLandingMissLimit：没人选时一路超时，每队每轮记一次轮空，三轮各三次。
func TestLandingMissLimit(t *testing.T) {
	st := startLanding([]string{"a", "b"}, 3, false)
	if advanceLanding(st, landingT0.Add(time.Hour), time.Minute) {
		t.Errorf("没人选应该一路超时走到底")
	}
	if st.Miss["a"] != landingMissLimit || st.Miss["b"] != landingMissLimit {
		t.Errorf("各该轮空 %d 次，got %v", landingMissLimit, st.Miss)
	}
	if st.Current != "" || len(st.Queue) != 0 {
		t.Errorf("该走干净，got %+v", st)
	}
}

// TestLandingReturn：顺延/轮空过的队点「我回来了」排进补选，按原来的顺序；补选消掉它顺延的那一轮。
func TestLandingReturn(t *testing.T) {
	st := startLanding([]string{"a", "b", "c", "d"}, 2, true)
	advanceLanding(st, landingT0.Add(2*time.Minute), time.Minute) // a、b 超时顺延
	if !returnLandingTeam(st, "b") || !returnLandingTeam(st, "a") {
		t.Fatal("顺延的队应该能回来")
	}
	if st.Current != "c" {
		t.Fatalf("不打断正在选的队，got %s", st.Current)
	}
	if want := []string{"a", "b"}; !slices.Equal(st.Ready, want) {
		t.Errorf("按原顺序 a 前 b 后，got %v", st.Ready)
	}
	var got []string
	for open := true; open; open = finishLandingTurn(st, landingT0) {
		got = append(got, st.Current)
	}
	if want := []string{"c", "a", "b", "d", "d", "c"}; !slices.Equal(got, want) {
		t.Errorf("got %v，want %v", got, want)
	}
	if returnLandingTeam(st, "c") {
		t.Errorf("没轮空过的队不能点回来")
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

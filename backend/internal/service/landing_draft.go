package service

import (
	"slices"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 选点的规则（纯函数，不碰数据库），照 ALGS 第 6 年规则附录 F2：
//   - 打几张图就选几轮，每轮每队选一个点；一轮里选哪张图自己定，但每张图最后都要选到；
//   - 轮到以后限时，超时标成「离开」、跳过，后面的轮次也直接跳过；
//   - 离开的队点「我回来了」以后，等正在选的队选完就能补选，几支队同时回来按原来的顺序；
//   - 在场的队都选完了还没回来的，从剩下的点里随机分。

// newLandingState 按抽好的顺序排出所有轮次；snake 是蛇形，下一轮倒过来。
func newLandingState(order []string, rounds int, snake bool) *model.LandingState {
	st := &model.LandingState{Order: slices.Clone(order)}
	for round := 0; round < rounds; round++ {
		turn := slices.Clone(order)
		if snake && round%2 == 1 {
			slices.Reverse(turn)
		}
		st.Queue = append(st.Queue, turn...)
	}
	return st
}

// nextLandingTurn 找下一支该选的队，at 是它开始计时的时间；没有可选的了返回 false。
func nextLandingTurn(st *model.LandingState, at time.Time) bool {
	st.Current, st.Makeup = "", false
	for {
		switch {
		case len(st.Ready) > 0:
			st.Current, st.Makeup = st.Ready[0], true
			st.Ready = st.Ready[1:]
		case len(st.Queue) > 0:
			team := st.Queue[0]
			st.Queue = st.Queue[1:]
			if slices.Contains(st.Away, team) {
				st.Owed = append(st.Owed, team)
				continue
			}
			st.Current = team
		default:
			return false
		}
		st.TurnAt = at
		return true
	}
}

// advanceLanding 把选点推进到 now：超时的标成离开、轮到下一队。返回 false 表示在场的队都选完了。
//
// 时间按每一轮的开始时间往后推，不看是谁在什么时候打开的页面，所以没人打开页面也一样走。
func advanceLanding(st *model.LandingState, now time.Time, turn time.Duration) bool {
	for {
		if st.Current == "" {
			return false
		}
		end := st.TurnAt.Add(turn)
		if now.Before(end) {
			return true
		}
		if !slices.Contains(st.Away, st.Current) {
			st.Away = append(st.Away, st.Current)
		}
		if !st.Makeup {
			st.Owed = append(st.Owed, st.Current) // 补选的本来就欠着，不用再记
		}
		if !nextLandingTurn(st, end) {
			return false
		}
	}
}

// finishLandingTurn 在当前的队选完以后轮到下一队。返回 false 表示在场的队都选完了。
func finishLandingTurn(st *model.LandingState, now time.Time) bool {
	if st.Makeup {
		if i := slices.Index(st.Owed, st.Current); i >= 0 {
			st.Owed = slices.Delete(st.Owed, i, i+1)
		}
		if slices.Contains(st.Owed, st.Current) {
			st.Ready = append(st.Ready, st.Current) // 欠了不止一轮，接着补
		}
	}
	return nextLandingTurn(st, now)
}

// returnLandingTeam 让标成离开的队回来；欠着轮次的排进补选，按原来的顺序。
func returnLandingTeam(st *model.LandingState, team string) bool {
	i := slices.Index(st.Away, team)
	if i < 0 {
		return false
	}
	st.Away = slices.Delete(st.Away, i, i+1)
	if slices.Contains(st.Owed, team) && !slices.Contains(st.Ready, team) {
		st.Ready = append(st.Ready, team)
		slices.SortStableFunc(st.Ready, func(a, b string) int {
			return slices.Index(st.Order, a) - slices.Index(st.Order, b)
		})
	}
	return true
}

// syncLandingTeams 按最新的确认名单调整：退赛的去掉，后来补进来的排到最后，每张图都补一轮。
// 返回有没有变化。
func syncLandingTeams(st *model.LandingState, confirmed []string, rounds int, now time.Time) bool {
	changed := false
	gone := func(team string) bool { return !slices.Contains(confirmed, team) }
	for _, list := range []*[]string{&st.Order, &st.Queue, &st.Away, &st.Owed, &st.Ready} {
		before := len(*list)
		*list = slices.DeleteFunc(*list, gone)
		changed = changed || len(*list) != before
	}
	for _, team := range confirmed {
		if slices.Contains(st.Order, team) {
			continue
		}
		changed = true
		st.Order = append(st.Order, team)
		for round := 0; round < rounds; round++ {
			st.Queue = append(st.Queue, team)
		}
	}
	if st.Current != "" && gone(st.Current) {
		changed = true
		nextLandingTurn(st, now)
	}
	return changed
}

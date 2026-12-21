package service

import (
	"slices"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 选点的规则（纯函数，不碰数据库），照 ALGS 第 6 年规则附录 F2，加 2026-12-19 维护者补的两条：
//   - 打几张图就选几轮，每轮每队选一个点；一轮里选哪张图自己定，但每张图最后都要选到；
//   - 轮到以后限时；**超时没点的顺延到本轮最后一个选择**，本轮其他队选完还接着给它机会；
//   - **轮空满 landingMissLimit 次（三轮）的队，轮到就系统代选**：从它没选过的图里随机拿一个，
//     只剩一个落点就是被动拿最后一个（调用层 landing.go 的 resolveAutoPicks 落库）；
//   - 顺延/轮空过的队点「我回来了」以后，等正在选的队选完就能补选，几支队同时回来按原来的顺序；
//     补选算它那一轮，队列里顺延的位置一并消掉；
//   - 在场的队都选完了还没补的，从剩下的点里随机分。

// landingMissLimit 是轮空几次以后系统代选（2026-12-19 维护者定的：三轮）。
const landingMissLimit = 3

// newLandingState 按抽好的顺序排出所有轮次；snake 是蛇形，下一轮倒过来。
func newLandingState(order []string, rounds int, snake bool) *model.LandingState {
	st := &model.LandingState{Order: slices.Clone(order), PerRound: len(order)}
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

// deferLandingTurn 把超时的队顺延到本轮最后一个选择：摘出它最近的未来轮次，插到本轮
// 剩下各队的后面；本轮它本来就是最后一个、或者未来轮次都用完了，就是真轮空（不再插队）。
// Done 已经算过它这次超时。
func deferLandingTurn(st *model.LandingState, team string) {
	per := st.PerRound
	if per <= 0 {
		per = len(st.Order)
	}
	if per <= 0 {
		return
	}
	mates := per - (st.Done-1)%per - 1 // 本轮排在它后面、还没轮的队数
	if mates <= 0 {
		return // 它本来就是本轮最后一个：没地方顺延，真轮空
	}
	idx := mates
	if idx > len(st.Queue) {
		idx = len(st.Queue)
	}
	i := slices.Index(st.Queue, team)
	if i < 0 {
		return // 未来轮次都用完了：真轮空
	}
	if i == idx {
		return // 已经在顺延位上了：真轮空
	}
	st.Queue = slices.Delete(st.Queue, i, i+1) // 挪位置，不重复占位
	if idx > len(st.Queue) {
		idx = len(st.Queue)
	}
	st.Queue = slices.Insert(st.Queue, idx, team)
}

// advanceLanding 把选点推进到 now：超时的记一次轮空、顺延到本轮最后，轮到下一队。
// 返回 false 表示在场的队都选完了。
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
		if !st.Makeup {
			st.Done++
			if st.Miss == nil {
				st.Miss = map[string]int{}
			}
			st.Miss[st.Current]++
			// 波 P16 审查补：持久化「刚超时那支」——轮询/定时任务先推轮次时，
			// PickLanding 请求里的 prevCurrent 已经是下一支，被推走那支的身份
			// 只剩这里记的这份；宽限双通道都认，边界提交不再丢。
			st.ExpiredTeam = st.Current
			st.ExpiredAt = end
			deferLandingTurn(st, st.Current) // 顺延到本轮最后一个选择
		} else if !slices.Contains(st.Away, st.Current) {
			st.Away = append(st.Away, st.Current) // 补选又超时的，标成离开等回来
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
		// 补选把它顺延的那一轮一起消掉，不然一轮里选两次
		if i := slices.Index(st.Queue, st.Current); i >= 0 {
			st.Queue = slices.Delete(st.Queue, i, i+1)
		}
		if slices.Contains(st.Owed, st.Current) {
			st.Ready = append(st.Ready, st.Current) // 欠了不止一轮，接着补
		}
	} else {
		st.Done++
	}
	return nextLandingTurn(st, now)
}

// returnLandingTeam 让超时/顺延的队回来；欠着轮次的排进补选，按原来的顺序。
// 老数据标成离开的（Away）和新的轮空顺延（Miss）都认。
func returnLandingTeam(st *model.LandingState, team string) bool {
	if i := slices.Index(st.Away, team); i >= 0 {
		st.Away = slices.Delete(st.Away, i, i+1)
		if !slices.Contains(st.Ready, team) && (slices.Contains(st.Owed, team) || st.Miss[team] > 0) {
			st.Ready = append(st.Ready, team)
			slices.SortStableFunc(st.Ready, func(a, b string) int {
				return slices.Index(st.Order, a) - slices.Index(st.Order, b)
			})
		}
		return true
	}
	// 顺延/轮空过但没标离开的：回来提前补选，不用等顺延到的那个位置
	if st.Miss[team] > 0 && st.Current != team && !slices.Contains(st.Ready, team) {
		st.Ready = append(st.Ready, team)
		slices.SortStableFunc(st.Ready, func(a, b string) int {
			return slices.Index(st.Order, a) - slices.Index(st.Order, b)
		})
		return true
	}
	return false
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
	for team := range st.Miss {
		if gone(team) {
			delete(st.Miss, team)
			changed = true
		}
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
	st.PerRound = len(st.Order)
	if st.Current != "" && gone(st.Current) {
		changed = true
		nextLandingTurn(st, now)
	}
	return changed
}

package scoring

import (
	"errors"
	"math"
	"strconv"
)

// Evo Evaluator v6.0.1：整场比赛结算一次的 ELO（2026-12-16 起网站只用这一套；
// 2026-12-21 参考实现升到 v6.0.1：规则一字未动，只加了净伤害的反算）。
//
// 规则见 design/Evo_Evaluator_v6.0.1/docs/Evo_Evaluator评分规则.md，
// 这里逐步照搬参考实现 design/Evo_Evaluator_v6.0.1/code/elo_model.py 的 rate_lobby：
// 赛果图（graphics/）用的就是那份 Python，两边算出来的分必须一样，
// 所以连求和方式、取两位小数的方式都和 Python 一致；乘积外面套的 float64() 是为了
// 不让编译器在别的处理器上合并乘加、算出不一样的尾数。改这里之前先改规则和 Python 版。
//
//	S  名次分：压过的队伍占比，同队相同
//	E  期望分：本队均分对其余各队均分，同队相同
//	P  表现分：八列数据的全场分位（60%）和队内对比（40%）加权
//	ΔR = min(K×局数, 700) × W × [0.58×(S−E) + 0.42×(P−E)]，最后按步长比例校正到全场合计为 0
const (
	// EloInitRating 是新选手的起始分。
	EloInitRating = 2400.0
	// EloScale 是量表：差 400 分 = 10:1 期望。
	EloScale = 400.0
	// EloFullLobby 是满员大厅的队伍数，名次分按它折算。
	EloFullLobby = 20

	// K 三档：生涯不足 30 局 40；2400 以下 20；到过 2400 之后 10。
	eloKNew      = 40.0
	eloKMid      = 20.0
	eloKTop      = 10.0
	eloNewGames  = 30
	eloTopRating = 2400.0
	eloStepCap   = 700.0

	eloLambda    = 0.42
	eloRelative  = 0.40
	eloNeutral   = 0.5
	eloPrecision = 2
)

// LobbyPlayer 是一名选手在一场比赛里的数据（每局平均）和赛前状态。
type LobbyPlayer struct {
	Team    string
	Rating  float64
	Games   int  // 赛前累计局数
	EverTop bool // 赛前是否到过 2400
	// AvgPlace 是他上场那几局的队伍平均名次，LobbyGames 是上了几局。
	AvgPlace   float64
	LobbyGames int

	Kills, Damage, Assists, Knocks, Survival, Revives float64
	// Participation 击杀参与率、DamageDiff 净伤害、DmgTaken 承受伤害：没有数据时为 nil，按中间值算。
	// v6.0.1：DamageDiff 缺了而 DmgTaken 在，净伤害按 Damage − DmgTaken 反算（fill_dmg_diff）。
	Participation *float64
	DamageDiff    *float64
	DmgTaken      *float64
}

// LobbyResult 是一名选手的结算结果；Delta 保留两位小数。
type LobbyResult struct {
	Placement, Expected, Performance, K, Delta float64
}

type lobbyColumn struct {
	weight float64
	// relative：这一列要不要和队友比。击杀参与率本身就是相对量，不再比一次。
	relative bool
	value    func(p *LobbyPlayer) (float64, bool)
}

// lobbyColumns 的顺序和权重照规则 v6.0；顺序会影响浮点求和，不要调换。
var lobbyColumns = []lobbyColumn{
	{0.24, true, func(p *LobbyPlayer) (float64, bool) { return p.Kills, true }},
	{0.18, false, func(p *LobbyPlayer) (float64, bool) { return optional(p.Participation) }},
	{0.22, true, func(p *LobbyPlayer) (float64, bool) { return optional(p.DamageDiff) }},
	{0.12, true, func(p *LobbyPlayer) (float64, bool) { return p.Damage, true }},
	{0.08, true, func(p *LobbyPlayer) (float64, bool) { return p.Assists, true }},
	{0.06, true, func(p *LobbyPlayer) (float64, bool) { return p.Knocks, true }},
	{0.08, true, func(p *LobbyPlayer) (float64, bool) { return p.Survival, true }},
	{0.02, true, func(p *LobbyPlayer) (float64, bool) { return p.Revives, true }},
}

func optional(v *float64) (float64, bool) {
	if v == nil {
		return 0, false
	}
	return *v, true
}

// Expected 返回 A 对 B 的期望胜率。
func Expected(ratingA, ratingB float64) float64 {
	return 1.0 / (1.0 + math.Pow(10.0, (ratingB-ratingA)/EloScale))
}

// RateLobby 结算一场比赛，返回值和 players 一一对应。stageWeight 是系数 W。
func RateLobby(players []LobbyPlayer, nTeams int, stageWeight float64) ([]LobbyResult, error) {
	if nTeams < 2 {
		return nil, errors.New("至少要有 2 支队伍")
	}
	order := make([]string, 0, EloFullLobby)
	members := map[string][]int{}
	for i := range players {
		team := players[i].Team
		if _, ok := members[team]; !ok {
			order = append(order, team)
		}
		members[team] = append(members[team], i)
	}
	if len(order) < 2 {
		return nil, errors.New("至少要有 2 支队伍")
	}
	expected := lobbyExpected(players, order, members)
	performance := lobbyPerformance(players, order, members)

	out := make([]LobbyResult, len(players))
	steps := make([]float64, len(players))
	deltas := make([]float64, len(players))
	for i := range players {
		p := &players[i]
		games := math.Max(float64(p.LobbyGames), 1)
		k := math.Min(lobbyK(p), eloStepCap/games)
		s := lobbyPlacement(p.AvgPlace, nTeams)
		e, perf := expected[p.Team], performance[i]
		steps[i] = k * games * stageWeight
		deltas[i] = float64(steps[i]*(1.0-eloLambda)*(s-e)) + float64(steps[i]*eloLambda*(perf-e))
		out[i] = LobbyResult{Placement: s, Expected: e, Performance: perf, K: k}
	}
	total, residual := pySum(steps), pySum(deltas)
	for i := range out {
		out[i].Delta = RoundElo(deltas[i] - float64(steps[i]/total*residual))
	}
	return out, nil
}

// RoundElo 取两位小数，和 Python 的 round(x, 2) 完全一致（按二进制真值四舍六入五成双）。
func RoundElo(v float64) float64 {
	rounded, err := strconv.ParseFloat(strconv.FormatFloat(v, 'f', eloPrecision, 64), 64)
	if err != nil {
		return v
	}
	return rounded + 0 // -0 变成 0
}

func lobbyPlacement(avgPlace float64, nTeams int) float64 {
	s := (float64(nTeams) - avgPlace) / float64(nTeams-1)
	return math.Max(0, math.Min(1, s))
}

func lobbyK(p *LobbyPlayer) float64 {
	switch {
	case p.Games < eloNewGames:
		return eloKNew
	case p.EverTop || p.Rating >= eloTopRating:
		return eloKTop
	default:
		return eloKMid
	}
}

// fillDamageDiff 是 v6.0.1 加的一环：净伤害缺失（导出表 Dmg. Diff 列常见整列 "-"）
// 按 造成伤害 − 承受伤害 反算，和 Python 的 fill_dmg_diff 一致。
// 有导出值（DamageDiff 不为 nil）的行一律用导出值；承伤也缺时保持 nil，分位按中性算。
func fillDamageDiff(players []LobbyPlayer) {
	for i := range players {
		p := &players[i]
		if p.DamageDiff != nil || p.DmgTaken == nil {
			continue
		}
		value := p.Damage - *p.DmgTaken
		p.DamageDiff = &value
	}
}

func lobbyExpected(players []LobbyPlayer, order []string, members map[string][]int) map[string]float64 {
	means := make([]float64, len(order))
	for i, team := range order {
		ratings := make([]float64, 0, len(members[team]))
		for _, at := range members[team] {
			ratings = append(ratings, players[at].Rating)
		}
		means[i] = pySum(ratings) / float64(len(ratings))
	}
	out := make(map[string]float64, len(order))
	for i, team := range order {
		others := make([]float64, 0, len(means)-1)
		for j, mean := range means {
			if j != i {
				others = append(others, mean)
			}
		}
		out[team] = Expected(means[i], pySum(others)/float64(len(others)))
	}
	return out
}

// lobbyPerformance 算每人的表现分 P。
func lobbyPerformance(players []LobbyPlayer, order []string, members map[string][]int) []float64 {
	rows := append([]LobbyPlayer(nil), players...)
	fillParticipation(rows, order, members)
	fillDamageDiff(rows)

	// 有人单独一队时没有队友可比，全场都只看全场分位。
	compare := true
	for _, team := range order {
		compare = compare && len(members[team]) >= 2
	}
	weighted := make([][]float64, len(rows))
	for _, column := range lobbyColumns {
		values, known := make([]float64, len(rows)), make([]bool, len(rows))
		for i := range rows {
			values[i], known[i] = column.value(&rows[i])
		}
		percentile := columnPercentile(values, known)
		if compare && column.relative {
			residual, all := make([]float64, len(rows)), make([]bool, len(rows))
			for _, team := range order {
				own := make([]float64, 0, len(members[team]))
				for _, at := range members[team] {
					own = append(own, values[at]) // 没有数据的按 0
				}
				mean := pySum(own) / float64(len(own))
				for _, at := range members[team] {
					residual[at], all[at] = values[at]-mean, true
				}
			}
			relative := columnPercentile(residual, all)
			for i := range percentile {
				percentile[i] = float64((1.0-eloRelative)*percentile[i]) + float64(eloRelative*relative[i])
			}
		}
		for i := range rows {
			weighted[i] = append(weighted[i], column.weight*percentile[i])
		}
	}
	out := make([]float64, len(rows))
	for i := range rows {
		out[i] = pySum(weighted[i])
	}
	return out
}

// fillParticipation 没有击杀参与率的，按 (击杀 + 助攻) / 全队击杀 反算；全队没有击杀就留空。
func fillParticipation(rows []LobbyPlayer, order []string, members map[string][]int) {
	for _, team := range order {
		total := 0.0
		for _, at := range members[team] {
			total += rows[at].Kills
		}
		if total <= 0 {
			continue
		}
		for _, at := range members[team] {
			if rows[at].Participation == nil {
				rate := math.Min(1.0, (rows[at].Kills+rows[at].Assists)/total)
				rows[at].Participation = &rate
			}
		}
	}
}

// columnPercentile 一列数据换成 0-1 的分位：越大越好，并列取平均，没有数据的按中间值。
func columnPercentile(values []float64, known []bool) []float64 {
	count := 0
	for _, ok := range known {
		if ok {
			count++
		}
	}
	out := make([]float64, len(values))
	for i := range values {
		if !known[i] || count < 2 {
			out[i] = eloNeutral
			continue
		}
		below, ties := 0, -1
		for j := range values {
			switch {
			case !known[j]:
			case values[j] < values[i]:
				below++
			case values[j] == values[i]:
				ties++
			}
		}
		out[i] = (float64(below) + 0.5*float64(ties)) / float64(count-1)
	}
	return out
}

// pySum 和 Python 3.12 以后的 sum() 一样带误差补偿：
// 队内对比要判断「差值是否相等」，求和方式不同会让并列变成不并列。
func pySum(values []float64) float64 {
	sum, lost := 0.0, 0.0
	for _, v := range values {
		next := sum + v
		if math.Abs(sum) >= math.Abs(v) {
			lost += (sum - next) + v
		} else {
			lost += (v - next) + sum
		}
		sum = next
	}
	if lost != 0 && !math.IsInf(lost, 0) && !math.IsNaN(lost) {
		return sum + lost
	}
	return sum
}

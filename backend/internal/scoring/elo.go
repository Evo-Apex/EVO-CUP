package scoring

import "math"

// ELO 计分（Evo Evaluator v6.0 的「名次分」简化版）。
//
// 参考实现：design/Evo_Evaluator_v6.0/code/elo_model.py，规则见
// design/Evo_Evaluator_v6.0/docs/Evo_Evaluator评分规则.md。
//
// 总公式：
//
//	ΔR = min(K × G, 700) × W × [ (1−λ) × (S − E) + λ × (P − E) ]
//
// 为什么本轮 λ = 0：当前库里只有「队伍级」成绩（match_results 的
// team / placement / kills），没有选手级的八列数据（击杀、击杀参与率、净伤害、
// 伤害、助攻、击倒、存活时间、救助），算不出个人的 P。名次分 S 是队伍级的量，
// 同一队三人相同，只靠它就能完整结算，且不会把「队伍强弱」在表现分里重复计一遍。
// 选手级数据接入后，把 λ 换成 EloLadderLambda（0.42）、P 按八列加权算出来即可，
// 公式与零和校正都不需要改。
const (
	// EloInitRating 是首次参赛的起评分：社区赛与 algsstats 都从 2400 起步。
	//
	// 绝对值不可跨系统比较（algsstats 按单局结算，把承伤与被击倒当负因子），
	// 能比的只有同一系统内的差值与排序。
	EloInitRating = 2400.0

	// EloScale 是量表：400 分差 = 10:1 期望（FIDE 8.1 / 2017 版 12.1）。
	EloScale = 400.0

	// K 三档（FIDE 8.3.3）：新选手 40 / 2400 以下 20 / 到过 2400 之后 10。
	//
	// K 的含义是「现有分数有多可信」：K=10 约需 70 盘完成一次评分翻新，
	// K=20 约 35 盘，K=40 约 18 盘。
	EloKNew = 40.0
	EloKMid = 20.0
	EloKTop = 10.0

	// EloNewGames 是「新选手」的对局门槛：生涯不足 30 局取 K=40。
	EloNewGames = 30

	// EloTopRating 是「到过 2400」的分界线，与 EloInitRating 同值但不是同一个概念：
	// 前者是 K 档的判定线，后者是首次参赛的起点。
	EloTopRating = 2400.0

	// EloKGamesCap 是 K × 一个结算周期对局数的上限，防止多厅合并结算时单次波动失控。
	EloKGamesCap = 700.0

	// EloLadderLambda 是规则 v6.0 的表现部分权重（名次部分 0.58）。
	//
	// 本轮 P 只有中性 0.5、λ 取 0，因此这个常量暂时不参与计算；
	// 保留它，是为了「选手级数据接入后按 λ=0.42 启用 P」这件事在代码里只有一处开关，
	// 而不是散落在调用方的字面量里。
	EloLadderLambda = 0.42

	// EloNeutralPerformance 是表现分位的中性值：选手级数据缺失时按 0.5 记。
	EloNeutralPerformance = 0.5

	// EloPlaceOnlyLambda 是本轮实际使用的表现权重：纯名次分。
	EloPlaceOnlyLambda = 0.0
)

// Expected 返回 A 对 B 的期望胜率（FIDE 2017 版 12.1 的近似公式）。
//
// 分差极大时 10^(Δ/400) 会溢出到 +Inf，1/(1+Inf) 自然落到 0；反向会下溢到 0，
// 1/(1+0) 落到 1。两端都不需要额外钳制，只有 NaN 输入会传染 NaN —— 调用方
// 必须保证分数是有限数（数据库列是 not null，读取时不会出现缺省）。
func Expected(ratingA, ratingB float64) float64 {
	return 1.0 / (1.0 + math.Pow(10, (ratingB-ratingA)/EloScale))
}

// ExpectedByTeam 按「队伍均分口径」算每支队的期望分位。
//
// E(i) = 1 / (1 + 10 ^ [(对手队均分 − 本队均分) / 400])，
// 「对手队均分」取其余各队均分的均值。同一队三人共用同一个 E：
// 名次是队伍级的量，E 若用个人分，队友的强弱会先改一次期望、
// 队内对比再补一次，同一个落差被处理两遍，幅度不可控。
//
// 不足 2 支队伍时返回 nil：没有对手就没有期望可言，调用方应当跳过结算。
func ExpectedByTeam(teamMeans []float64) []float64 {
	if len(teamMeans) < 2 {
		return nil
	}
	out := make([]float64, len(teamMeans))
	var total float64
	for _, mean := range teamMeans {
		total += mean
	}
	for i, mean := range teamMeans {
		others := (total - mean) / float64(len(teamMeans)-1)
		out[i] = Expected(mean, others)
	}
	return out
}

// PlacementScore 把平均排名换成名次分位：压过了多少支队伍。
//
// 第 1 名 = 1、末名 = 0，中间线性。多局大厅直接代入队伍平均排名；
// 本轮逐局结算，avgPlace 就是本局名次。
//
// 为什么用名次而不用原始分数：不需要基准值，换 Total / Average 口径结果不变，
// 极端数据只让自己排第一，不会压低别人的分位。
func PlacementScore(avgPlace float64, nTeams int) float64 {
	if nTeams < 2 {
		// 只有一支队时「压过谁」无从谈起：给中性值，与参考实现的退化分支一致。
		return EloNeutralPerformance
	}
	score := (float64(nTeams) - avgPlace) / float64(nTeams-1)
	switch {
	case score < 0:
		return 0
	case score > 1:
		return 1
	default:
		return score
	}
}

// KFactor 取 K 三档：生涯不足 30 局 40；到过 2400 或当前分 ≥ 2400 为 10；其余 20。
//
// 判 30 局用的是「本局开始前」的局数：K 描述的是现有分数有多可信，
// 本局还没打，新局数的可信度要等结算完之后成立。
//
// 规则文档要求「K 在赛事开始时定档、整场不变」，逐厅滚动会让步长在赛程中途
// 跳变、出现「谁先打完谁占便宜」。本轮没有赛事级 K 快照列，按当前分实时取档：
// 差异只出现在刚跨过 30 局 / 2400 的那一两局，方向始终是「K 单调变小」，
// 不会出现步长反向跳变；等赛事聚合结算（一次传 G>1）或加 K 快照列时再锁档。
func KFactor(games int, rating float64, everTop bool) float64 {
	if games < EloNewGames {
		return EloKNew
	}
	if everTop || rating >= EloTopRating {
		return EloKTop
	}
	return EloKMid
}

// Step 返回一次结算的步长 min(K × G, 700)。
//
// K 与 G 可能来自不同的行（K 按人、G 按结算周期），负数一律按 0 处理：
// 脏数据（历史 lobby_games = -1）不能把一步变成「反向加分」。
func Step(k float64, games int) float64 {
	step := k * float64(games)
	if step < 0 {
		return 0
	}
	if step > EloKGamesCap {
		return EloKGamesCap
	}
	return step
}

// Delta 计算一名选手本次结算的加减分。
//
//	k            本局开始前的 K 档（KFactor 的结果，传入前已定档）
//	games        本次结算覆盖的对局数（逐局结算为 1）
//	stageWeight  阶段权重 W（同一大厅全员相同，只放大波动幅度）
//	lambda       表现部分权重 λ（本轮 0，选手级数据接入后 0.42）
//	s / e / p    名次分 / 期望分 / 表现分，均为 0..1
//
// 不做四舍五入：零和是硬约束，ΔR 保留全精度，展示层再收敛小数位。
func Delta(k float64, games int, stageWeight, lambda, s, e, p float64) float64 {
	return Step(k, games) * stageWeight *
		((1-lambda)*(s-e) + lambda*(p-e))
}

// ZeroSum 把一组加减分投影成零和：残差按权重比例分摊，返回新切片。
//
// 为什么按比例而不按算术平均：各人 K × G × W 不同，减去同一个绝对量
// 等于对步长小的人罚得更重。按权重分摊等价于
//
//	shift = ΣΔR / Σ(K × G × W)
//	ΔR'   = ΔR − shift × (K × G × W)
//
// 权重里的 W 全员相同，约掉后就是 Σ(K × G)；这里保留 W 是为了与公式逐字对齐，
// 以后 W 若按人不同也不会算错。
//
// weights 与 deltas 长度不一致、或权重全为 0 时原样返回副本：
// 这是调用方的编码错误，静默改成「平均分」会把错算得更隐蔽。
func ZeroSum(deltas, weights []float64) []float64 {
	out := make([]float64, len(deltas))
	copy(out, deltas)
	if len(weights) != len(out) {
		return out
	}
	var residual, weightSum float64
	for i := range out {
		residual += out[i]
		if weights[i] > 0 {
			weightSum += weights[i]
		}
	}
	if weightSum <= 0 {
		return out
	}
	for i := range out {
		if weights[i] <= 0 {
			continue
		}
		out[i] -= residual * weights[i] / weightSum
	}
	return out
}

package scoring

import (
	"math"
	"testing"
)

// ELO 名次分的单元测试：全部打在纯函数上，不需要数据库。
//
// 为什么这些数字要一条条钉住：ELO 的每一条常数都是「赛场上的分差」，
// 期望公式错 0.01、名次分位错一档、K 档错一级，都会让整张榜慢慢漂移，
// 而且漂移是渐进的、不会报错，只能靠固定用例在改代码时当场发现。

// eloEpsilon 是浮点比较的容差：10^-9 远小于任何展示精度（0.01 分），
// 又能吸收 Pow 的末位误差。
const eloEpsilon = 1e-9

func eloNear(a, b float64) bool { return math.Abs(a-b) <= eloEpsilon }

func TestEloExpected(t *testing.T) {
	cases := []struct {
		name string
		a    float64
		b    float64
		want float64
	}{
		{"同分", 2400, 2400, 0.5},
		{"高 400 分", 2800, 2400, 10.0 / 11.0},
		{"低 400 分", 2400, 2800, 1.0 / 11.0},
		{"高 800 分", 3200, 2400, 100.0 / 101.0},
		// 极端分差：Pow 会到 1e10，结果贴近 0 但不等于 0 —— 只是极小概率，
		// 不人为截断成 0，否则「不可能赢」会变成「赢了也不加分」。
		{"分差极大", 2400, 6400, 1.0 / 10000000001.0},
	}
	for _, c := range cases {
		if got := Expected(c.a, c.b); !eloNear(got, c.want) {
			t.Fatalf("%s：Expected(%v,%v)=%v want %v", c.name, c.a, c.b, got, c.want)
		}
	}
	// 两两互补：A 对 B 的期望 + B 对 A 的期望 = 1。
	for _, diff := range []float64{0, 37.5, 120, 400, 913} {
		sum := Expected(2400+diff, 2400) + Expected(2400, 2400+diff)
		if !eloNear(sum, 1) {
			t.Fatalf("期望应互补：diff=%v sum=%v", diff, sum)
		}
	}
}

func TestEloPlacementScore(t *testing.T) {
	cases := []struct {
		name   string
		place  float64
		nTeams int
		want   float64
	}{
		{"第 1 名", 1, 20, 1},
		{"末名", 20, 20, 0},
		{"第 10 名", 10, 20, 10.0 / 19.0},
		{"平均排名", 10.5, 20, 9.5 / 19.0},
		{"单队", 1, 1, 0.5},
		{"零队", 1, 0, 0.5},
		// 脏数据不能把 S 推到 0..1 之外：S 一旦越界，整场的 ΣΔR 会立刻被
		// 零和投影强行拉回，损失会全部压到别人身上。
		{"名次小于 1", 0, 20, 1},
		{"名次大于队数", 25, 20, 0},
	}
	for _, c := range cases {
		if got := PlacementScore(c.place, c.nTeams); !eloNear(got, c.want) {
			t.Fatalf("%s：PlacementScore(%v,%v)=%v want %v", c.name, c.place, c.nTeams, got, c.want)
		}
	}
}

func TestEloKFactorTiers(t *testing.T) {
	cases := []struct {
		name    string
		games   int
		rating  float64
		everTop bool
		want    float64
	}{
		// 新选手优先：哪怕已经 2400，前 30 局仍然是 40。
		{"首局", 0, 2400, false, 40},
		{"29 局", 29, 3000, true, 40},
		{"30 局未到 2400", 30, 2399, false, 20},
		{"30 局刚好 2400", 30, 2400, false, 10},
		{"到过 2400 后回落", 40, 2100, true, 10},
		{"100 局仍在中段", 100, 1800, false, 20},
	}
	for _, c := range cases {
		if got := KFactor(c.games, c.rating, c.everTop); got != c.want {
			t.Fatalf("%s：KFactor(%d,%v,%v)=%v want %v", c.name, c.games, c.rating, c.everTop, got, c.want)
		}
	}
}

func TestEloStepCap(t *testing.T) {
	if got := Step(40, 1); got != 40 {
		t.Fatalf("单局步长应为 40，got %v", got)
	}
	// 多厅合并结算：K × G 不能超过 700。
	if got := Step(40, 18); got != 700 {
		t.Fatalf("K×G 应封顶 700，got %v", got)
	}
	if got := Step(40, 17); got != 680 {
		t.Fatalf("封顶前应保留 K×G，got %v", got)
	}
	// 脏数据不能让一步变成反向加分。
	if got := Step(20, -3); got != 0 {
		t.Fatalf("负局数应按 0 处理，got %v", got)
	}
	if got := Step(-20, 3); got != 0 {
		t.Fatalf("负 K 应按 0 处理，got %v", got)
	}
}

func TestEloDelta(t *testing.T) {
	// 纯名次分（本轮 λ=0）：K=40、一局、W=1、S=1、E=0.5 → +20。
	if got := Delta(40, 1, 1, EloPlaceOnlyLambda, 1, 0.5, EloNeutralPerformance); !eloNear(got, 20) {
		t.Fatalf("吃鸡对均分应 +20，got %v", got)
	}
	// 末名对均分：S=0、E=0.5 → −20。
	if got := Delta(40, 1, 1, EloPlaceOnlyLambda, 0, 0.5, EloNeutralPerformance); !eloNear(got, -20) {
		t.Fatalf("末名对均分应 −20，got %v", got)
	}
	// S、P 都等于 E 时结果为 0：两项都没偏离预期，不该凭空加分。
	if got := Delta(20, 1, 1.5, EloLadderLambda, 0.4, 0.4, 0.4); !eloNear(got, 0) {
		t.Fatalf("S=P=E 应为 0，got %v", got)
	}
	// λ=0.42 / P=1 / S=E=0.5：只有表现部分，0.42 × 20 × 0.5 = 4.2。
	if got := Delta(20, 1, 1, EloLadderLambda, 0.5, 0.5, 1); !eloNear(got, 4.2) {
		t.Fatalf("表现部分应按 λ(P−E) 计，got %v", got)
	}
	// 阶段权重 W 只放大幅度：同一组输入 W=1.5 应是 W=1 的 1.5 倍。
	base := Delta(40, 1, 1, EloPlaceOnlyLambda, 1, 0.5, EloNeutralPerformance)
	scaled := Delta(40, 1, 1.5, EloPlaceOnlyLambda, 1, 0.5, EloNeutralPerformance)
	if !eloNear(scaled, base*1.5) {
		t.Fatalf("W 应线性放大：base=%v scaled=%v", base, scaled)
	}
}

func TestEloExpectedByTeam(t *testing.T) {
	// 同分四队：每队 0.5，ΣE = 2 = 人数/2。
	levels := ExpectedByTeam([]float64{2400, 2400, 2400, 2400})
	if len(levels) != 4 {
		t.Fatalf("应返回 4 个期望，got %d", len(levels))
	}
	for i, got := range levels {
		if !eloNear(got, 0.5) {
			t.Fatalf("同分时第 %d 队期望应为 0.5，got %v", i, got)
		}
	}

	// 两队相差 400：高队 10/11、低队 1/11，两两互补。
	two := ExpectedByTeam([]float64{2800, 2400})
	if !eloNear(two[0], 10.0/11.0) || !eloNear(two[1], 1.0/11.0) {
		t.Fatalf("两队相差 400 的期望不对：%v", two)
	}
	// 高分的期望必须更高（排序意义，不是绝对值）。
	if two[0] <= two[1] {
		t.Fatalf("高分队期望应更高：%v", two)
	}

	// 不足两队：没有「其余各队」可算，返回 nil 由调用方跳过结算。
	if got := ExpectedByTeam([]float64{2400}); got != nil {
		t.Fatalf("单队应返回 nil，got %v", got)
	}
	if got := ExpectedByTeam(nil); got != nil {
		t.Fatalf("空输入应返回 nil，got %v", got)
	}
}

func TestEloZeroSumRemovesResidual(t *testing.T) {
	// 权重不同（K 不同）：残差必须按权重比例分摊，而不是平均扣。
	deltas := []float64{60, -20, -20}
	weights := []float64{60, 20, 20}
	out := ZeroSum(deltas, weights)
	var sum float64
	for _, v := range out {
		sum += v
	}
	if math.Abs(sum) > 1e-9 {
		t.Fatalf("零和残差应为 0，got %v", sum)
	}
	// 按比例分摊：每人被扣掉的量 / 权重必须相等（同一个 shift = ΣΔR/ΣW = 0.2）。
	// 减去同一个绝对量（平均扣）会得到 −26.67/−6.67/−6.67，对步长小的人明显更重。
	want := []float64{48, -24, -24}
	for i := range want {
		if !eloNear(out[i], want[i]) {
			t.Fatalf("第 %d 人应摊到 %v，got %v", i, want[i], out[i])
		}
		if !eloNear((deltas[i]-out[i])/weights[i], 0.2) {
			t.Fatalf("第 %d 人的 shift 不一致：%v", i, (deltas[i]-out[i])/weights[i])
		}
	}

	// 全部权重为 0：不能除零，也不能静默改成平均分。
	untouched := ZeroSum([]float64{1, 2}, []float64{0, 0})
	if untouched[0] != 1 || untouched[1] != 2 {
		t.Fatalf("零权重应原样返回：%v", untouched)
	}
	// 长度不一致是调用方错误：原样返回，避免把错算得更隐蔽。
	mismatch := ZeroSum([]float64{5, -5}, []float64{1})
	if mismatch[0] != 5 || mismatch[1] != -5 {
		t.Fatalf("长度不一致应原样返回：%v", mismatch)
	}
}

// TestEloLobbyIsZeroSum 复跑一场 4 队 × 3 人的完整结算：
// 总加分必须为 0，头部队伍加分、末位队伍减分，且全场的平均分不变。
func TestEloLobbyIsZeroSum(t *testing.T) {
	const teams = 4
	weights := make([]float64, 0, teams*3)
	deltas := make([]float64, 0, teams*3)
	for team := 0; team < teams; team++ {
		placement := team + 1
		level :=
			ExpectedByTeam([]float64{2400, 2400, 2400, 2400})[team]
		s := PlacementScore(float64(placement), teams)
		for player := 0; player < 3; player++ {
			// 三人同队同 K（都是新选手 40 分、1 局、W=1）。
			k := KFactor(0, 2400, false)
			deltas = append(deltas, Delta(k, 1, 1, EloPlaceOnlyLambda, s, level, EloNeutralPerformance))
			weights = append(weights, Step(k, 1)*1)
		}
	}
	// 校正前：ΣS = 6、ΣE = 6，理论上 ΣΔR 已经接近 0；这里断言校正确实把残差压到 0。
	corrected := ZeroSum(deltas, weights)
	var sum float64
	teamDelta := make([]float64, teams)
	for i, v := range corrected {
		sum += v
		teamDelta[i/3] += v
	}
	if math.Abs(sum) > 1e-9 {
		t.Fatalf("整场 ELO 应零和，got %v", sum)
	}
	if teamDelta[0] <= 0 || teamDelta[3] >= 0 {
		t.Fatalf("第 1 名应加分、末名应减分：%v", teamDelta)
	}
	// 平均分不变：2400 起评、零和 ⇒ 全场均值仍是 2400。
	if avg := 2400 + sum/float64(teams*3); !eloNear(avg, 2400) {
		t.Fatalf("零和后均值应不变，got %v", avg)
	}
}

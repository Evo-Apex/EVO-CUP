package service

import (
	"math"
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

// ELO 服务层的纯函数测试：结算资格矩阵、队伍均分口径、零和与展示取整。
//
// 为什么不起 Postgres：这里的每条规则（谁参与、均分怎么算、残差怎么摊）
// 都是纯函数，改一行规则几毫秒就能跑完整张矩阵；真正的落库写在
// settleElo 里，由录分接口的事务覆盖。

// eloTestPlayer 造一个主力快照。
func eloTestPlayer(userID string, rating float64, games int) *eloPlayer {
	return &eloPlayer{UserID: userID, Rating: rating, Games: games}
}

// eloTestTeam 造一支参赛队伍（placement 为本局名次）。
func eloTestTeam(teamID string, placement int, players ...*eloPlayer) *eloTeamEntry {
	return &eloTeamEntry{TeamID: teamID, Name: teamID, Tag: teamID, Placement: placement, Players: players}
}

// eloSumDelta 汇总一批加减分。
func eloSumDelta(payouts []*eloPayout) float64 {
	var total float64
	for _, payout := range payouts {
		total += payout.Delta
	}
	return total
}

func TestScoringModeNormalize(t *testing.T) {
	cases := []struct {
		raw  string
		want model.ScoringMode
	}{
		{"", model.ScoringModeALGS},
		{"  ", model.ScoringModeALGS},
		{"algs", model.ScoringModeALGS},
		{"ALGS", model.ScoringModeALGS},
		{" elo ", model.ScoringModeELO},
		{"Elo", model.ScoringModeELO},
	}
	for _, c := range cases {
		got, err := normalizeScoringMode(c.raw)
		if err != nil {
			t.Fatalf("%q 应通过：%v", c.raw, err)
		}
		if got != c.want {
			t.Fatalf("%q 应归一化为 %q，got %q", c.raw, c.want, got)
		}
	}

	if _, err := normalizeScoringMode("ladder"); err == nil {
		t.Fatal("未知计分模式应返回 400")
	} else {
		wantStatus(t, "计分模式", err, http.StatusBadRequest)
		if msg := AsAppError(err).Message; msg != "未知计分模式：ladder（可选 algs / elo）" {
			t.Fatalf("文案不对：%q", msg)
		}
	}
}

func TestScoringModeDefaultAndLabel(t *testing.T) {
	// 历史空值一律按 ALGS：迁移默认值与旧赛事都不能因为缺值被当成 ELO。
	if got := scoringModeOrDefault(""); got != model.ScoringModeALGS {
		t.Fatalf("空值应回落 ALGS，got %q", got)
	}
	if got := scoringModeOrDefault("bogus"); got != model.ScoringModeALGS {
		t.Fatalf("脏值应回落 ALGS，got %q", got)
	}
	if got := scoringModeOrDefault(model.ScoringModeELO); got != model.ScoringModeELO {
		t.Fatalf("ELO 应原样返回，got %q", got)
	}
	if got := model.ScoringModeELO.Label(); got != "ELO 名次分" {
		t.Fatalf("ELO 模式中文名不对：%q", got)
	}
	if got := model.ScoringModeALGS.Label(); got != "ALGS 积分" {
		t.Fatalf("ALGS 模式中文名不对：%q", got)
	}
}

func TestEloEligibleMember(t *testing.T) {
	// 结算资格矩阵：只有 captain / member 参与，sub 一律不结算。
	cases := []struct {
		role model.MemberRole
		want bool
	}{
		{model.MemberCaptain, true},
		{model.MemberMember, true},
		{model.MemberSub, false},
		{"", true}, // 历史空角色按普通队员处理（default:member）
	}
	for _, c := range cases {
		member := model.TeamMember{Role: c.role}
		if got := eloEligibleMember(member); got != c.want {
			t.Fatalf("role=%q 应返回 %v，got %v", c.role, c.want, got)
		}
	}
}

func TestEloMeanRating(t *testing.T) {
	players := []*eloPlayer{
		eloTestPlayer("u1", 2600, 40),
		eloTestPlayer("u2", 2400, 10),
		eloTestPlayer("u3", 2200, 5),
	}
	if got := eloMeanRating(players); !eloNearFloat(got, 2400) {
		t.Fatalf("三人均分应为 2400，got %v", got)
	}
	// 空队伍不参与结算，均分只作为「不可能被调用」的兜底。
	if got := eloMeanRating(nil); got != 0 {
		t.Fatalf("空队伍应返回 0，got %v", got)
	}
}

func TestPlanEloNeedsTwoTeams(t *testing.T) {
	if got := planElo(nil, 1); got != nil {
		t.Fatalf("空输入应返回 nil，got %v", got)
	}
	one := []*eloTeamEntry{eloTestTeam("A", 1, eloTestPlayer("u1", 2400, 0))}
	if got := planElo(one, 1); got != nil {
		t.Fatalf("单队应返回 nil（没有对手），got %v", got)
	}
	// 三支队伍里只有一支有主力：能结算的仍不足两队，不能按「一队打自己」硬算。
	subsOnly := []*eloTeamEntry{
		eloTestTeam("A", 1, eloTestPlayer("u1", 2400, 0)),
		eloTestTeam("B", 2),
		eloTestTeam("C", 3),
	}
	if got := planElo(subsOnly, 1); got != nil {
		t.Fatalf("只有一支有主力时应返回 nil，got %v", got)
	}
}

func TestPlanEloFourTeamsZeroSum(t *testing.T) {
	teams := make([]*eloTeamEntry, 0, 4)
	for team := 0; team < 4; team++ {
		placement := team + 1
		players := make([]*eloPlayer, 0, 3)
		for player := 0; player < 3; player++ {
			players = append(players, eloTestPlayer("u", 2400, 0))
		}
		teams = append(teams, &eloTeamEntry{
			TeamID:    string(rune('A' + team)),
			Placement: placement,
			Players:   players,
		})
	}
	payouts := planElo(teams, 1)
	if len(payouts) != 12 {
		t.Fatalf("4 队 × 3 人应结算 12 人，got %d", len(payouts))
	}
	if sum := eloSumDelta(payouts); math.Abs(sum) > 1e-9 {
		t.Fatalf("整场应零和，got %v", sum)
	}

	// 同队三人共用 S 与 E：名次是队伍级的量，队内差别只从表现分进入（本轮 λ=0）。
	for team := 0; team < 4; team++ {
		base := team * 3
		s := payouts[base].PlacementScore
		e := payouts[base].ExpectedScore
		for player := 1; player < 3; player++ {
			if payouts[base+player].PlacementScore != s {
				t.Fatalf("同队 S 应相同：%v", payouts[base+player].PlacementScore)
			}
			if payouts[base+player].ExpectedScore != e {
				t.Fatalf("同队 E 应相同：%v", payouts[base+player].ExpectedScore)
			}
		}
		if !eloNearFloat(s, (4.0-float64(team+1))/3.0) {
			t.Fatalf("第 %d 名 S 不对：%v", team+1, s)
		}
		if !eloNearFloat(e, 0.5) {
			t.Fatalf("全员 2400 时 E 应为 0.5：%v", e)
		}
	}
	// 全同分：第 1 名 +20、末名 −20（K=40、G=1、W=1、S−E = ±0.5）。
	if !eloNearFloat(payouts[0].Delta, 20) {
		t.Fatalf("第 1 名应 +20，got %v", payouts[0].Delta)
	}
	if !eloNearFloat(payouts[9].Delta, -20) {
		t.Fatalf("末名应 −20，got %v", payouts[9].Delta)
	}
	// 表现分本轮固定中性，λ=0 不进公式，但要原样落库。
	for _, payout := range payouts {
		if payout.PerformanceScore != scoring.EloNeutralPerformance {
			t.Fatalf("表现分应记中性 0.5，got %v", payout.PerformanceScore)
		}
	}
}

func TestPlanEloUsesTeamMeanExpected(t *testing.T) {
	// A 队均分 2533（2800 + 2400 + 2400），B 队均分 2400：
	// 期望按「队伍均分」算，A 队三人共用一个 E > 0.5，B 队共用一个 E < 0.5。
	teams := []*eloTeamEntry{
		eloTestTeam("A", 1,
			eloTestPlayer("a1", 2800, 40),
			eloTestPlayer("a2", 2400, 40),
			eloTestPlayer("a3", 2400, 40)),
		eloTestTeam("B", 2,
			eloTestPlayer("b1", 2400, 40),
			eloTestPlayer("b2", 2400, 40),
			eloTestPlayer("b3", 2400, 40)),
	}
	payouts := planElo(teams, 1)
	if len(payouts) != 6 {
		t.Fatalf("应结算 6 人，got %d", len(payouts))
	}
	aE, bE := payouts[0].ExpectedScore, payouts[3].ExpectedScore
	if aE <= 0.5 || bE >= 0.5 {
		t.Fatalf("高分队 E 应更高：A=%v B=%v", aE, bE)
	}
	if !eloNearFloat(aE+bE, 1) {
		t.Fatalf("两队期望应互补：%v + %v", aE, bE)
	}
	// E 用的是队均分：A 队三人的 E 与 K 档都相同，个人分不直接进 E。
	for i := 1; i < 3; i++ {
		if payouts[i].ExpectedScore != aE {
			t.Fatalf("同队 E 应相同：%v", payouts[i].ExpectedScore)
		}
	}
	if sum := eloSumDelta(payouts); math.Abs(sum) > 1e-9 {
		t.Fatalf("整场应零和，got %v", sum)
	}
}

func TestPlanEloZeroSumAcrossK(t *testing.T) {
	// A 队三名老将 K=20，B 队三名新人 K=40：步长不同，残差必须按权重摊。
	teams := []*eloTeamEntry{
		eloTestTeam("A", 1,
			eloTestPlayer("a1", 2300, 100),
			eloTestPlayer("a2", 2300, 100),
			eloTestPlayer("a3", 2300, 100)),
		eloTestTeam("B", 2,
			eloTestPlayer("b1", 2300, 0),
			eloTestPlayer("b2", 2300, 0),
			eloTestPlayer("b3", 2300, 0)),
	}
	payouts := planElo(teams, 1)
	if sum := eloSumDelta(payouts); math.Abs(sum) > 1e-9 {
		t.Fatalf("步长不同时仍应零和，got %v", sum)
	}
	if payouts[0].KFactor != scoring.EloKMid || payouts[3].KFactor != scoring.EloKNew {
		t.Fatalf("K 档不对：%v / %v", payouts[0].KFactor, payouts[3].KFactor)
	}
	// 校正是「按权重摊」而不是「平均扣」：第 1 名仍必须加、末名仍必须减。
	var aTotal, bTotal float64
	for i := 0; i < 3; i++ {
		aTotal += payouts[i].Delta
		bTotal += payouts[i+3].Delta
	}
	if aTotal <= 0 || bTotal >= 0 {
		t.Fatalf("第 1 名应加分、末名应减分：A=%v B=%v", aTotal, bTotal)
	}
}

func TestPlanEloSubOnlyTeamKeepsPlacementDenominator(t *testing.T) {
	// 三支队伍，其中 C 队只有替补（没有主力）：C 不结算、但名次仍然占一个位置，
	// 所以第 1 名 S = (3−1)/(3−1) = 1，而不是按「两支能结算的队」算成 1。
	teams := []*eloTeamEntry{
		eloTestTeam("A", 1, eloTestPlayer("a1", 2400, 0)),
		eloTestTeam("B", 2, eloTestPlayer("b1", 2400, 0)),
		eloTestTeam("C", 3),
	}
	payouts := planElo(teams, 1)
	if len(payouts) != 2 {
		t.Fatalf("只有两支有主力的队参与结算，got %d", len(payouts))
	}
	if !eloNearFloat(payouts[0].PlacementScore, 1) {
		t.Fatalf("第 1 名 S 应为 1，got %v", payouts[0].PlacementScore)
	}
	if !eloNearFloat(payouts[1].PlacementScore, 0.5) {
		t.Fatalf("第 2 名 S 应为 0.5，got %v", payouts[1].PlacementScore)
	}
	if sum := eloSumDelta(payouts); math.Abs(sum) > 1e-9 {
		t.Fatalf("整场应零和，got %v", sum)
	}
}

func TestRoundEloKeepsTwoDecimals(t *testing.T) {
	cases := []struct {
		in   float64
		want float64
	}{
		{2400, 2400},
		{2431.2399999998, 2431.24},
		{2387.655, 2387.66},
		{2387.6549, 2387.65},
	}
	for _, c := range cases {
		if got := roundElo(c.in); got != c.want {
			t.Fatalf("roundElo(%v)=%v want %v", c.in, got, c.want)
		}
	}
}

func TestEloStageWeightIsNeutral(t *testing.T) {
	// 没有「赛段」字段：一律 1.00，不能按组别（水平分层）去猜。
	if got := eloStageWeightFor(nil); got != 1 {
		t.Fatalf("缺省阶段权重应为 1，got %v", got)
	}
	if got := eloStageWeightFor(&model.Tournament{Division: model.DivisionElite}); got != 1 {
		t.Fatalf("精英组不是赛段，权重仍应为 1，got %v", got)
	}
}

// eloNearFloat 是服务层测试的浮点比较容差。
func eloNearFloat(a, b float64) bool { return math.Abs(a-b) <= 1e-9 }

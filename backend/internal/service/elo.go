package service

import (
	"errors"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ELO 计分模式（Evo Evaluator v6.0 简化版）的服务层实现。
//
// 规则文档：design/Evo_Evaluator_v6.0/docs/Evo_Evaluator评分规则.md
// 纯计算在 internal/scoring/elo.go：这里只负责「从库里取谁参与、算完怎么写回」。
//
// 本轮的数据限制：只有队伍级成绩（match_results 的 team / placement / kills），
// 没有选手级八列数据，因此只结算名次分（λ=0），表现分 P 记 0.5 中性并原样落库，
// 方便以后把 P 换成真实值重算历史；选手级数据接入后按 λ=0.42 启用 P，
// 公式与零和校正都不需要改。
const (
	// eloGamesPerSettlement 是单次结算覆盖的对局数 G。
	//
	// 本系统逐局录分，每次结算就是一局，因此 G = 1、K×G 远达不到 700 的上限；
	// 以后做「大厅合并结算」（一次 6~10 局）时，这里换成实际局数即可。
	eloGamesPerSettlement = 1

	// eloStageWeight 是阶段权重 W。规则表的 1.00~1.50 按赛段递增，
	// 但赛事模型里还没有「赛段」字段（常规赛 / 半决赛 / 决赛），
	// 未知赛段一律按常规赛 1.00：W 只放大幅度、不影响零和与排序，
	// 猜一个 1.4 反而会让常规赛的波动凭空放大。
	eloStageWeight = 1.0

	// eloRatingDecimals 是榜单展示的小数位。
	//
	// 只影响展示：库里的 elo_rating 保留全精度，否则每次都四舍五入会把
	// 零和残差一点点吃掉，几百局之后全场均值就偏离 2400 了。
	eloRatingDecimals = 2
)

// eloApplies 判断这场赛事是否参与 ELO 结算。
//
// ELO 归位之后恒为 true：个人 Elo 不是「可选的赛事计分模式」，
// 任何赛事录分都会结算（见 settleElo）；这里只排除「没加载到赛事」。
//
// 为什么单独留一个函数而不是直接写 `t != nil`：这是「结算与模式无关」
// 这条产品口径的唯一判定点，单测可以直接钉住它，避免以后有人
// 顺手把 scoring_mode 的判断塞回来。
func eloApplies(t *model.Tournament) bool {
	return t != nil
}

// playerEloSnapshot 取选手卡片 / 积分中心展示用的 Elo 读数。
//
// 0 分回落到起评分 2400：手工 SQL 迁过数据的用户会以 0 分入榜，
// 直接展示成「0 分」比显示「暂无」更容易被误读成真实战绩；
// 局数保持原样（0 局时前端显示「暂无」），由前端决定「没数据」的样子。
// 评分收敛到两位小数：与 ELO 榜同一口径，卡片与榜单不能差一个尾数。
func playerEloSnapshot(user *model.User) (float64, int) {
	if user == nil {
		return roundElo(scoring.EloInitRating), 0
	}
	rating := user.EloRating
	if rating <= 0 {
		rating = scoring.EloInitRating
	}
	return roundElo(rating), user.EloGames
}

// eloStageWeightFor 返回该赛事的阶段权重 W。
//
// 赛事级 W 需要一个「赛段」字段（常规赛 / 赛区决赛 / 全球总决赛）；
// 没有这个字段时一律 1.00，绝不按 division（水平分组）去猜 ——
// 组别是「谁跟谁打」，赛段是「这一场有多重要」，两件事不能互相替代。
func eloStageWeightFor(_ *model.Tournament) float64 { return eloStageWeight }

// eloPlayer 是一名参与结算的上场队员（赛前快照）。
type eloPlayer struct {
	UserID  string
	Rating  float64
	Games   int
	EverTop bool
}

// eloTeamEntry 是一支队伍的结算输入：本局名次 + 参与结算的主力。
type eloTeamEntry struct {
	TeamID    string
	Name      string
	Tag       string
	Placement int
	Players   []*eloPlayer
}

// eloPayout 是一名选手的结算结果（写库前的纯数据）。
type eloPayout struct {
	UserID           string
	TeamID           string
	RatingBefore     float64
	Delta            float64
	PlacementScore   float64
	ExpectedScore    float64
	PerformanceScore float64
	KFactor          float64
	StageWeight      float64
	EverTop          bool
}

// eloMeanRating 是队伍均分口径：参与结算主力的赛前分算术平均。
//
// 与「赛前分组」用的 R_team 同一个口径，但这里只服务于期望 E：
// 名次是队伍级的量，E 若用个人分，队友的强弱会先改一次期望、
// 队内对比再补一次，同一个落差被处理两遍，幅度不可控。
// 队内差别全部只从表现分 P 进入（本轮 λ=0，即完全不计）。
func eloMeanRating(players []*eloPlayer) float64 {
	if len(players) == 0 {
		return 0
	}
	var total float64
	for _, player := range players {
		total += player.Rating
	}
	return total / float64(len(players))
}

// planElo 纯函数：给定本局参赛队伍（含赛前分）与阶段权重，算出每名选手的加减分。
//
// 结算单位是一局：
//  1. 名次分 S：队伍级，同队三人相同（scoring.PlacementScore）；
//  2. 期望 E：本队均分对「其余各队均分」（scoring.ExpectedByTeam）；
//  3. 表现 P：本轮只有队伍级数据，记 0.5 中性（λ=0，不进公式）；
//  4. ΔR = min(K×G,700) × W × [(1−λ)(S−E) + λ(P−E)]；
//  5. 零和投影：按 K×G×W 比例分摊残差，ΣΔR = 0。
//
// 名次按「本局实际录入的队数」计：只录了 8 支队的一局，S 就按 8 队折算，
// 否则第 1 名只能拿到 (8−1)/(20−1) ≈ 0.37，全场没人涨分。
//
// 不足两支有主力的队伍时返回 nil：没有对手就算不出期望，这一局不结算。
func planElo(teams []*eloTeamEntry, stageWeight float64) []*eloPayout {
	settled := make([]*eloTeamEntry, 0, len(teams))
	means := make([]float64, 0, len(teams))
	for _, team := range teams {
		if team == nil || len(team.Players) == 0 {
			continue
		}
		settled = append(settled, team)
		means = append(means, eloMeanRating(team.Players))
	}
	if len(settled) < 2 {
		return nil
	}
	expected := scoring.ExpectedByTeam(means)
	if len(expected) != len(settled) {
		return nil
	}

	// S 用「本局全部录入队伍」作分母：没有主力、无法结算的队伍也占了一个名次，
	// 它对别人是「被压过的一支队」，不能因为它自己没分就把别人的 S 抬高。
	nTeams := len(teams)
	// 每队最多 3 名主力（本产品所有模式都是 3 人小队），先按上限预分配。
	payouts := make([]*eloPayout, 0, len(settled)*3)
	weights := make([]float64, 0, cap(payouts))
	performance := scoring.EloNeutralPerformance
	for i, team := range settled {
		s := scoring.PlacementScore(float64(team.Placement), nTeams)
		for _, player := range team.Players {
			k := scoring.KFactor(player.Games, player.Rating, player.EverTop)
			delta := scoring.Delta(k, eloGamesPerSettlement, stageWeight,
				scoring.EloPlaceOnlyLambda, s, expected[i], performance)
			payouts = append(payouts, &eloPayout{
				UserID:           player.UserID,
				TeamID:           team.TeamID,
				RatingBefore:     player.Rating,
				Delta:            delta,
				PlacementScore:   s,
				ExpectedScore:    expected[i],
				PerformanceScore: performance,
				KFactor:          k,
				StageWeight:      stageWeight,
				EverTop:          player.EverTop,
			})
			// 权重与公式里的步长严格同源：K×G×W 用 scoring.Step 取封顶后的 K×G，
			// 与 ΔR 的乘数是同一个数，投影才不会对「被封顶的人」多摊残差。
			weights = append(weights, scoring.Step(k, eloGamesPerSettlement)*stageWeight)
		}
	}

	deltas := make([]float64, len(payouts))
	for i := range payouts {
		deltas[i] = payouts[i].Delta
	}
	corrected := scoring.ZeroSum(deltas, weights)
	for i := range payouts {
		payouts[i].Delta = corrected[i]
	}
	return payouts
}

// loadEloTeams 读取本局参与结算的队伍与上场队员。
//
// 只认 status=confirmed 的报名：候补 / 待审 / 退赛的队伍没有参赛资格，
// 哪怕误录了成绩也不能让他们的分数动。
//
// 谁上场以裁判录分时记的传奇为准（2026-12-15 维护者定的）：战队不限人数，
// 报名阵容 3～4 人，这一局到底是哪 3 个人打的只有传奇记录说得清。
// 没记传奇的队这局不结算个人 ELO，但仍占一个名次（见 planElo）。
// 传奇和成绩在同一个事务里先写入（见 SubmitResults），这里读得到。
func (s *Service) loadEloTeams(tx *gorm.DB, tournamentID, matchID string, results []model.MatchResult) ([]*eloTeamEntry, error) {
	teamIDs := make([]string, 0, len(results))
	seen := make(map[string]bool, len(results))
	for _, result := range results {
		if result.TeamID == "" || seen[result.TeamID] {
			continue
		}
		seen[result.TeamID] = true
		teamIDs = append(teamIDs, result.TeamID)
	}
	if len(teamIDs) == 0 {
		return nil, nil
	}

	var regs []model.Registration
	if err := tx.Preload("Team").
		Where("tournament_id = ? AND status = ? AND team_id IN ?", tournamentID, model.RegConfirmed, teamIDs).
		Find(&regs).Error; err != nil {
		return nil, err
	}

	var picks []model.MatchLegendPick
	if err := tx.Where("match_id = ? AND team_id IN ?", matchID, teamIDs).
		Order("team_id, user_id").Find(&picks).Error; err != nil {
		return nil, err
	}
	playerIDs := make(map[string][]string, len(teamIDs))
	userIDs := make([]string, 0, len(picks))
	for _, pick := range picks {
		playerIDs[pick.TeamID] = append(playerIDs[pick.TeamID], pick.UserID)
		userIDs = append(userIDs, pick.UserID)
	}
	users := make(map[string]*model.User, len(userIDs))
	if len(userIDs) > 0 {
		var rows []model.User
		if err := tx.Where("id IN ?", userIDs).Find(&rows).Error; err != nil {
			return nil, err
		}
		for i := range rows {
			users[rows[i].ID] = &rows[i]
		}
	}

	// 顺序跟 results 走：零和投影与并列的处理都按这个顺序落库，
	// 同一份成绩重复录入必须得到同一批数字，不能因为 map 迭代顺序而抖动。
	byTeam := make(map[string]*eloTeamEntry, len(results))
	teams := make([]*eloTeamEntry, 0, len(results))
	for _, result := range results {
		if seen[result.TeamID] && byTeam[result.TeamID] == nil {
			entry := &eloTeamEntry{TeamID: result.TeamID, Placement: result.Placement}
			byTeam[result.TeamID] = entry
			teams = append(teams, entry)
		}
	}

	for i := range regs {
		reg := &regs[i]
		entry, ok := byTeam[reg.TeamID]
		if !ok {
			continue
		}
		if reg.Team == nil {
			continue
		}
		entry.Name = reg.Team.Name
		entry.Tag = reg.Team.Tag
		for _, userID := range playerIDs[reg.TeamID] {
			account := users[userID]
			if account == nil {
				continue
			}
			// 用户的 EloRating 列是 not null;default:2400，读取时不会出现缺省；
			// 这里仍把 0 也当成「未初始化」，回落到 2400 —— 手工 SQL 迁过数据的用户
			// 会以 0 分入榜，0 分打满全场会把 S/E 的落差放大到不可用。
			rating := account.EloRating
			if rating <= 0 {
				rating = scoring.EloInitRating
			}
			entry.Players = append(entry.Players, &eloPlayer{
				UserID:  account.ID,
				Rating:  rating,
				Games:   account.EloGames,
				EverTop: account.EloEverTop,
			})
		}
	}
	return teams, nil
}

// settleEloHook 是录分事务里唯一的挂钩点（见 match.go 的 SubmitResults）。
//
// 保留这一层命名而不是让 match.go 直接调 settleElo：录分路径上的钩子要一眼能搜到，
// 以后加「结算后广播 ELO 榜」之类的事也挂在这里，不必再动 match.go。
func (s *Service) settleEloHook(tx *gorm.DB, t *model.Tournament, match *model.Match, results []model.MatchResult) error {
	return s.settleElo(tx, t, match, results)
}

// settleElo 在录分的同一个事务里结算一局 ELO。
//
// ELO 归位后与赛事的 scoring_mode 无关：任何赛事录分都会结算个人 Elo。
// 赛事页展示什么榜（ALGS 积分 / 选手水平）不再决定「要不要结算」，
// 只决定「给观众看哪个视角」—— 不再有「切模式才开始结算」这层开关。
//
// 调用点在 SubmitResults 的事务内：整场回滚时这里写下的 users.elo_rating /
// users.elo_games 与 elo_history 必须一起回滚，不能出现「成绩回滚了、分没回滚」。
//
// 同一局重录（裁判改判 / 判负置零）时先回滚上一次结算再重算：
// SubmitResults 本来就是「整局删除 + 批量插入」，不回滚等于重录一次加一次分。
func (s *Service) settleElo(tx *gorm.DB, t *model.Tournament, match *model.Match, results []model.MatchResult) error {
	if !eloApplies(t) || match == nil {
		return nil
	}
	if err := revertEloForMatch(tx, match.ID); err != nil {
		return err
	}

	teams, err := s.loadEloTeams(tx, t.ID, match.ID, results)
	if err != nil {
		return err
	}
	payouts := planElo(teams, eloStageWeightFor(t))
	if len(payouts) == 0 {
		return nil
	}

	now := time.Now().UTC()
	for _, payout := range payouts {
		after := payout.RatingBefore + payout.Delta
		// 「到过 2400」是单调的：到达过就永远按 10 档 K 结算，回落也不恢复大 K，
		// 否则选手可以在 2400 上下反复横跳、每次下来都重置成大 K 再冲一次。
		everTop := payout.EverTop || payout.RatingBefore >= scoring.EloTopRating || after >= scoring.EloTopRating
		if err := tx.Model(&model.User{}).Where("id = ?", payout.UserID).Updates(map[string]any{
			"elo_rating": after,
			// 局数用表达式自增：同一场赛事的多人并发结算不会把计数写成同一个值；
			// 分数本身仍是「事务内读 → 算 → 写」，裁判是顺序录分的，不做乐观锁。
			"elo_games":    gorm.Expr("elo_games + ?", eloGamesPerSettlement),
			"elo_ever_top": everTop,
		}).Error; err != nil {
			return err
		}
		history := &model.EloHistory{
			ID:               uuid.NewString(),
			UserID:           payout.UserID,
			TournamentID:     t.ID,
			MatchID:          match.ID,
			RatingBefore:     payout.RatingBefore,
			RatingAfter:      after,
			Delta:            payout.Delta,
			PlacementScore:   payout.PlacementScore,
			ExpectedScore:    payout.ExpectedScore,
			PerformanceScore: payout.PerformanceScore,
			KFactor:          payout.KFactor,
			StageWeight:      payout.StageWeight,
			CreatedAt:        now,
		}
		if err := tx.Create(history).Error; err != nil {
			return err
		}
	}
	return nil
}

// ResettleEloForMatch 按库里现有的成绩重算某一局的 ELO。
//
// 供「绕过录分入口」的写路径使用：删除战队（admin.go）/ 解散战队（team_apply.go）
// 会直接删掉某几支队的成绩，名次分布已经变了 —— 只回滚自己会留下
// 「名次少了人、别人还按旧名次在算」的错账，必须按剩下的队伍整局重算。
//
// 必须在调用方的事务里调用（传进来的 tx）：删成绩与重算必须同一笔事务。
// 赛事不存在 / 单局已删都按「无事可做」返回 nil，不打断删除流程 ——
// ELO 归位后不再有「非 elo 模式跳过」这条分支，任何赛事都整局重算。
func (s *Service) ResettleEloForMatch(tx *gorm.DB, matchID string) error {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" {
		return nil
	}
	var match model.Match
	if err := tx.First(&match, "id = ?", matchID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	var t model.Tournament
	if err := tx.First(&t, "id = ?", match.TournamentID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	var results []model.MatchResult
	if err := tx.Where("match_id = ?", match.ID).Find(&results).Error; err != nil {
		return err
	}
	return s.settleElo(tx, &t, &match, results)
}

// revertEloForMatch 回滚某一局已经写下的 ELO 结算。
//
// 只回滚「这一局」：match_id 为空的历史行是「按大厅合并结算」的旧数据，
// 通配删除会把它们一并抹掉 —— 因此 match_id 为空时直接返回，一条都不删。
//
// elo_games 只减 1：本系统一次结算就是一局（eloGamesPerSettlement = 1），
// 局数不会减成负数；elo_ever_top 不回滚 —— 「到过 2400」是事实，不是可撤销的状态。
func revertEloForMatch(tx *gorm.DB, matchID string) error {
	if strings.TrimSpace(matchID) == "" {
		return nil
	}
	var rows []model.EloHistory
	if err := tx.Where("match_id = ?", matchID).
		Order("created_at DESC").Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	for i := range rows {
		row := &rows[i]
		// 逆序回滚：同一局理论上每人只有一行，若能出现多行（历史脏数据），
		// 从最后一行往回退才能落到该局开始前的分数。
		if err := tx.Model(&model.User{}).Where("id = ?", row.UserID).Updates(map[string]any{
			"elo_rating": row.RatingBefore,
			"elo_games":  gorm.Expr("GREATEST(elo_games - ?, 0)", eloGamesPerSettlement),
		}).Error; err != nil {
			return err
		}
	}
	return tx.Where("match_id = ?", matchID).Delete(&model.EloHistory{}).Error
}

// EloStandingPlayer 是 ELO 榜里的一个主力选手。
type EloStandingPlayer struct {
	UserID   string  `json:"userId"`
	Username string  `json:"username"`
	Nickname string  `json:"nickname"`
	Rating   float64 `json:"rating"`
}

// EloStandingRow 是 ELO 榜的一行（一支战队）。
//
// AvgRating 是队内主力的平均 elo，也是排序口径：名次分是队伍级的量，
// 榜单按队伍展示，与赛事积分榜的粒度一致（个人榜等选手级数据接入后再出）。
type EloStandingRow struct {
	TeamID    string              `json:"teamId"`
	TeamName  string              `json:"teamName"`
	TeamTag   string              `json:"teamTag"`
	AvgRating float64             `json:"avgRating"`
	Players   []EloStandingPlayer `json:"players"`
}

// roundElo 收敛展示小数位。
func roundElo(value float64) float64 {
	scale := math.Pow(10, eloRatingDecimals)
	return math.Round(value*scale) / scale
}

// EloStandings 返回某场赛事的「选手水平」榜：报名阵容（上场队员）的平均 elo，按 avgRating 降序。
//
// 只统计 confirmed 报名、报名时选的上场队员：战队不限人数（2026-12-15 起），
// 把没报这场的队员算进队均分会把「谁强」这个问题答成「谁的板凳分高」。
// 旧报名的阵容没存账号 ID（那时一队最多 4 人），回落到整队现任队员。
//
// 没有上场队员的队伍不上榜：0 分或空阵容排在榜尾没有意义，
// 前端按 teamId 找不到行时自然跳过，好过给一行 0 分让人误解。
//
// 不再按赛事模式拒绝：ELO 不再是「这门赛事开没开」的开关（见 eloApplies），
// 任何赛事都能读这张榜；空榜只表示「还没录分 / 没有主力」，不是「模式不对」。
func (s *Service) EloStandings(tournamentID string) ([]*EloStandingRow, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	if !eloApplies(t) {
		return []*EloStandingRow{}, nil
	}
	var regs []model.Registration
	if err := s.DB.Preload("Team").Preload("Team.Members.User").
		Where("tournament_id = ? AND status = ?", t.ID, model.RegConfirmed).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	rows := make([]*EloStandingRow, 0, len(regs))
	for i := range regs {
		team := regs[i].Team
		if team == nil {
			continue
		}
		row := &EloStandingRow{TeamID: team.ID, TeamName: team.Name, TeamTag: team.Tag}
		var chosen map[string]bool
		if ids := registrationPlayerIDs(&regs[i]); ids != nil {
			chosen = make(map[string]bool, len(ids))
			for _, id := range ids {
				chosen[id] = true
			}
		}
		var total float64
		for _, member := range team.Members {
			if member.User == nil || (chosen != nil && !chosen[member.UserID]) {
				continue
			}
			rating := member.User.EloRating
			if rating <= 0 {
				rating = scoring.EloInitRating
			}
			total += rating
			row.Players = append(row.Players, EloStandingPlayer{
				UserID:   member.User.ID,
				Username: member.User.Username,
				Nickname: member.User.Nickname,
				Rating:   roundElo(rating),
			})
		}
		if len(row.Players) == 0 {
			continue
		}
		row.AvgRating = roundElo(total / float64(len(row.Players)))
		sort.SliceStable(row.Players, func(a, b int) bool {
			if row.Players[a].Rating != row.Players[b].Rating {
				return row.Players[a].Rating > row.Players[b].Rating
			}
			return row.Players[a].Username < row.Players[b].Username
		})
		rows = append(rows, row)
	}
	// 同分时按队名、再按队伍 ID：榜单每次刷新顺序必须一致，
	// 否则前端做「名次变化高亮」时会误报。
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].AvgRating != rows[j].AvgRating {
			return rows[i].AvgRating > rows[j].AvgRating
		}
		if rows[i].TeamName != rows[j].TeamName {
			return rows[i].TeamName < rows[j].TeamName
		}
		return rows[i].TeamID < rows[j].TeamID
	})
	return rows, nil
}

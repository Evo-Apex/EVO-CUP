package service

import (
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 波 P20 · 用户成绩管理：把「一个玩家的成绩」从逐场翻 MatchResult 的活里捞出来，
// 一页看完谁打得好。口径：一个玩家的成绩 = 他所在战队在范围内（全部赛事或选中
// 赛事）的全部 MatchResult 聚合——成绩表是队级的（placement/kills/points），
// 人通过 TeamMember 挂到队上。没队 / 队没打比赛 → 场次 0 仍然列出，
// 看得见谁还没打上。ELO 直接读 User 上的当前值（elo_replay 重算写回）。

// AdminPlayerStatRow 是一个玩家在成绩域的一行聚合。
type AdminPlayerStatRow struct {
	UserID        string     `json:"userId"`
	Username      string     `json:"username"`
	Nickname      string     `json:"nickname"`
	TeamID        string     `json:"teamId"`
	TeamName      string     `json:"teamName"`
	TeamTag       string     `json:"teamTag"`
	Matches       int        `json:"matches"`
	Kills         int        `json:"kills"`
	Points        int        `json:"points"`
	BestPlacement int        `json:"bestPlacement"`
	Elo           float64    `json:"elo"`
	EloGames      int        `json:"eloGames"`
	LastPlayedAt  *time.Time `json:"lastPlayedAt"`
}

// AdminPlayerStatsSummary 是成绩域数据栏的汇总口径（全范围，不随分页变）。
type AdminPlayerStatsSummary struct {
	Players int     `json:"players"`
	Matches int     `json:"matches"`
	Kills   int     `json:"kills"`
	Points  int     `json:"points"`
	AvgElo  float64 `json:"avgElo"`
}

type AdminPlayerStatsResponse struct {
	Items   []AdminPlayerStatRow    `json:"items"`
	Total   int                     `json:"total"`
	Summary AdminPlayerStatsSummary `json:"summary"`
}

// teamAgg 是一支队在成绩范围内的队级聚合。
type teamAgg struct {
	matches int
	kills   int
	points  int
	best    int
	last    *time.Time
}

// AdminPlayerStats 聚合玩家成绩。tournamentID 为空 = 全部赛事；q 匹配
// 用户名 / 昵称 / 队名 / 缩写；排序积分↓ 击杀↓ ELO↓；分页 limit 上限 200。
func (s *Service) AdminPlayerStats(tournamentID, q string, page, limit int, sortKey string) (*AdminPlayerStatsResponse, error) {
	if page < 1 {
		page = 1
	}
	if limit < 1 || limit > 200 {
		limit = 50
	}

	// 1. 队级成绩聚合：MatchResult 按 tournamentId 过滤，按 teamId 归堆。
	resultsQ := s.DB.Model(&model.MatchResult{})
	if tournamentID != "" {
		resultsQ = resultsQ.Where("tournament_id = ?", tournamentID)
	}
	var results []model.MatchResult
	if err := resultsQ.Find(&results).Error; err != nil {
		return nil, err
	}
	aggs := make(map[string]*teamAgg, len(results))
	for _, r := range results {
		agg := aggs[r.TeamID]
		if agg == nil {
			agg = &teamAgg{}
			aggs[r.TeamID] = agg
		}
		agg.matches++
		agg.kills += r.Kills
		agg.points += r.Points
		if agg.best == 0 || r.Placement < agg.best {
			agg.best = r.Placement
		}
		if agg.last == nil || r.CreatedAt.After(*agg.last) {
			ts := r.CreatedAt
			agg.last = &ts
		}
	}

	// 2. 队名 / 缩写。
	var teams []model.Team
	if err := s.DB.Find(&teams).Error; err != nil {
		return nil, err
	}
	teamByID := make(map[string]model.Team, len(teams))
	for _, t := range teams {
		teamByID[t.ID] = t
	}

	// 3. 用户 → 队（TeamMember）→ 行。
	var members []model.TeamMember
	if err := s.DB.Preload("User").Find(&members).Error; err != nil {
		return nil, err
	}
	needle := strings.ToLower(strings.TrimSpace(q))
	rows := make([]AdminPlayerStatRow, 0, len(members))
	eloSum := 0.0
	eloN := 0
	// 波 P112：ELO 均分只算打过 ELO 的人（eloGames>0）——默认 2400 把均分稀释成常量。
	playedSum := 0.0
	playedN := 0
	for _, m := range members {
		if m.User == nil {
			continue
		}
		u := *m.User
		team := teamByID[m.TeamID]
		if needle != "" {
			hay := strings.ToLower(u.Username + " " + u.Nickname + " " + team.Name + " " + team.Tag)
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		row := AdminPlayerStatRow{
			UserID:   u.ID,
			Username: u.Username,
			Nickname: u.Nickname,
			TeamID:   m.TeamID,
			TeamName: team.Name,
			TeamTag:  team.Tag,
			Elo:      u.EloRating,
			EloGames: u.EloGames,
		}
		if agg := aggs[m.TeamID]; agg != nil {
			row.Matches = agg.matches
			row.Kills = agg.kills
			row.Points = agg.points
			row.BestPlacement = agg.best
			row.LastPlayedAt = agg.last
		}
		rows = append(rows, row)
		eloSum += u.EloRating
		eloN++
		if u.EloGames > 0 {
			playedSum += u.EloRating
			playedN++
		}
	}

	// 3b. 无队用户（自由人）：TeamMember 没覆盖到的也列出来，场次 0 仍可见——
	// 「个人数据」不该把没队的玩家藏掉。
	var teamless []model.User
	if err := s.DB.Not("id IN (?)", s.DB.Table("team_members").Select("user_id")).Find(&teamless).Error; err != nil {
		return nil, err
	}
	for _, u := range teamless {
		if needle != "" {
			hay := strings.ToLower(u.Username + " " + u.Nickname)
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		rows = append(rows, AdminPlayerStatRow{
			UserID:   u.ID,
			Username: u.Username,
			Nickname: u.Nickname,
			Elo:      u.EloRating,
			EloGames: u.EloGames,
		})
		eloSum += u.EloRating
		eloN++
		if u.EloGames > 0 {
			playedSum += u.EloRating
			playedN++
		}
	}

	// 4. 排序：sortKey 参数（points/kills/elo/matches/best，默认 points↓击杀↓ELO↓）。
	// 服务端排全量再分页，前端切排序键不会被当前页截断。
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		switch sortKey {
		case "kills":
			if a.Kills != b.Kills {
				return a.Kills > b.Kills
			}
			return a.Points > b.Points
		case "elo":
			if a.Elo != b.Elo {
				return a.Elo > b.Elo
			}
			return a.Points > b.Points
		case "matches":
			if a.Matches != b.Matches {
				return a.Matches > b.Matches
			}
			return a.Points > b.Points
		case "best":
			if a.BestPlacement != b.BestPlacement {
				return a.BestPlacement < b.BestPlacement // 名次越小越好
			}
			return a.Points > b.Points
		default: // points
			if a.Points != b.Points {
				return a.Points > b.Points
			}
			return a.Kills > b.Kills
		}
	})

	// 5. distinct 对局数（数据栏「对局」格）：同一局多队各一条 result，去重到 match 维度。
	matchQ := s.DB.Model(&model.MatchResult{})
	if tournamentID != "" {
		matchQ = matchQ.Where("tournament_id = ?", tournamentID)
	}
	var matchCount int64
	matchQ.Distinct("match_id").Count(&matchCount)

	// 汇总口径：击杀 / 积分按队级聚合去重后求和（同一队的成员共享队级成绩，不能按人数倍乘）。
	summary := AdminPlayerStatsSummary{
		Players: len(rows),
		Matches: int(matchCount),
	}
	for _, agg := range aggs {
		summary.Kills += agg.kills
		summary.Points += agg.points
	}
	if playedN > 0 {
		// 波 P112：只均打过 ELO 的人——没人打过才回落全员均分。
		summary.AvgElo = playedSum / float64(playedN)
	} else if eloN > 0 {
		summary.AvgElo = eloSum / float64(eloN)
	}

	total := len(rows)
	start := (page - 1) * limit
	end := start + limit
	if start > total {
		start = total
	}
	if end > total {
		end = total
	}
	return &AdminPlayerStatsResponse{
		Items:   rows[start:end],
		Total:   total,
		Summary: summary,
	}, nil
}

/* ---- 波 P20.1 · 三视图扩展：对局改分 + 战队统计 ---- */

// AdminMatchResultRow 是对局视图的一行：一条队级成绩 + 局/队/赛事名。
type AdminMatchResultRow struct {
	ID              string    `json:"id"`
	MatchID         string    `json:"matchId"`
	MatchNumber     int       `json:"matchNumber"`
	MapName         string    `json:"mapName"`
	TournamentID    string    `json:"tournamentId"`
	TournamentTitle string    `json:"tournamentTitle"`
	TeamID          string    `json:"teamId"`
	TeamName        string    `json:"teamName"`
	TeamTag         string    `json:"teamTag"`
	Placement       int       `json:"placement"`
	Kills           int       `json:"kills"`
	Points          int       `json:"points"`
	CreatedAt       time.Time `json:"createdAt"`
}

// AdminMatchResults 对局视图：范围内（全部或选中赛事）的队级成绩扁平列表，
// 带局号 / 地图 / 队名 / 赛事名 + 成绩行 ID（改分用）。q 匹配队名 / 赛事名 / 地图。
func (s *Service) AdminMatchResults(tournamentID, q string) ([]AdminMatchResultRow, error) {
	_rq := s.DB.Model(&model.MatchResult{})
	if tournamentID != "" {
		_rq = _rq.Where("match_results.tournament_id = ?", tournamentID)
	}
	var results []model.MatchResult
	if err := _rq.Find(&results).Error; err != nil {
		return nil, err
	}

	var matches []model.Match
	if err := s.DB.Find(&matches).Error; err != nil {
		return nil, err
	}
	matchByID := make(map[string]model.Match, len(matches))
	for _, m := range matches {
		matchByID[m.ID] = m
	}

	var teams []model.Team
	if err := s.DB.Find(&teams).Error; err != nil {
		return nil, err
	}
	teamByID := make(map[string]model.Team, len(teams))
	for _, t := range teams {
		teamByID[t.ID] = t
	}

	var tournaments []model.Tournament
	if err := s.DB.Find(&tournaments).Error; err != nil {
		return nil, err
	}
	tournamentByID := make(map[string]model.Tournament, len(tournaments))
	for _, t := range tournaments {
		tournamentByID[t.ID] = t
	}

	needle := strings.ToLower(strings.TrimSpace(q))
	rows := make([]AdminMatchResultRow, 0, len(results))
	for _, r := range results {
		m := matchByID[r.MatchID]
		team := teamByID[r.TeamID]
		tournament := tournamentByID[r.TournamentID]
		if needle != "" {
			hay := strings.ToLower(team.Name + " " + team.Tag + " " + tournament.Title + " " + m.MapName)
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		rows = append(rows, AdminMatchResultRow{
			ID:              r.ID,
			MatchID:         r.MatchID,
			MatchNumber:     m.MatchNumber,
			MapName:         m.MapName,
			TournamentID:    r.TournamentID,
			TournamentTitle: tournament.Title,
			TeamID:          r.TeamID,
			TeamName:        team.Name,
			TeamTag:         team.Tag,
			Placement:       r.Placement,
			Kills:           r.Kills,
			Points:          r.Points,
			CreatedAt:       r.CreatedAt,
		})
	}
	// 新局在前：matchNumber 倒序，再 createdAt 倒序。
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].MatchNumber != rows[j].MatchNumber {
			return rows[i].MatchNumber > rows[j].MatchNumber
		}
		return rows[i].CreatedAt.After(rows[j].CreatedAt)
	})
	return rows, nil
}

// AdminUpdateMatchResultInput 是单条成绩的改分入参：名次 + 击杀（积分由赛事规则重算）。
type AdminUpdateMatchResultInput struct {
	Placement int `json:"placement"`
	Kills     int `json:"kills"`
}

// AdminUpdateMatchResult 改一条队级成绩：名次 1-20（同局唯一）、击杀 0-99，
// 积分按赛事计分规则重算，刷新积分榜缓存。手填成绩不算 ELO（ELO 走 Overstat CSV），
// 所以这里不碰 EloHistory——成绩改了，玩家/战队视图的聚合自动跟上。
func (s *Service) AdminUpdateMatchResult(actor *model.User, id string, in AdminUpdateMatchResultInput) error {
	if err := s.RequirePermissionForUser(actor, PermRegistrationsManage); err != nil {
		return err
	}
	var result model.MatchResult
	if err := s.DB.First(&result, "id = ?", id).Error; err != nil {
		return NotFound("成绩不存在")
	}
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", result.TournamentID).Error; err != nil {
		return NotFound("赛事不存在")
	}
	if in.Placement < 1 || in.Placement > 20 {
		return BadRequest("名次需在 1-20 之间")
	}
	if in.Kills < 0 || in.Kills > 99 {
		return BadRequest("击杀数需在 0-99 之间")
	}
	// 同局名次唯一。
	var siblings []model.MatchResult
	if err := s.DB.Where("match_id = ? AND id <> ?", result.MatchID, result.ID).Find(&siblings).Error; err != nil {
		return err
	}
	for _, sib := range siblings {
		if sib.Placement == in.Placement {
			return BadRequest("名次 %d 在本局已被队伍占用", in.Placement)
		}
	}
	rules := tournamentRules(&t)
	points := rules.Points(in.Placement, in.Kills)
	if err := s.DB.Model(&result).Updates(map[string]any{
		"placement": in.Placement,
		"kills":     in.Kills,
		"points":    points,
	}).Error; err != nil {
		return ErrFromDB(err, "改分失败")
	}
	s.InvalidateTournaments(t.ID)
	return nil
}

// AdminTeamStatRow 是战队视图的一行：一支队的聚合成绩。
type AdminTeamStatRow struct {
	TeamID        string     `json:"teamId"`
	TeamName      string     `json:"teamName"`
	TeamTag       string     `json:"teamTag"`
	Members       int        `json:"members"`
	Matches       int        `json:"matches"`
	Kills         int        `json:"kills"`
	Points        int        `json:"points"`
	BestPlacement int        `json:"bestPlacement"`
	AvgElo        float64    `json:"avgElo"`
	LastPlayedAt  *time.Time `json:"lastPlayedAt"`
}

// AdminTeamStats 战队视图：范围内每支队的聚合（场次 / 击杀 / 积分 / 最佳名次 /
// 成员数 / 成员 ELO 均分）。范围 = tournamentId 非空取那场，否则全部。
func (s *Service) AdminTeamStats(tournamentID string) ([]AdminTeamStatRow, error) {
	var teams []model.Team
	if err := s.DB.Order("name ASC").Find(&teams).Error; err != nil {
		return nil, err
	}

	// 成员数 + 成员 ELO 和。
	type memberAgg struct {
		count  int
		eloSum float64
		// 波 P112：只均打过 ELO 的成员——默认 2400 把队均分稀释成常量。
		playedCount int
		playedSum   float64
	}
	memberAggs := make(map[string]*memberAgg, len(teams))
	var members []model.TeamMember
	if err := s.DB.Preload("User").Find(&members).Error; err != nil {
		return nil, err
	}
	for _, m := range members {
		agg := memberAggs[m.TeamID]
		if agg == nil {
			agg = &memberAgg{}
			memberAggs[m.TeamID] = agg
		}
		agg.count++
		if m.User != nil {
			agg.eloSum += m.User.EloRating
			if m.User.EloGames > 0 {
				agg.playedCount++
				agg.playedSum += m.User.EloRating
			}
		}
	}

	// 队级成绩聚合。
	resQ := s.DB.Model(&model.MatchResult{})
	if tournamentID != "" {
		resQ = resQ.Where("tournament_id = ?", tournamentID)
	}
	var results []model.MatchResult
	if err := resQ.Find(&results).Error; err != nil {
		return nil, err
	}
	type teamAgg2 struct {
		matches int
		kills   int
		points  int
		best    int
		last    *time.Time
	}
	aggs := make(map[string]*teamAgg2, len(results))
	for _, r := range results {
		agg := aggs[r.TeamID]
		if agg == nil {
			agg = &teamAgg2{}
			aggs[r.TeamID] = agg
		}
		agg.matches++
		agg.kills += r.Kills
		agg.points += r.Points
		if agg.best == 0 || r.Placement < agg.best {
			agg.best = r.Placement
		}
		if agg.last == nil || r.CreatedAt.After(*agg.last) {
			ts := r.CreatedAt
			agg.last = &ts
		}
	}

	rows := make([]AdminTeamStatRow, 0, len(teams))
	for _, t := range teams {
		member := memberAggs[t.ID]
		agg := aggs[t.ID]
		row := AdminTeamStatRow{
			TeamID:   t.ID,
			TeamName: t.Name,
			TeamTag:  t.Tag,
		}
		if member != nil {
			row.Members = member.count
			// 波 P112：队均 ELO 只均打过 ELO 的成员；全队没人打过才回落全员均分。
			if member.playedCount > 0 {
				row.AvgElo = member.playedSum / float64(member.playedCount)
			} else if member.count > 0 {
				row.AvgElo = member.eloSum / float64(member.count)
			}
		}
		if agg != nil {
			row.Matches = agg.matches
			row.Kills = agg.kills
			row.Points = agg.points
			row.BestPlacement = agg.best
			row.LastPlayedAt = agg.last
		}
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Points != rows[j].Points {
			return rows[i].Points > rows[j].Points
		}
		return rows[i].Kills > rows[j].Kills
	})
	return rows, nil
}

// ---- 常用传奇统计（波 P21）----

// AdminLegendStatRow 一个传奇在赛事里的使用情况：被选多少次、场均名次、夺冠率、总击杀。
type AdminLegendStatRow struct {
	Key          string  `json:"key"`
	Name         string  `json:"name"`
	Icon         string  `json:"icon"`
	Picks        int64   `json:"picks"`
	AvgPlacement float64 `json:"avgPlacement"`
	WinRate      float64 `json:"winRate"`
	Kills        int64   `json:"kills"`
}

// AdminLegendStats 把 match_legend_picks 按传奇聚合，join match_results 拿名次/击杀算场均名次、
// 夺冠率（名次 1 的占比）与总击杀。裁判录分时选填的传奇，这里统计「哪个传奇被选最多、用了赢没赢」。
func (s *Service) AdminLegendStats(tournamentID string) ([]AdminLegendStatRow, error) {
	var picks []model.MatchLegendPick
	pq := s.DB.Model(&model.MatchLegendPick{})
	if tournamentID != "" {
		pq = pq.Where("tournament_id = ?", tournamentID)
	}
	if err := pq.Find(&picks).Error; err != nil {
		return nil, err
	}
	var results []model.MatchResult
	rq := s.DB.Model(&model.MatchResult{})
	if tournamentID != "" {
		rq = rq.Where("tournament_id = ?", tournamentID)
	}
	if err := rq.Find(&results).Error; err != nil {
		return nil, err
	}
	resultByKey := make(map[string]model.MatchResult, len(results))
	for _, r := range results {
		resultByKey[r.MatchID+"|"+r.TeamID] = r
	}

	type legendAgg struct {
		picks    int64
		placeSum float64
		wins     int64
		kills    int64
	}
	byLegend := make(map[string]*legendAgg)
	for _, p := range picks {
		a := byLegend[p.Legend]
		if a == nil {
			a = &legendAgg{}
			byLegend[p.Legend] = a
		}
		a.picks++
		if r, ok := resultByKey[p.MatchID+"|"+p.TeamID]; ok {
			a.placeSum += float64(r.Placement)
			if r.Placement == 1 {
				a.wins++
			}
			a.kills += int64(r.Kills)
		}
	}

	rows := make([]AdminLegendStatRow, 0, len(byLegend))
	for key, a := range byLegend {
		legend, _ := model.LegendByKey(key)
		rows = append(rows, AdminLegendStatRow{
			Key:          key,
			Name:         legend.Name,
			Icon:         legend.Icon,
			Picks:        a.picks,
			AvgPlacement: a.placeSum / float64(a.picks),
			WinRate:      float64(a.wins) / float64(a.picks),
			Kills:        a.kills,
		})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Picks != rows[j].Picks {
			return rows[i].Picks > rows[j].Picks
		}
		return rows[i].Kills > rows[j].Kills
	})
	return rows, nil
}

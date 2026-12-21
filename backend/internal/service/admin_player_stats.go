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
func (s *Service) AdminPlayerStats(tournamentID, q string, page, limit int) (*AdminPlayerStatsResponse, error) {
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
	}

	// 4. 排序：积分 ↓ 击杀 ↓ ELO ↓。
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Points != rows[j].Points {
			return rows[i].Points > rows[j].Points
		}
		if rows[i].Kills != rows[j].Kills {
			return rows[i].Kills > rows[j].Kills
		}
		return rows[i].Elo > rows[j].Elo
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
	if eloN > 0 {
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
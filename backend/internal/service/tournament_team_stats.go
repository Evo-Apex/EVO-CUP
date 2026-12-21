package service

import (
	"sort"
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 波 P16：赛事战队管理 / 审核弹窗里看选手战绩。
//
// 数据口径（和选手卡、积分中心一致，不另造一套）：
//   - 逐局成绩是整队口径：match_results 按队记名次 / 击杀 / 积分；
//   - 出场局数与常用传奇按 match_legend_picks 数（裁判录分时的传奇选择）；
//   - 个人击杀 / 助攻 / 伤害 / 单局最高来自 Overstat 导入（loadPlayerStats），
//     只有裁判手填成绩的比赛没有个人数据，全是 0 属于正常。

// TeamStatsMatch 是一局的整队成绩。
type TeamStatsMatch struct {
	MatchNumber int    `json:"matchNumber"`
	MapName     string `json:"mapName"`
	Placement   int    `json:"placement"`
	Kills       int    `json:"kills"`
	Points      int    `json:"points"`
}

// TeamStatsPlayer 是一位队员的战绩汇总。
type TeamStatsPlayer struct {
	UserID    string   `json:"userId"`
	Nickname  string   `json:"nickname"`
	Role      string   `json:"role"`
	Elo       float64  `json:"elo"`
	Games     int      `json:"games"`     // 本场出场局数（有传奇记录的局）
	Legends   []string `json:"legends"`   // 用过的传奇
	Kills     int      `json:"kills"`     // Overstat 累计击杀
	Assists   int      `json:"assists"`   // Overstat 累计助攻
	Damage    int      `json:"damage"`    // Overstat 累计伤害
	BestKills int      `json:"bestKills"` // 单局最高击杀
}

// TournamentTeamStatsView 是一支战队在一场赛事里的战绩包。
type TournamentTeamStatsView struct {
	TeamID  string            `json:"teamId"`
	Matches []TeamStatsMatch  `json:"matches"`
	Players []TeamStatsPlayer `json:"players"`
}

// TournamentTeamStats 读一支战队在一场赛事里的逐局成绩 + 每位队员的战绩。
func (s *Service) TournamentTeamStats(tournamentID, teamID string) (*TournamentTeamStatsView, error) {
	tournamentID = strings.TrimSpace(tournamentID)
	teamID = strings.TrimSpace(teamID)
	if tournamentID == "" || teamID == "" {
		return nil, BadRequest("缺少赛事或战队")
	}
	var team model.Team
	if err := s.DB.Preload("Members.User").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	view := &TournamentTeamStatsView{TeamID: teamID, Matches: []TeamStatsMatch{}, Players: []TeamStatsPlayer{}}

	var rows []struct {
		MatchNumber int
		MapName     string
		Placement   int
		Kills       int
		Points      int
	}
	if err := s.DB.Raw(`
		SELECT m.match_number, m.map_name, r.placement, r.kills, r.points
		FROM match_results r JOIN matches m ON m.id = r.match_id
		WHERE r.tournament_id = ? AND r.team_id = ?
		ORDER BY m.match_number`, tournamentID, teamID).Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取逐局成绩失败")
	}
	for _, row := range rows {
		view.Matches = append(view.Matches, TeamStatsMatch{
			MatchNumber: row.MatchNumber,
			MapName:     row.MapName,
			Placement:   row.Placement,
			Kills:       row.Kills,
			Points:      row.Points,
		})
	}

	// 出场局数与用过的传奇：按人聚合，传奇去重排序。
	var legendRows []struct {
		UserID string
		Legend string
	}
	if err := s.DB.Model(&model.MatchLegendPick{}).
		Where("tournament_id = ? AND team_id = ?", tournamentID, teamID).
		Order("created_at").Scan(&legendRows).Error; err != nil {
		return nil, ErrFromDB(err, "读取传奇出场失败")
	}
	games := map[string]int{}
	legendSet := map[string]map[string]bool{}
	for _, row := range legendRows {
		games[row.UserID]++
		if legendSet[row.UserID] == nil {
			legendSet[row.UserID] = map[string]bool{}
		}
		legendSet[row.UserID][row.Legend] = true
	}

	lifetime, err := s.loadPlayerStats("")
	if err != nil {
		return nil, err
	}

	for _, member := range team.Members {
		player := TeamStatsPlayer{
			UserID:  member.UserID,
			Role:    string(member.Role),
			Games:   games[member.UserID],
			Legends: []string{},
		}
		if member.User != nil {
			player.Nickname = member.User.Username
			player.Elo = member.User.EloRating
		}
		for legend := range legendSet[member.UserID] {
			player.Legends = append(player.Legends, legend)
		}
		sort.Strings(player.Legends)
		if stats, ok := lifetime[member.UserID]; ok {
			player.Kills = stats.Kills
			player.Assists = stats.Assists
			player.Damage = stats.Damage
			player.BestKills = stats.BestKills
		}
		view.Players = append(view.Players, player)
	}
	return view, nil
}

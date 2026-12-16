package service

import (
	"sort"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

// 战队页的平均 ELO 和社区排名（2026-12-16 维护者要的）。

// TeamEloView 是战队的平均 ELO 和社区排名，只有战队详情带。
type TeamEloView struct {
	// Average 是全部队员的平均 ELO，没打过的按起始分 2400 算，和报名门槛同一套算法。
	Average float64 `json:"average"`
	// Rank 是社区排名，0 = 还没有排名；Teams 是有排名的战队一共几支。
	Rank  int `json:"rank"`
	Teams int `json:"teams"`
}

// teamEloRow 是一支战队的汇总；Rated 是有过 ELO 变动（打过比赛或手动改过分）的队员数。
type teamEloRow struct {
	TeamID  string
	Average float64
	Members int
	Rated   int
}

// teamEloRanks 算每支战队的社区排名（纯函数），平均分相同的并列；不在结果里的就是还没有排名。
//
// 满 3 名队员、至少一人有过 ELO 变动才排：不然一个高分选手自己建队就是第一，
// 没打过比赛的队伍也会全部以 2400 并列。
func teamEloRanks(rows []teamEloRow) map[string]int {
	ranked := make([]teamEloRow, 0, len(rows))
	for _, row := range rows {
		if row.Members >= minMembersToRegister && row.Rated > 0 {
			ranked = append(ranked, row)
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool { return roundElo(ranked[i].Average) > roundElo(ranked[j].Average) })
	ranks := make(map[string]int, len(ranked))
	for i, row := range ranked {
		ranks[row.TeamID] = i + 1
		if i > 0 && roundElo(row.Average) == roundElo(ranked[i-1].Average) {
			ranks[row.TeamID] = ranks[ranked[i-1].TeamID]
		}
	}
	return ranks
}

// loadTeamElo 汇总每支战队的平均 ELO；停用、没通过审核的战队不算。
func (s *Service) loadTeamElo() ([]teamEloRow, error) {
	var rows []teamEloRow
	err := s.DB.Table("team_members AS tm").
		Select(`tm.team_id AS team_id, COUNT(*) AS members,
		        AVG(CASE WHEN u.elo_rating > 0 THEN u.elo_rating ELSE ? END) AS average,
		        SUM(CASE WHEN u.elo_games > 0 OR (u.elo_rating > 0 AND u.elo_rating <> ?) THEN 1 ELSE 0 END) AS rated`,
			scoring.EloInitRating, scoring.EloInitRating).
		Joins("JOIN users u ON u.id = tm.user_id").
		Joins("JOIN teams t ON t.id = tm.team_id").
		Where("t.verify_status = ? AND COALESCE(t.status, '') <> ?", model.VerifyApproved, TeamStatusSuspended).
		Group("tm.team_id").Scan(&rows).Error
	if err != nil {
		return nil, ErrFromDB(err, "读取战队 ELO 失败")
	}
	return rows, nil
}

// teamElo 算战队的平均 ELO 和社区排名。
func (s *Service) teamElo(team *model.Team) (*TeamEloView, error) {
	users := make([]model.User, 0, len(team.Members))
	for _, member := range team.Members {
		if member.User != nil {
			users = append(users, *member.User)
		}
	}
	rows, err := s.loadTeamElo()
	if err != nil {
		return nil, err
	}
	ranks := teamEloRanks(rows)
	return &TeamEloView{Average: averageElo(users), Rank: ranks[team.ID], Teams: len(ranks)}, nil
}

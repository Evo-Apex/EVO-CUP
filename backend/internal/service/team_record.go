package service

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
)

// 战队页的「参赛记录」（2026-12-16 维护者要的）：公开只读，只列已经有成绩的比赛。

// teamRecordLimit 是列出来的最近几场；总览里的场次、冠军、吃鸡按全部比赛算。
const teamRecordLimit = 10

// TeamRecordEvent 是战队打过的一场比赛。
type TeamRecordEvent struct {
	TournamentID string    `json:"tournamentId"`
	Title        string    `json:"title"`
	Status       string    `json:"status"`
	StartsAt     time.Time `json:"startsAt"`
	Champion     bool      `json:"champion"`
	// Rank / Teams 是积分榜上的名次和队伍数；没打完时是当前名次，0 表示榜上没有（比如后来取消了报名）。
	Rank    int                 `json:"rank"`
	Teams   int                 `json:"teams"`
	Kills   int                 `json:"kills"`
	Points  int                 `json:"points"`
	Matches []scoring.MatchLine `json:"matches"`
}

// TeamRecord 是 GET /api/teams/:id/record 的响应。
type TeamRecord struct {
	Events        int               `json:"events"`
	Championships int               `json:"championships"`
	Games         int               `json:"games"`
	Wins          int               `json:"wins"`
	Kills         int               `json:"kills"`
	Items         []TeamRecordEvent `json:"items"`
}

// teamRecordRow 是一场比赛的汇总（match_results 按赛事分组）。
type teamRecordRow struct {
	TournamentID   string
	Title          string
	Status         string
	StartsAt       time.Time
	ChampionTeamID string
	Games          int
	Wins           int
	Kills          int
	Points         int
}

// buildTeamRecord 把各场汇总成总览和列表（纯函数）；rows 要先按开赛时间倒序。
func buildTeamRecord(teamID string, rows []teamRecordRow, limit int) *TeamRecord {
	record := &TeamRecord{Items: make([]TeamRecordEvent, 0, limit)}
	for _, row := range rows {
		champion := row.ChampionTeamID == teamID
		record.Events++
		record.Games += row.Games
		record.Wins += row.Wins
		record.Kills += row.Kills
		if champion {
			record.Championships++
		}
		if len(record.Items) < limit {
			record.Items = append(record.Items, TeamRecordEvent{TournamentID: row.TournamentID, Title: row.Title,
				Status: row.Status, StartsAt: row.StartsAt, Champion: champion, Kills: row.Kills, Points: row.Points,
				Matches: make([]scoring.MatchLine, 0)})
		}
	}
	return record
}

// TeamRecord 返回战队的参赛记录。名次和每一局的明细取自积分榜，和赛事页是同一份计算。
func (s *Service) TeamRecord(teamID string) (*TeamRecord, error) {
	if _, err := uuid.Parse(teamID); err != nil {
		return nil, NotFound("战队不存在")
	}
	var found int64
	if err := s.DB.Model(&model.Team{}).Where("id = ?", teamID).Count(&found).Error; err != nil {
		return nil, ErrFromDB(err, "读取战队失败")
	}
	if found == 0 {
		return nil, NotFound("战队不存在")
	}
	var rows []teamRecordRow
	if err := s.DB.Table("match_results AS mr").
		Select(`t.id AS tournament_id, t.title AS title, t.status AS status, t.starts_at AS starts_at,
		        COALESCE(t.champion_team_id, '') AS champion_team_id, COUNT(*) AS games,
		        SUM(CASE WHEN mr.placement = 1 THEN 1 ELSE 0 END) AS wins,
		        SUM(mr.kills) AS kills, SUM(mr.points) AS points`).
		Joins("JOIN tournaments t ON t.id = mr.tournament_id").
		Where("mr.team_id = ? AND t.status <> ?", teamID, model.TStatusCancelled).
		Group("t.id").Order("t.starts_at DESC, t.id").Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取参赛记录失败")
	}
	record := buildTeamRecord(teamID, rows, teamRecordLimit)
	for i := range record.Items {
		item := &record.Items[i]
		standings, err := s.TournamentStandings(item.TournamentID)
		if err != nil {
			return nil, err
		}
		item.Teams = len(standings.Rows)
		for _, row := range standings.Rows {
			if row.TeamID == teamID {
				item.Rank = row.Rank
				item.Matches = append(item.Matches, row.Matches...)
				break
			}
		}
	}
	return record, nil
}

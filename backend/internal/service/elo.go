package service

import (
	"math"
	"sort"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

// 个人 ELO 的读数和展示。分数怎么算见 elo_replay.go（整场结算，数据来自 Overstat 的 CSV）。

// eloRatingDecimals 是展示的小数位。
const eloRatingDecimals = 2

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
func (s *Service) EloStandings(tournamentID string) ([]*EloStandingRow, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	var regs []model.Registration
	if err := s.DB.Preload("Team").Preload("Team.Members.User").
		Where("tournament_id = ? AND status = ?", t.ID, model.RegConfirmed).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	rows := make([]*EloStandingRow, 0, len(regs))
	// 波 P29e：雇佣兵不写 team_members（租借只建 MercenaryLoan），只按成员表
	// 拼行会漏掉他们——批量查好这批账号，成员循环后按 roster 补进 Players。
	merc := s.mercenaryUserRows(regs)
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
		memberSeen := make(map[string]bool, len(team.Members))
		for _, member := range team.Members {
			if member.User == nil || (chosen != nil && !chosen[member.UserID]) {
				continue
			}
			rating := member.User.EloRating
			if rating <= 0 {
				rating = scoring.EloInitRating
			}
			total += rating
			memberSeen[member.UserID] = true
			row.Players = append(row.Players, EloStandingPlayer{
				UserID:   member.User.ID,
				Username: member.User.Username,
				Nickname: member.User.Nickname,
				Rating:   roundElo(rating),
			})
		}
		// 雇佣兵补位：roster 里 mercenary:true 且不在成员表的人按同口径入账。
		for _, entry := range regs[i].Roster {
			if !entry.Mercenary || entry.UserID == "" || memberSeen[entry.UserID] {
				continue
			}
			if chosen != nil && !chosen[entry.UserID] {
				continue
			}
			rating := scoring.EloInitRating
			username, nickname := "", entry.Nickname
			if u := merc[entry.UserID]; u != nil {
				if u.EloRating > 0 {
					rating = u.EloRating
				}
				username, nickname = u.Username, u.Nickname
				if nickname == "" {
					nickname = entry.Nickname
				}
			}
			total += rating
			row.Players = append(row.Players, EloStandingPlayer{
				UserID:   entry.UserID,
				Username: username,
				Nickname: nickname,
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

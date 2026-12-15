package service

import (
	"sort"
	"strings"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// LegendPickInput 是录分时一位选手这局用的传奇（选填，Legend 留空表示不记）。
type LegendPickInput struct {
	UserID string `json:"userId"`
	Legend string `json:"legend"`
}

// MatchLineupMember 是录分面板里「可以记传奇」的一个人：现任队员或本赛事借来的雇佣兵。
type MatchLineupMember struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
	// Role：captain / member / mercenary（2026-12-15 起不再有替补）。
	Role string `json:"role"`
}

// MatchLineupTeam 是一支已确认参赛队伍的可选名单。
type MatchLineupTeam struct {
	TeamID  string              `json:"teamId"`
	Members []MatchLineupMember `json:"members"`
}

// MatchLegendPickView 是本局已经记下的一条传奇。
type MatchLegendPickView struct {
	TeamID string `json:"teamId"`
	UserID string `json:"userId"`
	Legend string `json:"legend"`
}

// MatchLegendsView 是 GET /api/admin/matches/:id/legends 的响应：录分面板选传奇要用的全部东西。
type MatchLegendsView struct {
	Legends []model.Legend        `json:"legends"`
	Teams   []MatchLineupTeam     `json:"teams"`
	Picks   []MatchLegendPickView `json:"picks"`
}

// maxLegendPicksPerTeam：一局里一支队只有 3 个人上场。
const maxLegendPicksPerTeam = 3

// MatchLegends 返回某一局的传奇名单、各队可选的人和已记下的传奇。
func (s *Service) MatchLegends(matchID string) (*MatchLegendsView, error) {
	var match model.Match
	if err := s.DB.First(&match, "id = ?", matchID).Error; err != nil {
		return nil, NotFound("单局不存在")
	}
	var regs []model.Registration
	if err := s.DB.Where("tournament_id = ? AND status = ?", match.TournamentID, model.RegConfirmed).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	teamIDs := make([]string, 0, len(regs))
	for _, reg := range regs {
		teamIDs = append(teamIDs, reg.TeamID)
	}
	lineups, err := s.loadMatchLineups(match.TournamentID, teamIDs)
	if err != nil {
		return nil, err
	}

	view := &MatchLegendsView{
		Legends: model.Legends(),
		Teams:   make([]MatchLineupTeam, 0, len(teamIDs)),
		Picks:   make([]MatchLegendPickView, 0),
	}
	for _, teamID := range teamIDs {
		members := lineups[teamID]
		if members == nil {
			members = make([]MatchLineupMember, 0)
		}
		view.Teams = append(view.Teams, MatchLineupTeam{TeamID: teamID, Members: members})
	}

	var picks []model.MatchLegendPick
	if err := s.DB.Where("match_id = ?", match.ID).Order("team_id, user_id").Find(&picks).Error; err != nil {
		return nil, err
	}
	for _, pick := range picks {
		view.Picks = append(view.Picks, MatchLegendPickView{TeamID: pick.TeamID, UserID: pick.UserID, Legend: pick.Legend})
	}
	return view, nil
}

// loadMatchLineups 查各队这一局可以记传奇的人：报名时选的上场队员（3～4 人），
// 加上本赛事还在借的雇佣兵。
//
// 2026-12-15 之前的报名阵容没存账号 ID（那时一队最多 4 人、阵容就是整队），回落到现任队员。
// 选了的人后来离队也照样列出：他报名了这场，这一局可能还是他打的。
func (s *Service) loadMatchLineups(tournamentID string, teamIDs []string) (map[string][]MatchLineupMember, error) {
	out := map[string][]MatchLineupMember{}
	if len(teamIDs) == 0 {
		return out, nil
	}
	var regs []model.Registration
	if err := s.DB.Where("tournament_id = ? AND team_id IN ?", tournamentID, teamIDs).Find(&regs).Error; err != nil {
		return nil, err
	}
	chosen := make(map[string][]string, len(regs))
	for i := range regs {
		if ids := registrationPlayerIDs(&regs[i]); ids != nil {
			chosen[regs[i].TeamID] = ids
		}
	}

	var members []model.TeamMember
	if err := s.DB.Preload("User").Where("team_id IN ?", teamIDs).Find(&members).Error; err != nil {
		return nil, err
	}
	// 队长在前，其余按入队先后，和报名阵容一致。
	sort.SliceStable(members, func(i, j int) bool {
		if members[i].TeamID != members[j].TeamID {
			return members[i].TeamID < members[j].TeamID
		}
		if memberRosterOrder(members[i].Role) != memberRosterOrder(members[j].Role) {
			return memberRosterOrder(members[i].Role) < memberRosterOrder(members[j].Role)
		}
		return members[i].JoinedAt.Before(members[j].JoinedAt)
	})
	memberOf := make(map[string]*model.TeamMember, len(members))
	for i := range members {
		memberOf[members[i].TeamID+"|"+members[i].UserID] = &members[i]
	}

	// 选了但已经不在队里的人，单独查账号拿名字。
	missing := make([]string, 0)
	for teamID, ids := range chosen {
		for _, id := range ids {
			if memberOf[teamID+"|"+id] == nil {
				missing = append(missing, id)
			}
		}
	}
	accounts := map[string]*model.User{}
	if len(missing) > 0 {
		var rows []model.User
		if err := s.DB.Where("id IN ?", missing).Find(&rows).Error; err != nil {
			return nil, err
		}
		for i := range rows {
			accounts[rows[i].ID] = &rows[i]
		}
	}

	// 本场在借的雇佣兵：报名时从本队雇佣兵里勾上场的人，录分时标成「雇佣兵」。
	var loans []model.MercenaryLoan
	if err := s.DB.Preload("User").
		Where("tournament_id = ? AND team_id IN ? AND released_at IS NULL", tournamentID, teamIDs).
		Order("created_at").Find(&loans).Error; err != nil {
		return nil, err
	}
	onLoan := make(map[string]bool, len(loans))
	for _, loan := range loans {
		onLoan[loan.TeamID+"|"+loan.UserID] = true
	}

	seen := map[string]bool{}
	for _, teamID := range teamIDs {
		if ids, ok := chosen[teamID]; ok {
			for _, id := range ids {
				key := teamID + "|" + id
				if seen[key] {
					continue
				}
				seen[key] = true
				if member := memberOf[key]; member != nil {
					out[teamID] = append(out[teamID], MatchLineupMember{UserID: id, Name: lineupName(member.User), Role: string(member.Role)})
				} else {
					role := string(model.MemberMember)
					if onLoan[key] {
						role = "mercenary"
					}
					out[teamID] = append(out[teamID], MatchLineupMember{UserID: id, Name: lineupName(accounts[id]), Role: role})
				}
			}
			continue
		}
		for i := range members {
			if members[i].TeamID != teamID {
				continue
			}
			seen[teamID+"|"+members[i].UserID] = true
			out[teamID] = append(out[teamID], MatchLineupMember{
				UserID: members[i].UserID,
				Name:   lineupName(members[i].User),
				Role:   string(members[i].Role),
			})
		}
	}

	for _, loan := range loans {
		if seen[loan.TeamID+"|"+loan.UserID] {
			continue
		}
		seen[loan.TeamID+"|"+loan.UserID] = true
		out[loan.TeamID] = append(out[loan.TeamID], MatchLineupMember{
			UserID: loan.UserID,
			Name:   lineupName(loan.User),
			Role:   "mercenary",
		})
	}
	return out, nil
}

// lineupName 录分面板上显示的名字：有昵称用昵称，没有就用用户名。
func lineupName(user *model.User) string {
	if user == nil {
		return "（已注销）"
	}
	return firstNonBlank(user.Nickname, user.Username)
}

// buildLegendPicks 校验录分里带的传奇，转成要写进数据库的行。
//
// roster 是每支队可以记传奇的人（teamID → userID）。规则：传奇留空的跳过；
// 传奇要在名单里；人要是这支队的；一局里一个人只能记一次；一支队最多记 3 人。
func buildLegendPicks(matchID, tournamentID string, inputs []ResultInput, roster map[string]map[string]bool) ([]model.MatchLegendPick, error) {
	picks := make([]model.MatchLegendPick, 0)
	usedUsers := map[string]bool{}
	for _, input := range inputs {
		count := 0
		for _, raw := range input.Legends {
			legend := strings.TrimSpace(raw.Legend)
			userID := strings.TrimSpace(raw.UserID)
			if legend == "" {
				continue
			}
			if _, ok := model.LegendByKey(legend); !ok {
				return nil, BadRequest("未知的传奇：%s", legend)
			}
			if !roster[input.TeamID][userID] {
				return nil, BadRequest("传奇记录里有不属于这支队的选手")
			}
			if usedUsers[userID] {
				return nil, BadRequest("同一名选手在一局里只能记一个传奇")
			}
			usedUsers[userID] = true
			count++
			if count > maxLegendPicksPerTeam {
				return nil, BadRequest("每支队一局最多记 %d 名选手的传奇", maxLegendPicksPerTeam)
			}
			picks = append(picks, model.MatchLegendPick{
				ID:           uuid.NewString(),
				MatchID:      matchID,
				TournamentID: tournamentID,
				TeamID:       input.TeamID,
				UserID:       userID,
				Legend:       legend,
			})
		}
	}
	return picks, nil
}

// legendRosterFor 只查带了传奇的队伍的名单，没人填传奇时一次查询都不发。
func (s *Service) legendRosterFor(tournamentID string, inputs []ResultInput) (map[string]map[string]bool, error) {
	teamIDs := make([]string, 0)
	for _, input := range inputs {
		for _, pick := range input.Legends {
			if strings.TrimSpace(pick.Legend) != "" {
				teamIDs = append(teamIDs, input.TeamID)
				break
			}
		}
	}
	roster := map[string]map[string]bool{}
	if len(teamIDs) == 0 {
		return roster, nil
	}
	lineups, err := s.loadMatchLineups(tournamentID, teamIDs)
	if err != nil {
		return nil, err
	}
	for teamID, members := range lineups {
		roster[teamID] = map[string]bool{}
		for _, member := range members {
			roster[teamID][member.UserID] = true
		}
	}
	return roster, nil
}

// PlayerLegendStat 是选手卡片上的一条「比赛常用传奇」。
type PlayerLegendStat struct {
	Legend string `json:"legend"`
	Name   string `json:"name"`
	Icon   string `json:"icon"`
	Games  int    `json:"games"`
}

// maxPlayerLegends：选手卡片上最多列几个常用传奇。
const maxPlayerLegends = 3

// playerMatchLegends 统计一位选手在比赛里用得最多的传奇（按局数从多到少）。
func (s *Service) playerMatchLegends(userID string) ([]PlayerLegendStat, error) {
	type row struct {
		Legend string
		Games  int
	}
	var rows []row
	if err := s.DB.Model(&model.MatchLegendPick{}).
		Select("legend, COUNT(*) AS games").
		Where("user_id = ?", userID).
		Group("legend").
		Order("games DESC, legend").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]PlayerLegendStat, 0, maxPlayerLegends)
	for _, r := range rows {
		legend, ok := model.LegendByKey(r.Legend)
		if !ok {
			continue
		}
		out = append(out, PlayerLegendStat{Legend: legend.Key, Name: legend.Name, Icon: legend.Icon, Games: r.Games})
		if len(out) == maxPlayerLegends {
			break
		}
	}
	return out, nil
}

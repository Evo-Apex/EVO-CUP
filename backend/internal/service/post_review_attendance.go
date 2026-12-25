package service

import (
	"sort"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 只依据当场的报名快照、最终导入或裁判逐局记录。现战队成员会变化，不能作为出场证据。
type attendanceKey struct{ team, user string }
type attendance map[attendanceKey]int

func readPostAttendance(tx *gorm.DB, event string, rows attendance) (int, error) {
	var imp model.OverstatImport
	r := tx.Where("tournament_id=?", event).Limit(1).Find(&imp)
	if r.Error != nil {
		return 0, r.Error
	}
	if r.RowsAffected == 0 {
		var picks []struct {
			TeamID, UserID string
			Games          int
		}
		err := tx.Table("match_legend_picks p").
			Joins("JOIN matches m ON m.id=p.match_id AND p.tournament_id=m.tournament_id").
			Joins("JOIN match_results r ON r.match_id=m.id AND r.tournament_id=m.tournament_id AND r.team_id=p.team_id").
			Where("p.tournament_id=? AND m.status=? AND r.placement BETWEEN 1 AND 20", event, model.MatchCompleted).
			Select("p.team_id,p.user_id,COUNT(DISTINCT p.match_id) AS games").Group("p.team_id,p.user_id").Scan(&picks).Error
		if err != nil {
			return 0, err
		}
		for _, p := range picks {
			rows[attendanceKey{p.TeamID, p.UserID}] = p.Games
		}
		return 0, nil
	}
	if !imp.Final || imp.Data == nil {
		return 0, Conflict("请先在 ELO 和赛果中确认最终导入，再进行赛后复核")
	}
	ids := map[string]bool{}
	for _, p := range imp.Data.Players {
		ids[p.ID] = true
	}
	for _, g := range imp.Data.Games {
		for _, p := range g.Players {
			ids[p.ID] = true
		}
	}
	var keys []string
	for id := range ids {
		if id != "" {
			keys = append(keys, id)
		}
	}
	var bindings []model.OverstatPlayer
	if err := tx.Select("overstat_id,user_id").Where("overstat_id IN ? AND user_id IS NOT NULL", keys).Find(&bindings).Error; err != nil {
		return 0, err
	}
	account := map[string]string{}
	for _, b := range bindings {
		account[b.OverstatID] = b.UserID
	}
	missing := map[string]bool{}
	resolve := func(team, id string) (attendanceKey, bool) {
		k := attendanceKey{imp.Teams[team], account[id]}
		if k.team == "" || k.user == "" {
			missing[id] = true
			return k, false
		}
		return k, true
	}
	if len(imp.Data.Games) > 0 {
		for _, g := range imp.Data.Games {
			seen := map[attendanceKey]bool{}
			for _, p := range g.Players {
				if k, ok := resolve(p.Team, p.ID); ok && !seen[k] {
					rows[k]++
					seen[k] = true
				}
			}
		}
	} else {
		for _, p := range imp.Data.Players {
			if p.Games > 0 {
				if k, ok := resolve(p.Team, p.ID); ok {
					rows[k] += p.Games
				}
			}
		}
	}
	return len(missing), nil
}

// medalStates 返回选手对这枚勋章的状态：active 持有，revoked 被人工撤销过，没有记录的不在表里。
func medalStates(tx *gorm.DB, medal string, ids []string) (map[string]string, error) {
	q := tx.Model(&model.CommunityMedal{}).Select("user_id, active").Where("kind = ?", greenMedal)
	if medal == metalMedal {
		q = tx.Model(&model.MetalMedal{}).Select("user_id, exempt AS active")
	}
	var awards []struct {
		UserID string
		Active bool
	}
	if err := q.Where("user_id IN ?", ids).Scan(&awards).Error; err != nil {
		return nil, err
	}
	states := map[string]string{}
	for _, a := range awards {
		if a.Active {
			states[a.UserID] = "active"
		} else {
			states[a.UserID] = "revoked"
		}
	}
	return states, nil
}

func reviewRoster(tx *gorm.DB, event, medal string) ([]model.ReviewRow, int, error) {
	var regs []model.Registration
	if err := tx.Select("team_id,roster,status").Where("tournament_id=? AND status IN ?", event, []model.RegistrationStatus{model.RegConfirmed, model.RegDisqualified}).Find(&regs).Error; err != nil {
		return nil, 0, err
	}
	teams := map[string]bool{}
	rows := attendance{}
	var teamIDs []string
	for _, reg := range regs {
		teamIDs = append(teamIDs, reg.TeamID)
		teams[reg.TeamID] = reg.Status == model.RegConfirmed
		for _, p := range reg.Roster {
			if id, err := uuid.Parse(p.UserID); err == nil {
				rows[attendanceKey{reg.TeamID, id.String()}] = 0
			}
		}
	}
	missing, err := readPostAttendance(tx, event, rows)
	if err != nil {
		return nil, 0, err
	}
	var groups []model.Team
	if err := tx.Select("id,name").Where("id IN ?", teamIDs).Find(&groups).Error; err != nil {
		return nil, 0, err
	}
	labels := map[string]string{}
	for _, team := range groups {
		labels[team.ID] = team.Name
	}
	var ids []string
	for k := range rows {
		ids = append(ids, k.user)
	}
	var users []model.User
	if err := tx.Select("id,username,ea_id").Where("id IN ?", ids).Find(&users).Error; err != nil {
		return nil, 0, err
	}
	people := map[string]model.User{}
	for _, u := range users {
		people[u.ID] = u
	}
	states, err := medalStates(tx, medal, ids)
	if err != nil {
		return nil, 0, err
	}
	result := []model.ReviewRow{}
	for k, games := range rows {
		u, ok := people[k.user]
		if !ok || labels[k.team] == "" {
			if games > 0 {
				missing++
			}
			continue
		}
		status := states[k.user]
		if status == "" {
			status = "none"
		}
		entry := model.ReviewRow{UserID: k.user, Username: u.Username, EAID: u.EAID, TeamID: k.team, TeamName: labels[k.team], Games: games, Held: status}
		if !teams[k.team] {
			entry.Outcome = "disqualified"
		}
		result = append(result, entry)
	}
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.TeamName != b.TeamName {
			return a.TeamName < b.TeamName
		}
		if a.TeamID != b.TeamID {
			return a.TeamID < b.TeamID
		}
		if a.Games != b.Games {
			return a.Games > b.Games
		}
		return a.UserID < b.UserID
	})
	return result, missing, nil
}

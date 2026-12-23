package service

import (
	"fmt"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// SeedEPDemoTournament 只供独立演示库显式调用。两队第八局进入赛点，积分较低的一方夺冠。
// 不使用真实选手数据，不结算 EP，不启用 ELO。
func SeedEPDemoTournament(s *Service, playerID string) (string, error) {
	const slug = "ep-preview-match-point"
	var event model.Tournament
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		q := tx.Where("slug = ?", slug).Limit(1).Find(&event)
		if q.Error != nil || q.RowsAffected != 0 {
			return q.Error
		}
		var admin, player model.User
		if err := tx.First(&admin, "role = ?", model.RoleAdmin).Error; err != nil {
			return err
		}
		if err := tx.First(&player, "id = ?", playerID).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		start := now.Add(-4 * time.Hour)
		event = model.Tournament{
			ID: uuid.NewString(), Slug: slug, Title: "周六赛点制训练赛 · EP 演示", Description: "仅供本地体验 EP 结算，参赛队伍和赛果均为演示数据。",
			Brand: model.TBrandEvoCup, CreatedBy: admin.ID, StartsAt: start, RosterPublishedAt: &start,
			Format: model.FormatMatchPoint, MatchPointThreshold: 75, TotalMatches: 8, RewardType: model.RewardTypeEvoPoints,
			Mode: model.ModeBattleRoyale, Status: model.TStatusFinished,
		}
		if err := tx.Create(&event).Error; err != nil {
			return err
		}
		data := &overstat.Match{Played: 8}
		imp := &model.OverstatImport{
			ID: uuid.NewString(), TournamentID: event.ID, Title: event.Title, PlayedAt: start,
			Final: true, CreatedBy: admin.ID, Data: data, Teams: map[string]string{},
		}
		plan := &overstatPlan{tournament: &event, record: imp, binding: map[string]string{}, options: map[string]OverstatTeamOption{}}
		for i, name := range []string{"碧空信标", "寒锋"} {
			team := model.Team{ID: uuid.NewString(), Name: name, Tag: []string{"BEACON", "FROST"}[i], InviteCode: uuid.NewString()[:8]}
			option := OverstatTeamOption{TeamID: team.ID, Name: name, Tag: team.Tag}
			reg := model.Registration{ID: uuid.NewString(), TournamentID: event.ID, TeamID: team.ID, Status: model.RegConfirmed}
			for j := 0; j < 4-i; j++ {
				index := len(data.Players)
				u := player
				if index != 0 {
					nick := []string{"", "云帆", "北斗", "麦芽", "白夜", "零度", "星环"}[index]
					u = model.User{ID: uuid.NewString(), Username: fmt.Sprintf("ep_demo_%d", index), Nickname: nick,
						Email: fmt.Sprintf("ep_demo_%d@example.invalid", index), PasswordHash: "disabled"}
					if err := tx.Create(&u).Error; err != nil {
						return err
					}
				}
				if j == 0 {
					team.CaptainID = u.ID
				}
				reg.Roster = append(reg.Roster, rosterEntryOfUser(u.ID, &u))
				option.Members = append(option.Members, OverstatMember{UserID: u.ID, Name: lineupName(&u)})
				p := overstat.Player{ID: fmt.Sprint(9900010000 + int64(index)), Name: lineupName(&u), Team: name}
				data.Players = append(data.Players, p)
				plan.binding[p.ID] = u.ID
				if err := tx.Create(&model.OverstatPlayer{OverstatID: p.ID, Name: p.Name, Team: p.Team, UserID: u.ID, BoundBy: admin.ID}).Error; err != nil {
					return err
				}
			}
			if err := tx.Create(&team).Error; err != nil {
				return err
			}
			if err := tx.Create(&reg).Error; err != nil {
				return err
			}
			plan.options[team.ID] = option
			imp.Teams[name] = team.ID
			data.Teams = append(data.Teams, overstat.Team{Name: name})
		}
		legends := []string{"wraith", "pathfinder", "bangalore", "lifeline", "bloodhound", "horizon", "gibraltar"}
		rules := tournamentRules(&event)
		for n := 1; n <= data.Played; n++ {
			g := overstat.Game{Number: n}
			for i := range data.Teams {
				team := &data.Teams[i]
				place, kills := 1+i, 0
				if n < 8 {
					place, kills = 2-i, 2*(1-i)
				}
				points := rules.Points(place, kills)
				team.Kills += kills
				team.Score += points
				team.Places = append(team.Places, place)
				g.Teams = append(g.Teams, overstat.GameTeam{Name: team.Name, Placement: place, Kills: kills})
				for j := range data.Players {
					p := &data.Players[j]
					if p.Team != team.Name || j == 2 && n > 6 || j == 3 && n <= 6 {
						continue
					}
					x := overstat.GamePlayer{ID: p.ID, Team: p.Team, Name: p.Name, Legend: legends[j]}
					x.Score = points
					if j == 0 {
						x.Kills = kills
					}
					p.Score += x.Score
					p.Kills += x.Kills
					p.Games++
					p.TeamKills += kills
					p.Place += float64(place)
					g.Players = append(g.Players, x)
				}
			}
			data.Games = append(data.Games, g)
		}
		for i := range data.Players {
			data.Players[i].Place /= float64(data.Players[i].Games)
		}
		winner := imp.Teams[data.Teams[0].Name]
		data.Teams[0], data.Teams[1] = data.Teams[1], data.Teams[0] // Overstat 总表按分数，站内按赛点。
		imp.Fingerprint = overstatFingerprint(data)
		if err := tx.Create(imp).Error; err != nil {
			return err
		}
		if err := writeOverstatStandings(tx, plan, now); err != nil {
			return err
		}
		return tx.Model(&event).Updates(map[string]any{"champion_team_id": winner, "status": model.TStatusFinished}).Error
	})
	return event.ID, err
}

package service

import (
	"errors"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type MatchResultView struct {
	TeamID    string `json:"teamId"`
	TeamName  string `json:"teamName"`
	TeamTag   string `json:"teamTag"`
	LogoURL   string `json:"logoUrl"`
	Placement int    `json:"placement"`
	Kills     int    `json:"kills"`
	Points    int    `json:"points"`
}

type MatchView struct {
	ID           string            `json:"id"`
	TournamentID string            `json:"tournamentId"`
	MatchNumber  int               `json:"matchNumber"`
	MapName      string            `json:"mapName"`
	Status       string            `json:"status"`
	StartedAt    *time.Time        `json:"startedAt,omitempty"`
	FinishedAt   *time.Time        `json:"finishedAt,omitempty"`
	Results      []MatchResultView `json:"results"`
}

type ResultInput struct {
	TeamID    string `json:"teamId"`
	Placement int    `json:"placement"`
	Kills     int    `json:"kills"`
	// Legends 是这支队这局每人用的传奇（选填，2026-12-14 加）；和成绩一起整局覆盖。
	Legends []LegendPickInput `json:"legends,omitempty"`
}

// ListMatches 返回赛事所有单局（含已录入战绩）。
func (s *Service) ListMatches(tournamentID string) ([]*MatchView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	var matches []model.Match
	if err := s.DB.Preload("Results").
		Where("tournament_id = ?", t.ID).
		Order("match_number ASC").Find(&matches).Error; err != nil {
		return nil, err
	}
	return s.buildMatchViews(matches)
}

func (s *Service) buildMatchViews(matches []model.Match) ([]*MatchView, error) {
	teamIDs := make([]string, 0)
	for i := range matches {
		for _, result := range matches[i].Results {
			teamIDs = append(teamIDs, result.TeamID)
		}
	}
	teams, err := s.teamsByIDs(teamIDs)
	if err != nil {
		return nil, err
	}
	views := make([]*MatchView, 0, len(matches))
	for i := range matches {
		m := &matches[i]
		view := &MatchView{
			ID:           m.ID,
			TournamentID: m.TournamentID,
			MatchNumber:  m.MatchNumber,
			MapName:      mapDisplayName(m.MapName),
			Status:       string(m.Status),
			StartedAt:    m.StartedAt,
			FinishedAt:   m.FinishedAt,
			Results:      make([]MatchResultView, 0, len(m.Results)),
		}
		for _, result := range m.Results {
			item := MatchResultView{
				TeamID:    result.TeamID,
				Placement: result.Placement,
				Kills:     result.Kills,
				Points:    result.Points,
			}
			if team, ok := teams[result.TeamID]; ok {
				item.TeamName = team.Name
				item.TeamTag = team.Tag
				item.LogoURL = team.LogoURL
			}
			view.Results = append(view.Results, item)
		}
		views = append(views, view)
	}
	return views, nil
}

func (s *Service) teamsByIDs(ids []string) (map[string]*model.Team, error) {
	out := map[string]*model.Team{}
	unique := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return out, nil
	}
	var teams []model.Team
	if err := s.DB.Where("id IN ?", unique).Find(&teams).Error; err != nil {
		return nil, err
	}
	for i := range teams {
		out[teams[i].ID] = &teams[i]
	}
	return out, nil
}

// CreateMatch 管理员创建下一局。
func (s *Service) CreateMatch(adminID, tournamentID, mapName string) (*MatchView, error) {
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", tournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if t.Status != model.TStatusOngoing {
		return nil, Conflict("赛事尚未进入比赛阶段")
	}
	var maxNumber int
	if err := s.DB.Model(&model.Match{}).
		Where("tournament_id = ?", tournamentID).
		Select("COALESCE(MAX(match_number), 0)").Scan(&maxNumber).Error; err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	match := &model.Match{
		ID:           uuid.NewString(),
		TournamentID: t.ID,
		MatchNumber:  maxNumber + 1,
		// 地图归属：显式传的 mapName > 地图池第一张（波 P17 剔掉逐局排期后的口径）。
		MapName:   resolveMatchMap(&t, mapName),
		Status:    model.MatchLive,
		StartedAt: &now,
	}
	if err := s.DB.Create(match).Error; err != nil {
		return nil, err
	}
	s.InvalidateTournaments(t.ID)
	views, err := s.buildMatchViews([]model.Match{*match})
	if err != nil {
		return nil, err
	}
	s.publish(t.ID, "match", views[0])
	return views[0], nil
}

// SubmitResults 裁判录入单局 1-20 名与击杀数，重算积分榜并通过 SSE 广播。
func (s *Service) SubmitResults(adminID, matchID string, inputs []ResultInput) (*StandingsView, error) {
	var match model.Match
	if err := s.DB.First(&match, "id = ?", matchID).Error; err != nil {
		return nil, NotFound("单局不存在")
	}
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", match.TournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if t.Status != model.TStatusOngoing {
		return nil, Conflict("赛事尚未进入比赛阶段")
	}
	if len(inputs) == 0 {
		return nil, BadRequest("请至少录入一支队伍的成绩")
	}
	if len(inputs) > 20 {
		return nil, BadRequest("单局最多录入 20 支队伍")
	}

	var regs []model.Registration
	if err := s.DB.Where("tournament_id = ? AND status = ?", t.ID, model.RegConfirmed).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	confirmed := map[string]bool{}
	for _, reg := range regs {
		confirmed[reg.TeamID] = true
	}
	if len(confirmed) == 0 {
		return nil, Conflict("还没有已确认的队伍，无法录入成绩")
	}

	rules := tournamentRules(&t)
	placements := map[int]bool{}
	teamSeen := map[string]bool{}
	results := make([]model.MatchResult, 0, len(inputs))
	for _, input := range inputs {
		if input.TeamID == "" {
			return nil, BadRequest("队伍 ID 不能为空")
		}
		if !confirmed[input.TeamID] {
			return nil, BadRequest("队伍不在本局已确认名单中")
		}
		if teamSeen[input.TeamID] {
			return nil, BadRequest("同一支队伍不能重复录入")
		}
		teamSeen[input.TeamID] = true
		if input.Placement < 1 || input.Placement > 20 {
			return nil, BadRequest("名次需在 1-20 之间")
		}
		if placements[input.Placement] {
			return nil, BadRequest("名次 %d 重复录入", input.Placement)
		}
		placements[input.Placement] = true
		if input.Kills < 0 || input.Kills > 99 {
			return nil, BadRequest("击杀数需在 0-99 之间")
		}
		results = append(results, model.MatchResult{
			ID:           uuid.NewString(),
			MatchID:      match.ID,
			TournamentID: t.ID,
			TeamID:       input.TeamID,
			Placement:    input.Placement,
			Kills:        input.Kills,
			Points:       rules.Points(input.Placement, input.Kills),
		})
	}

	// 每人用的传奇（选填）：先校验完，再和成绩放进同一个事务。
	roster, err := s.legendRosterFor(t.ID, inputs)
	if err != nil {
		return nil, err
	}
	picks, err := buildLegendPicks(match.ID, t.ID, inputs, roster)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("match_id = ?", match.ID).Delete(&model.MatchResult{}).Error; err != nil {
			return err
		}
		if err := tx.Create(&results).Error; err != nil {
			return err
		}
		// 传奇跟成绩一样整局覆盖：重新提交时以这次填的为准。
		if err := tx.Where("match_id = ?", match.ID).Delete(&model.MatchLegendPick{}).Error; err != nil {
			return err
		}
		if len(picks) > 0 {
			if err := tx.Create(&picks).Error; err != nil {
				return err
			}
		}
		// 手填的成绩只更新积分榜，不算 ELO：ELO 要个人数据，只从 Overstat 的 CSV 算（2026-12-16 维护者定的）。
		return tx.Model(&model.Match{}).Where("id = ?", match.ID).Updates(map[string]any{
			"status":      model.MatchCompleted,
			"finished_at": now,
		}).Error
	})
	if err != nil {
		return nil, ErrFromDB(err, "录入成绩失败（整场已回滚）")
	}
	// 成绩变了：单赛事积分榜、积分中心与列表（RoundsPlayed）全部失效。
	s.InvalidateTournaments(t.ID)

	standings, err := s.ComputeStandings(t.ID)
	if err != nil {
		return nil, err
	}

	finished := false
	if standings.Champion != nil {
		finished = true
		if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
			Updates(map[string]any{
				"status":           model.TStatusFinished,
				"champion_team_id": standings.Champion.ID,
			}).Error; err != nil {
			return nil, err
		}
		standings.Status = string(model.TStatusFinished)
	} else if t.Format == model.FormatPoints && t.TotalMatches > 0 && standings.RoundsPlayed >= t.TotalMatches {
		finished = true
		if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
			Update("status", model.TStatusFinished).Error; err != nil {
			return nil, err
		}
		standings.Status = string(model.TStatusFinished)
	}

	s.publish(t.ID, "standings", standings)
	// 波 P81：match 事件广播——录分后赛程/对局战绩 tab 实时刷新
	//（此前只广播 standings，对局卡要等手动重取才换成绩）。
	if views, err := s.buildMatchViews([]model.Match{match}); err == nil && len(views) > 0 {
		s.publish(t.ID, "match", views[0])
	}
	if finished {
		if view, _, err := s.TournamentDetail(t.ID, adminID); err == nil {
			s.publishTournamentEvent(t.ID, "tournament", view)
		}
	}

	// 单局结算通知：给所有已确认队伍的队长发「第 N 局已结算」。
	s.notifyMatchSettled(&t, match.MatchNumber)
	return standings, nil
}

// DeleteMatch 允许管理员删局纠错。已发放 EP 的赛事只能重导完整赛果。
func (s *Service) DeleteMatch(adminID, matchID string) error {
	var match model.Match
	if err := s.DB.First(&match, "id = ?", matchID).Error; err != nil {
		return NotFound("单局不存在")
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		// 与结算使用同一行锁，等待中的删除也必须看到刚刚提交的结算记录。
		_, settled, err := lockEPEvent(tx, match.TournamentID)
		if err != nil {
			return err
		}
		if settled {
			return Conflict(epSourceLocked)
		}
		if err := tx.Where("match_id = ?", match.ID).Delete(&model.MatchResult{}).Error; err != nil {
			return err
		}
		if err := tx.Where("match_id = ?", match.ID).Delete(&model.MatchLegendPick{}).Error; err != nil {
			return err
		}
		return tx.Delete(&match).Error
	})
	if err == nil {
		s.InvalidateTournaments(match.TournamentID)
		// 波 P81：删除广播——前端 handleMatch 不看载荷直接 invalidate qk.matches，
		// 赛程 tab 实时摘掉对局卡。
		s.publish(match.TournamentID, "match", map[string]any{"deleted": true, "id": match.ID})
	}
	return err
}

var errNoResults = errors.New("no results")

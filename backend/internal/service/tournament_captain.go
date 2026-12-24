package service

import (
	"fmt"
	"log"
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 波 P11：队长通道（娱乐 / 竞技场的轻量办赛闭环）。
//
// 状态机设计（爸爸 2026-12-19 口径）：
//   队长建赛 / 申请通过 → 报名中（不再经过「筹备中」）
//   → 报满 maxTeams 自动截止（maybeCloseRegistrationFull）
//   → 到开赛时间定时任务自动进行中（jobs.go 原有）
//   → 队长记分（CreateMatchForCaptain / SubmitResultsForCaptain，简化计分：
//      名次 + 击杀，积分公式复用 tournamentRules.Points）
//   → 最后一局录完自动结算冠军；没打满的局数由队长手动「结束比赛」收尾。
//
// 记分 / 结束的归属闸统一按 tournaments.created_by：谁建的赛谁记分，
// 管理端/admin 路由不受影响（那边本来就是管理员通道）。

// NotifyTournamentFinished 是「队长确认结束比赛」的站内通知类型。
const NotifyTournamentFinished = "tournament_finished"

// initialTournamentStatus 建赛初始状态：社区娱乐 / 竞技场由队长直接拉起，
// 建完即报名中；其余（官方赛、后台手动建赛、大逃杀社区赛）仍先筹备中。
func initialTournamentStatus(kind model.TournamentKind, mode model.TournamentMode) model.TournamentStatus {
	if kind == model.KindCommunity && (mode == model.ModeCasual || mode == model.ModeArena) {
		return model.TStatusRegistering
	}
	return model.TStatusDraft
}

// captainTeamIDs 返回一个用户当队长的所有战队：teams.captain_id 直挂 +
// team_members 里的 captain 行（两条来源和队级邀请同一口径）。
func (s *Service) captainTeamIDs(userID string) ([]string, error) {
	seen := map[string]bool{}
	ids := make([]string, 0, 2)
	var direct []string
	if err := s.DB.Model(&model.Team{}).
		Where("captain_id = ?", userID).
		Pluck("id", &direct).Error; err != nil {
		return nil, err
	}
	for _, id := range direct {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	var memberRows []string
	if err := s.DB.Model(&model.TeamMember{}).
		Where("user_id = ? AND role = ?", userID, "captain").
		Pluck("team_id", &memberRows).Error; err != nil {
		return nil, err
	}
	for _, id := range memberRows {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// autoRegisterCaptainTeam 建赛后把队长的战队静默加进报名（波 P11 第 7 条）：
// 队长建赛不用自己邀请自己。失败只记日志，不挡建赛本身。
func (s *Service) autoRegisterCaptainTeam(t *model.Tournament, userID string) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return
	}
	teamIDs, err := s.captainTeamIDs(userID)
	if err != nil || len(teamIDs) == 0 {
		return
	}
	// 波 P43：已报名判定一次 IN 查完（之前逐队一次 COUNT）。
	registered := map[string]bool{}
	var existing []model.Registration
	if err := s.DB.Select("team_id").
		Where("tournament_id = ? AND team_id IN ?", t.ID, teamIDs).
		Find(&existing).Error; err == nil {
		for _, r := range existing {
			registered[r.TeamID] = true
		}
	}
	for _, teamID := range teamIDs {
		if registered[teamID] {
			continue
		}
		if _, regErr := s.adminRegisterTeam(&user, t.ID, teamID, ""); regErr != nil {
			log.Printf("captain: auto-register team %s into %s: %v", teamID, t.ID, regErr)
		}
	}
}

// maybeCloseRegistrationFull 报名满员自动截止（波 P11 第 8 条）：
// 已确认占用达到形态配额就把报名中切到「报名已截止」，不用干等
// 开赛前 3 小时的定时闸。退赛退到空位也不会自动回开——截止是单向门。
// 波 P25：配额按形态算——teams 数正选队、solo/mixed 按人数（队占 3 人）。
func (s *Service) maybeCloseRegistrationFull(t *model.Tournament) {
	if t == nil || t.Status != model.TStatusRegistering || t.MaxTeams <= 0 {
		return
	}
	// 波 P16：截止时间模式不因报满而截止——报满转候补，审核剔除释放席位后
	// 后面的人还能继续报、候补还能继续补；只有 fill（报满截止）模式才走这道单向门。
	if t.RegistrationMode == RegModeDeadline {
		return
	}
	teamConfirmed, soloConfirmed, err := confirmedEntryBreakdown(s, t.ID)
	if err != nil {
		return
	}
	used := usedEntryCapacity(t, teamConfirmed, soloConfirmed)
	if used < entryCapacity(t) {
		return
	}
	if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
		Update("status", model.TStatusCheckin).Error; err != nil {
		log.Printf("captain: close registration %s: %v", t.ID, err)
		return
	}
	s.publishTournament(t.ID)
}

// authorizeCaptainScorer 记分 / 结束的归属闸：建赛人本人。
func (s *Service) authorizeCaptainScorer(t *model.Tournament, actor *model.User) error {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return Unauthorized("请先登录")
	}
	if actor.ID != t.CreatedBy {
		return Forbidden("只有创建这场赛事的队长能记分 / 结束比赛")
	}
	return nil
}

// CreateMatchForCaptain 队长开下一局（波 P11 第 8 条：简化计分的开局）。
func (s *Service) CreateMatchForCaptain(actor *model.User, tournamentID, mapName string) (*MatchView, error) {
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", tournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if err := s.authorizeCaptainScorer(&t, actor); err != nil {
		return nil, err
	}
	return s.CreateMatch(actor.ID, t.ID, mapName)
}

// SubmitResultsForCaptain 队长录入单局成绩：名次 + 击杀，积分公式与
// 管理端同一条（tournamentRules.Points），录完同样自动算积分榜 / 冠军。
func (s *Service) SubmitResultsForCaptain(actor *model.User, matchID string, inputs []ResultInput) (*StandingsView, error) {
	var match model.Match
	if err := s.DB.First(&match, "id = ?", matchID).Error; err != nil {
		return nil, NotFound("单局不存在")
	}
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", match.TournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if err := s.authorizeCaptainScorer(&t, actor); err != nil {
		return nil, err
	}
	return s.SubmitResults(actor.ID, match.ID, inputs)
}

// FinishTournamentByCaptain 队长确认结束比赛（波 P11 第 8 条收尾）：
// 冠军按当前积分榜第一名落库（没有积分榜就留空），状态切已结束，
// 并通知所有已确认队伍的队长。
func (s *Service) FinishTournamentByCaptain(actor *model.User, tournamentID string) (*TournamentView, error) {
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", tournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if err := s.authorizeCaptainScorer(&t, actor); err != nil {
		return nil, err
	}
	if t.Status != model.TStatusOngoing && t.Status != model.TStatusCheckin {
		return nil, Conflict("比赛还没开打或已经结束，不用手动收尾")
	}
	standings, err := s.ComputeStandings(t.ID)
	if err != nil {
		return nil, err
	}
	updates := map[string]any{"status": model.TStatusFinished}
	championID := ""
	if standings != nil && standings.Champion != nil {
		championID = standings.Champion.ID
	} else if standings != nil && len(standings.Rows) > 0 {
		// 手动收尾时赛事还挂 ongoing，Champion 标记要等 finished 之后才打；
		// 直接取积分榜第一名（Rows 已按总分排好序）。
		championID = standings.Rows[0].TeamID
	}
	if championID != "" {
		updates["champion_team_id"] = championID
	}
	if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "结束比赛失败")
	}
	t.Status = model.TStatusFinished
	if championID != "" {
		t.ChampionTeamID = championID
	}
	s.InvalidateTournaments(t.ID)

	// 通知已确认队伍的队长：比赛已结束，成绩以积分榜为准。
	var regs []model.Registration
	if err := s.DB.Preload("Team").
		Where("tournament_id = ? AND status = ?", t.ID, model.RegConfirmed).
		Find(&regs).Error; err == nil {
		notified := map[string]bool{}
		for i := range regs {
			if regs[i].Team == nil {
				continue
			}
			captain := regs[i].Team.CaptainID
			if captain == "" || notified[captain] {
				continue
			}
			notified[captain] = true
			s.notify(captain, NotifyTournamentFinished, "比赛已结束",
				fmt.Sprintf("「%s」已由队长确认结束，最终成绩以赛事积分榜为准。", t.Title),
				"/tournaments/"+t.ID)
		}
	}

	view, _, err := s.TournamentDetail(t.ID, actor.ID)
	if err != nil {
		return nil, err
	}
	s.publishTournamentEvent(t.ID, "tournament", view)
	return view, nil
}

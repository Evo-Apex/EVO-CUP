package service

import (
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// NotifyTournamentTeamInvite 是战队级赛事邀请的站内通知类型（波 P10）：
// 主办发出邀请时发给对方队长；对方回应时发回主办。
const NotifyTournamentTeamInvite = "tournament_team_invite"

// TournamentInviteBrief 是邀请行里带的赛事最小信息。
type TournamentInviteBrief struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Mode     string    `json:"mode"`
	StartsAt time.Time `json:"startsAt"`
	Status   string    `json:"status"`
}

// TournamentTeamInviteView 是队邀的一行（前台邀请弹窗与回显共用）。
type TournamentTeamInviteView struct {
	ID           string                 `json:"id"`
	TournamentID string                 `json:"tournamentId"`
	TeamID       string                 `json:"teamId"`
	Status       string                 `json:"status"`
	CreatedAt    time.Time              `json:"createdAt"`
	Tournament   *TournamentInviteBrief `json:"tournament,omitempty"`
	Team         *TeamBrief             `json:"team,omitempty"`
}

// inviteView 把模型行投影成视图：两关联缺哪边留空哪边，不炸。
func (s *Service) inviteView(row *model.TournamentTeamInvite) *TournamentTeamInviteView {
	out := &TournamentTeamInviteView{
		ID:           row.ID,
		TournamentID: row.TournamentID,
		TeamID:       row.TeamID,
		Status:       row.Status,
		CreatedAt:    row.CreatedAt,
	}
	if row.Tournament != nil {
		out.Tournament = &TournamentInviteBrief{
			ID:       row.Tournament.ID,
			Title:    row.Tournament.Title,
			Mode:     string(modeOrDefault(row.Tournament.Mode)),
			StartsAt: row.Tournament.StartsAt,
			Status:   string(row.Tournament.Status),
		}
	}
	if row.Team != nil {
		out.Team = briefFromTeam(row.Team)
	}
	return out
}

// CreateTeamTournamentInvite 主办邀请一支队（波 P10）：闸走 organizer 归属线
// （loadOrgTournament 同一条：staff 全开 / 队长看自己办的赛事）；队要存在、
// 没报过名、没有挂着的同队邀请。发出后给对方队长一条站内通知。
func (s *Service) CreateTeamTournamentInvite(actor *model.User, tournamentID, teamID string) (*TournamentTeamInviteView, error) {
	t, err := s.loadOrgTournament(actor, tournamentID)
	if err != nil {
		return nil, err
	}
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		return nil, BadRequest("请选择要邀请的战队")
	}
	var team model.Team
	if err := s.DB.First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	var registered int64
	if err := s.DB.Model(&model.Registration{}).
		Where("tournament_id = ? AND team_id = ?", tournamentID, teamID).
		Count(&registered).Error; err != nil {
		return nil, ErrFromDB(err, "检查报名失败")
	}
	if registered > 0 {
		return nil, Conflict("这支队已经报过名了")
	}
	var pending int64
	if err := s.DB.Model(&model.TournamentTeamInvite{}).
		Where("tournament_id = ? AND team_id = ? AND status = ?", tournamentID, teamID, model.TeamInvitePending).
		Count(&pending).Error; err != nil {
		return nil, ErrFromDB(err, "检查邀请失败")
	}
	if pending > 0 {
		return nil, Conflict("已经邀请过这支队，等对方队长回应")
	}
	row := &model.TournamentTeamInvite{
		ID:           uuid.NewString(),
		TournamentID: tournamentID,
		TeamID:       teamID,
		InvitedBy:    actor.ID,
		Status:       model.TeamInvitePending,
	}
	row.CreatedAt = time.Now().UTC()
	row.UpdatedAt = row.CreatedAt
	if err := s.DB.Create(row).Error; err != nil {
		return nil, ErrFromDB(err, "创建邀请失败")
	}
	// 通知对方队长：邀请是要回应的决定，进邀请弹窗的队列。
	var inviter model.User
	_ = s.DB.First(&inviter, "id = ?", actor.ID).Error
	s.notifyTeamCaptains(&team, inviter.Username, t, tournamentID)

	row.Tournament = t
	row.Team = &team
	return s.inviteView(row), nil
}

// MyTournamentTeamInvites 是「我当队长的队」收挂着的赛事邀请：邀请弹窗的队列源。
// 队长身份双信号：teams.captain_id 指着本人，或 team_members 挂着 captain 行。
func (s *Service) MyTournamentTeamInvites(user *model.User) ([]*TournamentTeamInviteView, error) {
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	teamSet := map[string]bool{}
	var captainTeams []model.Team
	if err := s.DB.Where("captain_id = ?", user.ID).Find(&captainTeams).Error; err != nil {
		return nil, ErrFromDB(err, "读取我的战队失败")
	}
	for _, team := range captainTeams {
		teamSet[team.ID] = true
	}
	var rows []model.TeamMember
	if err := s.DB.Where("user_id = ? AND role = ?", user.ID, model.MemberCaptain).
		Find(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取我的战队失败")
	}
	for _, row := range rows {
		teamSet[row.TeamID] = true
	}
	if len(teamSet) == 0 {
		return nil, nil
	}
	teamIDs := make([]string, 0, len(teamSet))
	for id := range teamSet {
		teamIDs = append(teamIDs, id)
	}
	var invites []model.TournamentTeamInvite
	if err := s.DB.Preload("Tournament").Preload("Team").
		Where("team_id IN ? AND status = ?", teamIDs, model.TeamInvitePending).
		Order("created_at ASC").
		Find(&invites).Error; err != nil {
		return nil, ErrFromDB(err, "读取赛事邀请失败")
	}
	out := make([]*TournamentTeamInviteView, 0, len(invites))
	for i := range invites {
		out = append(out, s.inviteView(&invites[i]))
	}
	return out, nil
}

// RespondTournamentTeamInvite 队长回应赛事邀请：接受走报名（AdminRegisterTeam
// 同一条线，审核闸 / 人数闸都在里面），拒绝只翻状态留痕；两种回应都通知主办。
func (s *Service) RespondTournamentTeamInvite(user *model.User, inviteID string, accept bool) (*TournamentTeamInviteView, error) {
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	if _, err := uuid.Parse(inviteID); err != nil {
		return nil, NotFound("邀请不存在")
	}
	var invite model.TournamentTeamInvite
	if err := s.DB.Preload("Team").Preload("Tournament").First(&invite, "id = ?", inviteID).Error; err != nil {
		return nil, NotFound("邀请不存在")
	}
	if invite.Status != model.TeamInvitePending {
		return nil, Conflict("这条邀请已经回应过了")
	}
	// 回应闸：被邀战队的队长（captain_id 或 member 行 captain，与波 P9 验真同口径）。
	owned, err := s.teamCaptainOf(user.ID, invite.TeamID)
	if err != nil {
		return nil, err
	}
	if !owned {
		return nil, Forbidden("只有这支队的队长才能回应")
	}
	if accept {
		if _, err := s.AdminRegisterTeam(user, invite.TournamentID, invite.TeamID, ""); err != nil {
			return nil, err
		}
		invite.Status = model.TeamInviteAccepted
	} else {
		invite.Status = model.TeamInviteDeclined
	}
	invite.UpdatedAt = time.Now().UTC()
	if err := s.DB.Save(&invite).Error; err != nil {
		return nil, ErrFromDB(err, "保存回应失败")
	}
	teamName := invite.TeamID
	if invite.Team != nil {
		teamName = invite.Team.Name
	}
	tournamentName := invite.TournamentID
	if invite.Tournament != nil {
		tournamentName = invite.Tournament.Title
	}
	if accept {
		s.notify(invite.InvitedBy, NotifyTournamentTeamInvite,
			"赛事邀请已接受",
			fmt.Sprintf("战队「%s」接受了邀请，报名了「%s」", teamName, tournamentName),
			"/tournaments/"+invite.TournamentID)
	} else {
		s.notify(invite.InvitedBy, NotifyTournamentTeamInvite,
			"赛事邀请已拒绝",
			fmt.Sprintf("战队「%s」拒绝了「%s」的邀请", teamName, tournamentName),
			"/tournaments/"+invite.TournamentID)
	}
	return s.inviteView(&invite), nil
}

// OrgTournamentTeamInvites 是一场赛事的邀请清单（主办视角）：待回应的排前面。
func (s *Service) OrgTournamentTeamInvites(actor *model.User, tournamentID string) ([]*TournamentTeamInviteView, error) {
	if _, err := s.loadOrgTournament(actor, tournamentID); err != nil {
		return nil, err
	}
	var invites []model.TournamentTeamInvite
	if err := s.DB.Preload("Tournament").Preload("Team").
		Where("tournament_id = ?", tournamentID).
		Order("CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC").
		Find(&invites).Error; err != nil {
		return nil, ErrFromDB(err, "读取邀请清单失败")
	}
	out := make([]*TournamentTeamInviteView, 0, len(invites))
	for i := range invites {
		out = append(out, s.inviteView(&invites[i]))
	}
	return out, nil
}

// teamCaptainOf 判断 user 是不是 teamID 的队长：member 行 captain 或 captain_id 指着本人。
func (s *Service) teamCaptainOf(userID, teamID string) (bool, error) {
	var rows int64
	if err := s.DB.Model(&model.TeamMember{}).
		Where("user_id = ? AND team_id = ? AND role = ?", userID, teamID, model.MemberCaptain).
		Count(&rows).Error; err != nil {
		return false, ErrFromDB(err, "检查队长身份失败")
	}
	if rows > 0 {
		return true, nil
	}
	var teams int64
	if err := s.DB.Model(&model.Team{}).
		Where("id = ? AND captain_id = ?", teamID, userID).
		Count(&teams).Error; err != nil {
		return false, ErrFromDB(err, "检查队长身份失败")
	}
	return teams > 0, nil
}

// notifyTeamCaptains 给战队队长发一条赛事邀请通知：captain_id 与 member 行 captain 去重后逐个发。
func (s *Service) notifyTeamCaptains(team *model.Team, actorName string, tournament *model.Tournament, tournamentID string) {
	targets := map[string]bool{}
	if team.CaptainID != "" {
		targets[team.CaptainID] = true
	}
	var rows []model.TeamMember
	if err := s.DB.Where("team_id = ? AND role = ?", team.ID, model.MemberCaptain).
		Find(&rows).Error; err == nil {
		for _, row := range rows {
			targets[row.UserID] = true
		}
	}
	title := tournamentID
	if tournament != nil {
		title = tournament.Title
	}
	for uid := range targets {
		s.notify(uid, NotifyTournamentTeamInvite,
			"赛事邀请",
			fmt.Sprintf("%s 邀请战队「%s」参加「%s」，去回应", actorName, team.Name, title),
			"/tournaments/"+tournamentID)
	}
}

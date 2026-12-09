package service

import (
	"errors"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

const (
	adminListDefault = 100
	adminListMax     = 200
	adminRecentLimit = 8
	adminRecentTours = 10
)

// AdminRecentRegistration 是后台总览里的“最近报名”条目。
type AdminRecentRegistration struct {
	TeamName        string    `json:"teamName"`
	TournamentTitle string    `json:"tournamentTitle"`
	Status          string    `json:"status"`
	CreatedAt       time.Time `json:"createdAt"`
}

// AdminStatusCount 是报名状态分布的一行。
type AdminStatusCount struct {
	Status string `json:"status"`
	Count  int64  `json:"count"`
}

// AdminStats 是管理后台首页的数据看板。
type AdminStats struct {
	Users               int64                     `json:"users"`
	Teams               int64                     `json:"teams"`
	Tournaments         int64                     `json:"tournaments"`
	Registrations       int64                     `json:"registrations"`
	News                int64                     `json:"news"`
	Ongoing             int64                     `json:"ongoing"`
	Waitlist            int64                     `json:"waitlist"`
	RecentRegistrations []AdminRecentRegistration `json:"recentRegistrations"`
	StatusBreakdown     []AdminStatusCount        `json:"statusBreakdown"`
}

// AdminRegistrationView 在 RegistrationView 之上补上赛事归属，方便后台跨赛事查看。
// 嵌入结构体在 JSON 里会被摊平，因此字段与 RegistrationView 完全兼容。
type AdminRegistrationView struct {
	RegistrationView
	TournamentID    string `json:"tournamentId"`
	TournamentTitle string `json:"tournamentTitle"`
}

// AdminStats 汇总后台看板所需的计数。
func (s *Service) AdminStats() (*AdminStats, error) {
	stats := &AdminStats{
		RecentRegistrations: make([]AdminRecentRegistration, 0, adminRecentLimit),
		StatusBreakdown:     make([]AdminStatusCount, 0, 5),
	}

	counts := []struct {
		target *int64
		model  any
		where  string
		args   []any
	}{
		{&stats.Users, &model.User{}, "", nil},
		{&stats.Teams, &model.Team{}, "", nil},
		{&stats.Tournaments, &model.Tournament{}, "", nil},
		{&stats.Registrations, &model.Registration{}, "", nil},
		{&stats.News, &model.NewsPost{}, "", nil},
		{&stats.Ongoing, &model.Tournament{}, "status = ?", []any{model.TStatusOngoing}},
		{&stats.Waitlist, &model.Registration{}, "status = ?", []any{model.RegWaitlist}},
	}
	for _, item := range counts {
		query := s.DB.Model(item.model)
		if item.where != "" {
			query = query.Where(item.where, item.args...)
		}
		if err := query.Count(item.target).Error; err != nil {
			return nil, err
		}
	}

	var recent []AdminRecentRegistration
	if err := s.DB.Table("registrations").
		Select("teams.name AS team_name, tournaments.title AS tournament_title, registrations.status AS status, registrations.created_at AS created_at").
		Joins("LEFT JOIN teams ON teams.id = registrations.team_id").
		Joins("LEFT JOIN tournaments ON tournaments.id = registrations.tournament_id").
		Order("registrations.created_at DESC").
		Limit(adminRecentLimit).
		Scan(&recent).Error; err != nil {
		return nil, err
	}
	if recent != nil {
		stats.RecentRegistrations = recent
	}

	var breakdown []AdminStatusCount
	if err := s.DB.Model(&model.Registration{}).
		Select("status AS status, COUNT(*) AS count").
		Group("status").
		Order("count DESC, status ASC").
		Scan(&breakdown).Error; err != nil {
		return nil, err
	}
	if breakdown != nil {
		stats.StatusBreakdown = breakdown
	}
	return stats, nil
}

// AdminUsers 返回用户列表；q 同时匹配用户名、邮箱与 EA ID。
func (s *Service) AdminUsers(q string, limit int) ([]*model.User, error) {
	query := s.DB.Model(&model.User{})
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + strings.ToLower(keyword) + "%"
		query = query.Where("LOWER(username) LIKE ? OR LOWER(email) LIKE ? OR LOWER(ea_id) LIKE ?", like, like, like)
	}
	var users []model.User
	if err := query.Order("created_at DESC").Limit(normalizeAdminLimit(limit)).Find(&users).Error; err != nil {
		return nil, err
	}
	out := make([]*model.User, 0, len(users))
	for i := range users {
		out = append(out, &users[i])
	}
	return out, nil
}

// AdminUpdateUserRole 调整用户角色；管理员不能把自己降级。
func (s *Service) AdminUpdateUserRole(actor *model.User, userID, role string) (*model.User, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	next := model.Role(strings.ToLower(strings.TrimSpace(role)))
	switch next {
	case model.RolePlayer, model.RoleAdmin:
	default:
		return nil, BadRequest("未知角色：%s（可选 player / admin）", role)
	}

	var user model.User
	err := s.DB.First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("用户不存在")
	}
	if err != nil {
		return nil, err
	}
	if actor.ID == user.ID && next != model.RoleAdmin {
		return nil, BadRequest("不能把自己降级为普通玩家")
	}
	if user.Role != next {
		if err := s.DB.Model(&user).Update("role", next).Error; err != nil {
			return nil, ErrFromDB(err, "更新用户角色失败")
		}
		if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
			return nil, err
		}
	}
	return &user, nil
}

// AdminTeams 返回战队列表（含成员与邀请码）；q 匹配队名或缩写。
func (s *Service) AdminTeams(q string, limit int) ([]*TeamView, error) {
	query := s.DB.Model(&model.Team{}).Preload("Members.User")
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + strings.ToLower(keyword) + "%"
		query = query.Where("LOWER(name) LIKE ? OR LOWER(tag) LIKE ?", like, like)
	}
	var teams []model.Team
	if err := query.Order("created_at DESC").Limit(normalizeAdminLimit(limit)).Find(&teams).Error; err != nil {
		return nil, err
	}
	views := make([]*TeamView, 0, len(teams))
	for i := range teams {
		views = append(views, buildTeamView(&teams[i], true))
	}
	return views, nil
}

// AdminRegistrations 返回报名列表：给定赛事时复用现有 Registrations，
// 否则取最近 10 场赛事的报名并补上赛事归属。
func (s *Service) AdminRegistrations(tournamentID string) ([]*AdminRegistrationView, error) {
	out := make([]*AdminRegistrationView, 0)
	if strings.TrimSpace(tournamentID) != "" {
		t, err := s.loadTournament(tournamentID)
		if err != nil {
			return nil, err
		}
		items, err := s.registrations(t.ID, true)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			out = append(out, &AdminRegistrationView{
				RegistrationView: *item,
				TournamentID:     t.ID,
				TournamentTitle:  t.Title,
			})
		}
		return out, nil
	}

	var tournaments []model.Tournament
	if err := s.DB.Model(&model.Tournament{}).
		Order("starts_at DESC").Limit(adminRecentTours).Find(&tournaments).Error; err != nil {
		return nil, err
	}
	for i := range tournaments {
		t := &tournaments[i]
		items, err := s.registrations(t.ID, true)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			out = append(out, &AdminRegistrationView{
				RegistrationView: *item,
				TournamentID:     t.ID,
				TournamentTitle:  t.Title,
			})
		}
	}
	return out, nil
}

// normalizeAdminLimit 统一后台列表条数：默认 100，上限 200。
func normalizeAdminLimit(limit int) int {
	if limit <= 0 {
		return adminListDefault
	}
	if limit > adminListMax {
		return adminListMax
	}
	return limit
}

// AdminTournaments 返回全量赛事（含 draft/cancelled），供后台管理列表使用。
func (s *Service) AdminTournaments() ([]*TournamentView, error) {
	var list []model.Tournament
	if err := s.DB.Order("starts_at DESC").Find(&list).Error; err != nil {
		return nil, err
	}
	views := make([]*TournamentView, 0, len(list))
	for i := range list {
		view, _, err := s.TournamentDetail(list[i].ID, "")
		if err != nil {
			continue
		}
		views = append(views, view)
	}
	return views, nil
}

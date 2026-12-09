package service

import (
	"crypto/rand"
	"regexp"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	maxStartersPerTeam = 3
	maxMembersPerTeam  = 4 // 3 主力 + 1 替补
)

var teamTagPattern = regexp.MustCompile(`^[A-Z0-9]{2,5}$`)

type CreateTeamInput struct {
	Name        string `json:"name"`
	Tag         string `json:"tag"`
	LogoURL     string `json:"logoUrl"`
	Description string `json:"description"`
}

type TeamMemberView struct {
	UserID         string    `json:"userId"`
	Username       string    `json:"username"`
	EAID           string    `json:"eaId"`
	AvatarURL      string    `json:"avatarUrl"`
	RankTier       string    `json:"rankTier"`
	RankRP         int       `json:"rankRp"`
	PreferredRoles []string  `json:"preferredRoles"`
	Role           string    `json:"role"`
	JoinedAt       time.Time `json:"joinedAt"`
}

type TeamView struct {
	ID          string           `json:"id"`
	Name        string           `json:"name"`
	Tag         string           `json:"tag"`
	LogoURL     string           `json:"logoUrl"`
	Description string           `json:"description"`
	CaptainID   string           `json:"captainId"`
	InviteCode  string           `json:"inviteCode,omitempty"`
	MemberCount int              `json:"memberCount"`
	Members     []TeamMemberView `json:"members"`
	CreatedAt   time.Time        `json:"createdAt"`
}

func buildTeamView(team *model.Team, includeInvite bool) *TeamView {
	view := &TeamView{
		ID:          team.ID,
		Name:        team.Name,
		Tag:         team.Tag,
		LogoURL:     team.LogoURL,
		Description: team.Description,
		CaptainID:   team.CaptainID,
		MemberCount: len(team.Members),
		CreatedAt:   team.CreatedAt,
		Members:     make([]TeamMemberView, 0, len(team.Members)),
	}
	if includeInvite {
		view.InviteCode = team.InviteCode
	}
	for _, member := range team.Members {
		item := TeamMemberView{
			UserID:   member.UserID,
			Role:     string(member.Role),
			JoinedAt: member.JoinedAt,
		}
		if member.User != nil {
			item.Username = member.User.Username
			item.EAID = member.User.EAID
			item.AvatarURL = member.User.AvatarURL
			item.RankTier = member.User.RankTier
			item.RankRP = member.User.RankRP
			item.PreferredRoles = member.User.PreferredRoles
		}
		view.Members = append(view.Members, item)
	}
	return view
}

func isTeamMember(team *model.Team, userID string) bool {
	for _, member := range team.Members {
		if member.UserID == userID {
			return true
		}
	}
	return false
}

func isTeamCaptain(team *model.Team, userID string) bool {
	return team.CaptainID == userID
}

func countStarters(team *model.Team) int {
	n := 0
	for _, member := range team.Members {
		if member.Role != model.MemberSub {
			n++
		}
	}
	return n
}

func countSubs(team *model.Team) int {
	n := 0
	for _, member := range team.Members {
		if member.Role == model.MemberSub {
			n++
		}
	}
	return n
}

// CreateTeam 创建战队，并把创建者设为队长。
func (s *Service) CreateTeam(user *model.User, in CreateTeamInput) (*TeamView, error) {
	name := strings.TrimSpace(in.Name)
	tag := strings.ToUpper(strings.TrimSpace(in.Tag))

	if len([]rune(name)) < 3 || len([]rune(name)) > 24 {
		return nil, BadRequest("战队名称需为 3-24 个字符")
	}
	if !teamTagPattern.MatchString(tag) {
		return nil, BadRequest("战队缩写需为 2-5 位大写字母或数字")
	}
	if len(in.Description) > 280 {
		return nil, BadRequest("战队简介最多 280 字")
	}

	var count int64
	if err := s.DB.Model(&model.Team{}).Where("LOWER(name) = ?", strings.ToLower(name)).Count(&count).Error; err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, Conflict("战队名称已被占用")
	}

	team := &model.Team{
		ID:          uuid.NewString(),
		Name:        name,
		Tag:         tag,
		LogoURL:     strings.TrimSpace(in.LogoURL),
		Description: strings.TrimSpace(in.Description),
		CaptainID:   user.ID,
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		code, err := s.generateInviteCode(tx)
		if err != nil {
			return err
		}
		team.InviteCode = code
		if err := tx.Create(team).Error; err != nil {
			return err
		}
		return tx.Create(&model.TeamMember{
			ID:       uuid.NewString(),
			TeamID:   team.ID,
			UserID:   user.ID,
			Role:     model.MemberCaptain,
			JoinedAt: time.Now().UTC(),
		}).Error
	})
	if err != nil {
		return nil, ErrFromDB(err, "创建战队失败")
	}
	return s.TeamDetail(team.ID, user.ID)
}

func ErrFromDB(err error, fallback string) error {
	if err == nil {
		return nil
	}
	if appErr, ok := err.(*AppError); ok {
		return appErr
	}
	return E(500, "internal", "%s：%v", fallback, err)
}

func (s *Service) generateInviteCode(tx *gorm.DB) (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	for attempt := 0; attempt < 12; attempt++ {
		buf := make([]byte, 6)
		if _, err := rand.Read(buf); err != nil {
			return "", err
		}
		var b strings.Builder
		for _, v := range buf {
			b.WriteByte(alphabet[int(v)%len(alphabet)])
		}
		code := b.String()
		var count int64
		if err := tx.Model(&model.Team{}).Where("invite_code = ?", code).Count(&count).Error; err != nil {
			return "", err
		}
		if count == 0 {
			return code, nil
		}
	}
	return "", E(500, "internal", "邀请码生成失败，请重试")
}

// MyTeams 返回当前用户所在战队。
func (s *Service) MyTeams(userID string) ([]*TeamView, error) {
	var teams []model.Team
	err := s.DB.
		Preload("Members.User").
		Joins("JOIN team_members ON team_members.team_id = teams.id").
		Where("team_members.user_id = ?", userID).
		Order("teams.created_at ASC").
		Find(&teams).Error
	if err != nil {
		return nil, err
	}
	views := make([]*TeamView, 0, len(teams))
	for i := range teams {
		views = append(views, buildTeamView(&teams[i], true))
	}
	return views, nil
}

// TeamDetail 返回战队详情；邀请码仅对队内成员可见。
func (s *Service) TeamDetail(teamID, viewerID string) (*TeamView, error) {
	var team model.Team
	if err := s.DB.Preload("Members.User").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	return buildTeamView(&team, isTeamMember(&team, viewerID)), nil
}

// FindTeamByInviteCode 按邀请码查战队。
func (s *Service) FindTeamByInviteCode(code string) (*TeamView, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, BadRequest("请输入邀请码")
	}
	var team model.Team
	if err := s.DB.Preload("Members.User").Where("invite_code = ?", code).First(&team).Error; err != nil {
		return nil, NotFound("邀请码无效或战队已解散")
	}
	return buildTeamView(&team, false), nil
}

// JoinTeamByCode 用邀请码加入战队。
func (s *Service) JoinTeamByCode(userID, code string) (*TeamView, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, BadRequest("请输入邀请码")
	}
	var team model.Team
	if err := s.DB.Preload("Members").Where("invite_code = ?", code).First(&team).Error; err != nil {
		return nil, NotFound("邀请码无效或战队已解散")
	}
	if isTeamMember(&team, userID) {
		return nil, Conflict("你已在该战队中")
	}
	if len(team.Members) >= maxMembersPerTeam {
		return nil, Conflict("战队已满员（3 主力 + 1 替补）")
	}

	role := model.MemberMember
	if countStarters(&team) >= maxStartersPerTeam {
		role = model.MemberSub
	}
	member := model.TeamMember{
		ID:       uuid.NewString(),
		TeamID:   team.ID,
		UserID:   userID,
		Role:     role,
		JoinedAt: time.Now().UTC(),
	}
	if err := s.DB.Create(&member).Error; err != nil {
		return nil, Conflict("加入失败：你可能已在其他战队中，或该战队已满员")
	}
	return s.TeamDetail(team.ID, userID)
}

// UpdateMemberRole 队长调整队员定位/队长转移。
func (s *Service) UpdateMemberRole(actorID, teamID, targetUserID, role string) (*TeamView, error) {
	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if !isTeamCaptain(&team, actorID) {
		return nil, Forbidden("仅队长可调整队内角色")
	}
	memberRole := model.MemberRole(role)
	switch memberRole {
	case model.MemberCaptain, model.MemberMember, model.MemberSub:
	default:
		return nil, BadRequest("未知的队内角色")
	}

	var target *model.TeamMember
	for i := range team.Members {
		if team.Members[i].UserID == targetUserID {
			target = &team.Members[i]
			break
		}
	}
	if target == nil {
		return nil, NotFound("该玩家不在战队中")
	}

	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if memberRole == model.MemberCaptain {
			// 队长转让：原队长降为普通主力，目标升为队长。
			if err := tx.Model(&model.TeamMember{}).
				Where("team_id = ? AND user_id = ?", teamID, actorID).
				Update("role", model.MemberMember).Error; err != nil {
				return err
			}
			if err := tx.Model(&model.TeamMember{}).
				Where("team_id = ? AND user_id = ?", teamID, targetUserID).
				Update("role", model.MemberCaptain).Error; err != nil {
				return err
			}
			return tx.Model(&model.Team{}).Where("id = ?", teamID).
				Update("captain_id", targetUserID).Error
		}

		if memberRole != model.MemberSub && target.Role == model.MemberSub {
			if countStarters(&team) >= maxStartersPerTeam {
				return BadRequest("主力位已满（最多 3 名）")
			}
		}
		if memberRole == model.MemberSub && target.Role != model.MemberSub {
			if countSubs(&team) >= 1 {
				return BadRequest("替补位已满（最多 1 名）")
			}
			if countStarters(&team) <= 1 {
				return BadRequest("战队至少需要 1 名主力")
			}
		}
		return tx.Model(&model.TeamMember{}).
			Where("team_id = ? AND user_id = ?", teamID, targetUserID).
			Update("role", memberRole).Error
	})
	if err != nil {
		return nil, ErrFromDB(err, "调整队内角色失败")
	}
	return s.TeamDetail(teamID, actorID)
}

// RemoveTeamMember 队长移除成员，或成员自行退出。
func (s *Service) RemoveTeamMember(actorID, teamID, targetUserID string) error {
	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", teamID).Error; err != nil {
		return NotFound("战队不存在")
	}
	isCaptain := isTeamCaptain(&team, actorID)
	if !isCaptain && actorID != targetUserID {
		return Forbidden("仅队长可移除其他成员")
	}
	if !isTeamMember(&team, targetUserID) {
		return NotFound("该玩家不在战队中")
	}
	if targetUserID == team.CaptainID && len(team.Members) > 1 {
		return BadRequest("队长请先转让队长身份，或让所有队员先离队")
	}

	return s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("team_id = ? AND user_id = ?", teamID, targetUserID).
			Delete(&model.TeamMember{}).Error; err != nil {
			return err
		}
		if targetUserID == team.CaptainID {
			return tx.Where("id = ?", teamID).Delete(&model.Team{}).Error
		}
		return nil
	})
}

// ListTeams 返回社区战队名册（公开信息，不含邀请码）。
func (s *Service) ListTeams(limit int) ([]*TeamView, error) {
	if limit <= 0 {
		limit = 12
	}
	if limit > 50 {
		limit = 50
	}
	var teams []model.Team
	if err := s.DB.Preload("Members.User").
		Order("created_at ASC").Limit(limit).Find(&teams).Error; err != nil {
		return nil, err
	}
	views := make([]*TeamView, 0, len(teams))
	for i := range teams {
		views = append(views, buildTeamView(&teams[i], false))
	}
	return views, nil
}

// TeamMembersByIDs 批量读取团队用于赛事展示。
func (s *Service) loadTeamsByIDs(ids []string) (map[string]*model.Team, error) {
	out := map[string]*model.Team{}
	if len(ids) == 0 {
		return out, nil
	}
	var teams []model.Team
	if err := s.DB.Preload("Members.User").Where("id IN ?", ids).Find(&teams).Error; err != nil {
		return nil, err
	}
	for i := range teams {
		out[teams[i].ID] = &teams[i]
	}
	return out, nil
}

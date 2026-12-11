package service

import (
	"crypto/rand"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	maxStartersPerTeam = 3
	maxMembersPerTeam  = 4 // 3 主力 + 1 替补
)

var (
	teamTagPattern = regexp.MustCompile(`^[A-Z0-9]{2,5}$`)
	// teamNamePattern 是 v22 起的建队队名口径：3-24 位纯英文字母。
	//
	// 为什么收紧成 ASCII 字母：队名与缩写会原样进赛事记分表、直播字幕和
	// 对外公布的对阵图，中文与 emoji 在这三处都会糊成方块；而且纯字母让
	// 「重名判定」不必再处理全角/半角、繁简、变体选择符这些归一化黑洞。
	teamNamePattern = regexp.MustCompile(`^[A-Za-z]{3,24}$`)
)

// teamNameLettersMessage 是队名不合规时给用户的原话，handler / 前端都直接展示，
// 不要再拼裸正则：玩家看不懂 ^[A-Za-z]{3,24}$。
const teamNameLettersMessage = "战队名只能包含英文字母，3-24 位"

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
	RankTierLabel  string    `json:"rankTierLabel"`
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
	// VerifyStatus / VerifyNote 是赛事组对战队资料（队名/缩写/队徽）的审核结论。
	// 前端据此决定「能不能报名」以及给队长显示哪一句驳回理由。
	VerifyStatus model.VerifyStatus `json:"verifyStatus"`
	VerifyNote   string             `json:"verifyNote"`
	CreatedAt    time.Time          `json:"createdAt"`
}

func buildTeamView(team *model.Team, includeInvite bool) *TeamView {
	view := &TeamView{
		ID:           team.ID,
		Name:         team.Name,
		Tag:          team.Tag,
		LogoURL:      team.LogoURL,
		Description:  team.Description,
		CaptainID:    team.CaptainID,
		MemberCount:  len(team.Members),
		VerifyStatus: team.VerifyStatus,
		VerifyNote:   team.VerifyNote,
		CreatedAt:    team.CreatedAt,
		Members:      make([]TeamMemberView, 0, len(team.Members)),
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
			item.RankTier = string(member.User.RankTier)
			item.RankTierLabel = member.User.RankTier.Label()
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

// isTeamApproved 判断战队是否已通过赛事组审核。
//
// 抽成函数而不是到处写 team.VerifyStatus == approved：
// 「能不能建队 / 能不能被申请 / 能不能报名」三处都读同一个结论，
// 以后要加「临时冻结」之类的状态，只需要改这里。
func isTeamApproved(team *model.Team) bool {
	return team != nil && team.VerifyStatus == model.VerifyApproved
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
//
// v22 起建队有三道硬闸门，顺序就是用户会依次撞上的顺序：
//  1. 必须登录 —— 没有身份，队长归属无从写起；
//  2. 选手资料必须已通过赛事组审核 —— 社区赛先核对 EA ID / 段位截图，
//     没核对过的人建出来的队不能进报名池，不如在创建这一步就挡住；
//  3. 队名 3-24 位纯英文字母、缩写 2-5 位大写字母或数字 —— 见 teamNamePattern。
//
// 新队一律落 pending（待赛事组审核）：队名/缩写本身就是审核项，
// 只有 approved 的战队才能被申请加入、才能报名。
func (s *Service) CreateTeam(user *model.User, in CreateTeamInput) (*TeamView, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if user.VerifyStatus != model.VerifyApproved {
		return nil, Forbidden("请先完成选手资料审核")
	}
	name, err := normalizeTeamName(in.Name)
	if err != nil {
		return nil, err
	}
	tag, err := normalizeTeamTag(in.Tag)
	if err != nil {
		return nil, err
	}
	// 队徽在建队时就走和 PATCH 同一套白名单：它最终会进 <img src>，
	// 建队口子不校验等于给伪协议开一条绕过路径。
	logo, err := normalizeTeamLogoURL(in.LogoURL)
	if err != nil {
		return nil, err
	}
	description, err := normalizeTeamDescription(in.Description)
	if err != nil {
		return nil, err
	}
	// 一人一队：已经在队里的人再建一支，会让报名归属、观战互斥、队长判定
	// 全部变成「看他当时点的哪个页面」。这里直接拦住，比事后合并数据便宜得多。
	if current, err := s.userTeamOf(user.ID); err != nil {
		return nil, err
	} else if current != nil {
		return nil, Conflict("你已加入「%s」，请先退出原战队再建队", current.Name)
	}

	var count int64
	if err := s.DB.Model(&model.Team{}).Where("LOWER(name) = ?", strings.ToLower(name)).Count(&count).Error; err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, Conflict("战队名称已被占用")
	}

	team := &model.Team{
		ID:           uuid.NewString(),
		Name:         name,
		Tag:          tag,
		LogoURL:      logo,
		Description:  description,
		CaptainID:    user.ID,
		VerifyStatus: model.VerifyPending,
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		code, err := s.generateInviteCode(tx)
		if err != nil {
			return err
		}
		// InviteCode 列仍是 not null + unique：入队流程已改成申请制，
		// 但历史数据与旧接口（JoinTeamByCode）还要能查到它，所以照旧生成。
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
//
// Deprecated: 邀请码入队已由「申请 → 队长审批」取代（见 team_apply.go），
// 路由 /api/invite-codes/:code 不再挂载。函数与下方 JoinTeamByCode 保留，
// 是因为历史数据、旧客户端与既有单测还在引用它们；新代码请走 ApplyToTeam。
//
// 返回的是「预览视图」：只有队名/标签/简介/人数，不带成员名单。
// 这个接口不需要登录，如果连阵容一起返回，就等于把 6 位邀请码变成了
// 「枚举全站战队 + 拿到每个队员 EA ID」的入口。
func (s *Service) FindTeamByInviteCode(code string) (*TeamView, error) {
	code = normalizeInviteCode(code)
	if code == "" {
		return nil, BadRequest("请输入邀请码")
	}
	var team model.Team
	if err := s.DB.Preload("Members.User").Where("invite_code = ?", code).First(&team).Error; err != nil {
		return nil, NotFound("邀请码无效或战队已解散")
	}
	view := buildTeamView(&team, false)
	// 人数照算，名单清空（frontend/src/features/team/dialogs.tsx 只用到 memberCount）。
	view.Members = make([]TeamMemberView, 0)
	return view, nil
}

// normalizeInviteCode 统一邀请码口径：去空白、转大写、只保留字母数字。
//
// 邀请码是人手抄写的，粘贴时常带空格或全角字符；统一在这里清洗，
// 避免「看起来一样但查不到」的入队失败。
func normalizeInviteCode(raw string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(raw)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// userTeamOf 返回用户当前所在战队；没有队伍时返回 (nil, nil)。
//
// 一人一队是产品硬口径：报名归属、观战互斥、队长判定都建立在
// 「一个 user 只对应一支队」上，跨队会让这些判定全部含糊。
func (s *Service) userTeamOf(userID string) (*model.Team, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, nil
	}
	var teams []model.Team
	err := s.DB.
		Joins("JOIN team_members ON team_members.team_id = teams.id").
		Where("team_members.user_id = ?", userID).
		Order("team_members.joined_at ASC").
		Limit(1).
		Find(&teams).Error
	if err != nil {
		return nil, err
	}
	if len(teams) == 0 {
		return nil, nil
	}
	return &teams[0], nil
}

// countStarterMembers 数主力（非替补）人数，纯函数，便于单测。
func countStarterMembers(members []model.TeamMember) int {
	n := 0
	for _, member := range members {
		if member.Role != model.MemberSub {
			n++
		}
	}
	return n
}

// memberRoleFor 决定新队员该占主力还是替补位：3 个主力位满了就进替补。
func memberRoleFor(total, starters int) model.MemberRole {
	if total < maxStartersPerTeam && starters < maxStartersPerTeam {
		return model.MemberMember
	}
	return model.MemberSub
}

// JoinTeamByCode 用邀请码加入战队。
//
// Deprecated: 这是 v16 之前的「队长发码、队员输码」流程，已被申请制
// （team_apply.go 的 ApplyToTeam / ReviewTeamApplication）取代，路由
// /api/teams/join 不再挂载。函数保留只为不破坏既有单测与历史调用，
// 它的语义也不再跟随新规则演进（例如不做「战队必须已审核」的检查）。
//
// 三层校验缺一不可：
//  1. 业务层：已在本队 / 已在别的队 / 战队满员，各给一句能直接照做的中文提示；
//  2. 事务层：锁住 teams 行再重数成员，避免两队并发抢最后一个空位；
//  3. 数据层：team_members(user_id) 唯一索引（见 database.Migrate），
//     即使前两层被绕过也不会出现一人多队。
func (s *Service) JoinTeamByCode(userID, code string) (*TeamView, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	inviteCode := normalizeInviteCode(code)
	if inviteCode == "" {
		return nil, BadRequest("请输入邀请码")
	}

	var team model.Team
	if err := s.DB.Preload("Members").Where("invite_code = ?", inviteCode).First(&team).Error; err != nil {
		return nil, NotFound("邀请码无效或战队已解散")
	}
	if isTeamMember(&team, userID) {
		return nil, Conflict("你已在「%s」战队中，不需要重复加入", team.Name)
	}
	other, err := s.userTeamOf(userID)
	if err != nil {
		return nil, err
	}
	if other != nil {
		return nil, Conflict("你已加入「%s」，请先退出原战队再加入新队", other.Name)
	}

	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var locked model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&locked, "id = ?", team.ID).Error; err != nil {
			return NotFound("战队不存在")
		}
		var members []model.TeamMember
		if err := tx.Where("team_id = ?", locked.ID).Find(&members).Error; err != nil {
			return err
		}
		if len(members) >= maxMembersPerTeam {
			return Conflict("「%s」已满员（3 主力 + 1 替补），请让队长清出位置", locked.Name)
		}
		role := memberRoleFor(len(members), countStarterMembers(members))
		return tx.Create(&model.TeamMember{
			ID:       uuid.NewString(),
			TeamID:   locked.ID,
			UserID:   userID,
			Role:     role,
			JoinedAt: time.Now().UTC(),
		}).Error
	})
	if err != nil {
		if appErr, ok := err.(*AppError); ok {
			return nil, appErr
		}
		// 唯一索引冲突（并发下同一个人被两队同时加入）走这里。
		return nil, Conflict("加入失败：你已经在其它战队中，或该战队名额刚被占满")
	}
	return s.TeamDetail(team.ID, userID)
}

// UpdateMemberRole 队长调整队员定位/队长转移。
func (s *Service) UpdateMemberRole(actorID, teamID, targetUserID, role string) (*TeamView, error) {
	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if err := AuthorizeTeamRoleChange(&team, actorID); err != nil {
		return nil, err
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
	if err := AuthorizeTeamMemberRemoval(&team, actorID, targetUserID); err != nil {
		return err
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

// ---------------------------------------------------------------------------
// 战队资料编辑（队长改队名 / 标签 / 简介 / 队徽）
// ---------------------------------------------------------------------------

const (
	teamDescMaxRunes = 280
	teamLogoMaxRunes = 512
	// teamUploadPrefix 必须与 upload.Store 的 publicPrefix 保持一致
	// （internal/upload/store.go 的 defaultPublicPrefix），
	// 否则「刚上传成功的队徽」会被自己的白名单挡下来。
	teamUploadPrefix = "/uploads/"
)

// UpdateTeamInput 是 PATCH /api/teams/:id 的入参。
//
// 全部字段用指针是 PATCH 语义的硬要求：值语义会让「没传这个字段」和
// 「传了空字符串」变成同一件事。前者不该动数据，后者是队长主动清空简介 /
// 队徽，必须真的落库 —— 用指针才能区分这两种意图。
type UpdateTeamInput struct {
	Name        *string `json:"name"`
	Tag         *string `json:"tag"`
	LogoURL     *string `json:"logoUrl"`
	Description *string `json:"description"`
}

// authorizeTeamEdit 判定「谁能改战队资料」：只有该队队长。
//
// 抽成纯函数是为了能脱离数据库断言这条口径（见 team_edit_test.go）：
// 它是战队资料唯一的写入口，一旦放宽，任何人都能改别人的队名与队徽。
func authorizeTeamEdit(team *model.Team, actorID string) error {
	if team == nil {
		return NotFound("战队不存在")
	}
	if strings.TrimSpace(actorID) == "" {
		return Unauthorized("请先登录")
	}
	if !isTeamCaptain(team, actorID) {
		return Forbidden("仅队长可修改战队资料")
	}
	return nil
}

// normalizeTeamName 校验并归一队名：去首尾空白，3-24 位纯英文字母。
//
// 为什么必须是 ASCII 字母：队名与缩写会原样进赛事记分表、直播字幕与
// 对外公布的对阵图，中文与 emoji 在这三处都会糊成方块；纯字母也让
// 「重名判定」不必再处理全角/半角、繁简、变体选择符这些归一化黑洞。
//
// 为什么建队与改名共用这一个口径：只拦建队的话，「先随便建一支、
// 再 PATCH 改成中文」就是一条现成的绕过路径 —— 同一个字段只留一条规则。
// 历史队名（种子里有带空格的 "Neon Wraiths"）仍可正常使用，
// 只要队长不动队名就不会被这条校验挡住。
func normalizeTeamName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if !teamNamePattern.MatchString(name) {
		return "", BadRequest(teamNameLettersMessage)
	}
	return name, nil
}

// normalizeTeamTag 校验并归一战队标签：去空白、转大写，2-5 位大写字母或数字。
//
// 统一转大写是为了让「唯一性」可判定：不归一的话 apx / APX 会成为两个
// 视觉上完全相同的标签，观众在赛事列表里根本分不出是两支队。
func normalizeTeamTag(raw string) (string, error) {
	tag := strings.ToUpper(strings.TrimSpace(raw))
	if !teamTagPattern.MatchString(tag) {
		return "", BadRequest("战队标签需为 2-5 位大写字母或数字")
	}
	return tag, nil
}

// normalizeTeamLogoURL 校验队徽地址，只放行两类值：
//  1. 站内上传路径（/uploads/ 开头）；
//  2. http(s) 绝对地址且带主机名。
//
// 白名单而不是黑名单：队徽最终会进 <img src>，放开任意字符串等于把
// javascript: / data: 这类伪协议直接送进前端渲染路径。
// 空字符串是合法的 —— 它表示「清空队徽」。
func normalizeTeamLogoURL(raw string) (string, error) {
	logo := strings.TrimSpace(raw)
	if logo == "" {
		return "", nil
	}
	if len([]rune(logo)) > teamLogoMaxRunes {
		return "", BadRequest("队徽地址最多 %d 个字符", teamLogoMaxRunes)
	}
	if strings.HasPrefix(logo, teamUploadPrefix) {
		// 站内路径不允许出现上跳段：静态目录只服务 uploads 下的子目录，
		// 放行 ".." 等于给出一个探测服务器任意文件的字符串入口。
		if strings.Contains(logo, "..") {
			return "", BadRequest("队徽地址不合法")
		}
		return logo, nil
	}
	parsed, err := url.Parse(logo)
	if err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
		return logo, nil
	}
	return "", BadRequest("队徽需为 %s 开头的站内图片或 http(s) 图片地址", teamUploadPrefix)
}

// normalizeTeamDescription 校验并归一简介：去首尾空白，最多 280 个字符。
func normalizeTeamDescription(raw string) (string, error) {
	desc := strings.TrimSpace(raw)
	if len([]rune(desc)) > teamDescMaxRunes {
		return "", BadRequest("战队简介最多 %d 字", teamDescMaxRunes)
	}
	return desc, nil
}

// teamUpdateColumns 把 patch 折叠成「真正要写的列」。
//
// 三件事合在一个纯函数里，是为了不起数据库就能断言全部校验规则：
//  1. 对出现的字段做归一化 + 校验，不合法直接 400；
//  2. 丢掉与库里现值相同的字段 —— 空 patch 和「原值提交」都不产生写入，
//     也顺带避免了「自己的队名当然已被占用」这种假冲突；
//  3. 返回 gorm 的 map 载荷（map 而不是 struct，才能把字段写成空字符串，
//     struct 更新会跳过零值，队长就永远清不掉简介）。
//
// 返回空（nil）map 表示无事可做，UpdateTeam 会跳过事务直接回当前视图。
func teamUpdateColumns(team *model.Team, in UpdateTeamInput) (map[string]any, error) {
	if team == nil {
		return nil, NotFound("战队不存在")
	}
	columns := make(map[string]any, 4)

	if in.Name != nil {
		name, err := normalizeTeamName(*in.Name)
		if err != nil {
			return nil, err
		}
		if name != team.Name {
			columns["name"] = name
		}
	}
	if in.Tag != nil {
		tag, err := normalizeTeamTag(*in.Tag)
		if err != nil {
			return nil, err
		}
		if tag != team.Tag {
			columns["tag"] = tag
		}
	}
	if in.LogoURL != nil {
		logo, err := normalizeTeamLogoURL(*in.LogoURL)
		if err != nil {
			return nil, err
		}
		if logo != team.LogoURL {
			columns["logo_url"] = logo
		}
	}
	if in.Description != nil {
		desc, err := normalizeTeamDescription(*in.Description)
		if err != nil {
			return nil, err
		}
		if desc != team.Description {
			columns["description"] = desc
		}
	}
	if len(columns) == 0 {
		return nil, nil
	}
	return columns, nil
}

// teamNameTaken 判断队名是否已被「别的战队」占用（大小写不敏感，排除自己）。
//
// 用 LOWER(name) 而不是 name = ?：Postgres 的唯一索引区分大小写，
// 「Apex」和「apex」在库里是两行，但产品口径是同一支队名。
func teamNameTaken(tx *gorm.DB, name, excludeID string) (bool, error) {
	var count int64
	err := tx.Model(&model.Team{}).
		Where("id <> ? AND LOWER(name) = ?", excludeID, strings.ToLower(name)).
		Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// teamTagTaken 判断标签是否已被别的战队占用（同样排除自己）。
func teamTagTaken(tx *gorm.DB, tag, excludeID string) (bool, error) {
	var count int64
	err := tx.Model(&model.Team{}).
		Where("id <> ? AND UPPER(tag) = ?", excludeID, tag).
		Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// isTeamUniqueViolation 把数据库层的唯一索引冲突翻译成 409。
//
// 应用层已经先查过重名，但两个人同时改名时两边都能通过检查，
// 最后由 teams.name 的唯一索引兜住。这一层如果不翻译，
// 用户看到的会是「服务器开小差了」而不是「这个名字被占了」。
func isTeamUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "duplicate key") ||
		strings.Contains(msg, "unique constraint") ||
		strings.Contains(msg, "unique violation") ||
		strings.Contains(msg, "23505")
}

// UpdateTeam 队长修改战队资料（队名 / 标签 / 队徽 / 简介）。
//
// 流程分两段，顺序有讲究：
//  1. 事务外先读一次，做「战队不存在 404 / 不是队长 403」的快失败，
//     顺便算出空 patch —— 没有实际改动就不必开事务；
//  2. 事务内用 SELECT ... FOR UPDATE 锁住该行，再重新判权、重新算列。
//     因为读锁到写库之间，队长可能刚把身份转给别人，队名也可能被另一支队抢走。
func (s *Service) UpdateTeam(actor *model.User, teamID string, in UpdateTeamInput) (*TeamView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		return nil, NotFound("战队不存在")
	}

	var team model.Team
	if err := s.DB.First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if err := authorizeTeamEdit(&team, actor.ID); err != nil {
		return nil, err
	}
	// 空 patch / 全是原值：连事务都不必开，直接回当前视图。
	if columns, err := teamUpdateColumns(&team, in); err != nil {
		return nil, err
	} else if len(columns) == 0 {
		return s.TeamDetail(team.ID, actor.ID)
	}

	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var locked model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&locked, "id = ?", team.ID).Error; err != nil {
			return NotFound("战队不存在")
		}
		// 锁内重新判权：进事务前队长可能刚把身份转给了别人。
		if err := authorizeTeamEdit(&locked, actor.ID); err != nil {
			return err
		}
		columns, err := teamUpdateColumns(&locked, in)
		if err != nil {
			return err
		}
		if len(columns) == 0 {
			return nil
		}
		if name, ok := columns["name"].(string); ok {
			taken, err := teamNameTaken(tx, name, locked.ID)
			if err != nil {
				return err
			}
			if taken {
				return Conflict("战队名称已被占用")
			}
		}
		if tag, ok := columns["tag"].(string); ok {
			taken, err := teamTagTaken(tx, tag, locked.ID)
			if err != nil {
				return err
			}
			if taken {
				return Conflict("战队标签已被占用")
			}
		}
		return tx.Model(&model.Team{}).Where("id = ?", locked.ID).Updates(columns).Error
	})
	if err != nil {
		if isTeamUniqueViolation(err) {
			return nil, Conflict("战队名称或标签已被占用")
		}
		return nil, ErrFromDB(err, "更新战队资料失败")
	}
	return s.TeamDetail(team.ID, actor.ID)
}

// InviteToTeam 是「从聊天/战队页直接邀请某人入队」，不要求对方挂着求组队（LFT）。
//
// 与 InviteLFT 的区别只有一条：去掉「必须有 open 的 LFT 挂牌」。
// 聊天里看到一个人打得不错就能拉，这是组队闭环的关键一步；
// 反过来说，被邀请方仍然要自己点接受（/api/invites/:id/accept），不存在被动入队。
func (s *Service) InviteToTeam(actor *model.User, teamID, userID string) (*InviteView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	target := strings.TrimSpace(userID)
	if target == "" {
		return nil, BadRequest("请选择要邀请的玩家")
	}
	if target == actor.ID {
		return nil, BadRequest("不能邀请自己")
	}

	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if !isTeamCaptain(&team, actor.ID) {
		return nil, Forbidden("仅队长可发送邀请")
	}
	if len(team.Members) >= maxMembersPerTeam {
		return nil, Conflict("战队已满员（3 主力 + 1 替补）")
	}
	if isTeamMember(&team, target) {
		return nil, Conflict("该玩家已在队中")
	}

	var user model.User
	if err := s.DB.First(&user, "id = ?", target).Error; err != nil {
		return nil, NotFound("玩家不存在")
	}
	// 一人一队：对方已有队伍时直接说清楚，而不是让他点接受后再失败。
	if other, err := s.userTeamOf(target); err != nil {
		return nil, err
	} else if other != nil {
		return nil, Conflict("该玩家已在「%s」战队中", other.Name)
	}

	var pending int64
	if err := s.DB.Model(&model.TeamInvite{}).
		Where("team_id = ? AND user_id = ? AND status = ?", team.ID, target, model.InvitePending).
		Count(&pending).Error; err != nil {
		return nil, err
	}
	if pending > 0 {
		return nil, Conflict("已发送过邀请，等待对方处理")
	}

	invite := model.TeamInvite{
		ID:        uuid.NewString(),
		TeamID:    team.ID,
		UserID:    target,
		Status:    model.InvitePending,
		CreatedAt: time.Now().UTC(),
	}
	if err := s.DB.Create(&invite).Error; err != nil {
		return nil, ErrFromDB(err, "发送邀请失败")
	}
	s.notify(target, NotifyTeamInvite, "战队邀请",
		actor.Username+" 邀请你加入「"+team.Name+"」", "/teams/"+team.ID)
	return &InviteView{
		ID:        invite.ID,
		Status:    string(invite.Status),
		CreatedAt: invite.CreatedAt,
		Team:      briefFromTeam(&team),
		User:      &TeamBrief{ID: user.ID, Name: user.Username, Tag: user.Username, LogoURL: user.AvatarURL},
	}, nil
}

package service

import (
	"strconv"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type LFTInput struct {
	Note           string   `json:"note"`
	PreferredRoles []string `json:"preferredRoles"`
	RankTier       string   `json:"rankTier"`
}

type LFTView struct {
	ID                string    `json:"id"`
	UserID            string    `json:"userId"`
	Username          string    `json:"username"`
	EAID              string    `json:"eaId"`
	AvatarURL         string    `json:"avatarUrl"`
	Note              string    `json:"note"`
	PreferredRoles    []string  `json:"preferredRoles"`
	RankTier          string    `json:"rankTier"`
	RankTierLabel     string    `json:"rankTierLabel"`
	RankScreenshotURL string    `json:"rankScreenshotUrl"`
	Status            string    `json:"status"`
	CreatedAt         time.Time `json:"createdAt"`
}

type InviteView struct {
	ID        string     `json:"id"`
	Status    string     `json:"status"`
	CreatedAt time.Time  `json:"createdAt"`
	Team      *TeamBrief `json:"team"`
	User      *TeamBrief `json:"user,omitempty"`
}

func buildLFTView(post *model.LFTPost) *LFTView {
	// 段位以帖子上的值为准；老卡片没填时回落到账号资料，保证展示口径一致。
	tier := post.RankTier
	if tier == "" && post.User != nil {
		tier = post.User.RankTier
	}
	view := &LFTView{
		ID:             post.ID,
		UserID:         post.UserID,
		Note:           post.Note,
		PreferredRoles: post.PreferredRoles,
		RankTier:       string(tier),
		RankTierLabel:  tier.Label(),
		Status:         post.Status,
		CreatedAt:      post.CreatedAt,
	}
	if post.User != nil {
		view.Username = post.User.Username
		view.EAID = post.User.EAID
		view.AvatarURL = post.User.AvatarURL
		view.RankScreenshotURL = post.User.RankScreenshotURL
	}
	return view
}

// UpsertLFT 发布或更新自己的求组队卡片。
func (s *Service) UpsertLFT(userID string, in LFTInput) (*LFTView, error) {
	if len(in.Note) > 280 {
		return nil, BadRequest("求组队说明最多 280 字")
	}
	roles := make(model.StringList, 0, len(in.PreferredRoles))
	seen := map[string]bool{}
	for _, role := range in.PreferredRoles {
		role = strings.TrimSpace(role)
		if !validPositions[role] {
			return nil, BadRequest("未知的位置：%s", role)
		}
		if !seen[role] {
			seen[role] = true
			roles = append(roles, role)
		}
	}

	// 段位在写库前统一归一：LFT 卡片和账号资料共用同一套枚举与中文别名。
	tier, err := normalizeRankTier(in.RankTier)
	if err != nil {
		return nil, err
	}

	var existing model.LFTPost
	err = s.DB.Where("user_id = ?", userID).First(&existing).Error
	if err == nil {
		updates := map[string]any{
			"note":            strings.TrimSpace(in.Note),
			"preferred_roles": roles,
			"rank_tier":       string(tier),
			"status":          "open",
		}
		if err := s.DB.Model(&existing).Updates(updates).Error; err != nil {
			return nil, err
		}
	} else {
		existing = model.LFTPost{
			ID:             uuid.NewString(),
			UserID:         userID,
			Note:           strings.TrimSpace(in.Note),
			PreferredRoles: roles,
			RankTier:       tier,
			Status:         "open",
		}
		if err := s.DB.Create(&existing).Error; err != nil {
			return nil, err
		}
	}
	return s.myLFT(userID)
}

func (s *Service) myLFT(userID string) (*LFTView, error) {
	var post model.LFTPost
	if err := s.DB.Preload("User").Where("user_id = ?", userID).First(&post).Error; err != nil {
		return nil, NotFound("你还没有发布求组队")
	}
	return buildLFTView(&post), nil
}

// GetMyLFT 返回自己的求组队卡片（可为空）。
func (s *Service) GetMyLFT(userID string) (*LFTView, error) {
	view, err := s.myLFT(userID)
	if err != nil {
		if appErr, ok := err.(*AppError); ok && appErr.Status == 404 {
			return nil, nil
		}
		return nil, err
	}
	return view, nil
}

// CloseLFT 关闭求组队状态。
func (s *Service) CloseLFT(userID string) error {
	return s.DB.Model(&model.LFTPost{}).Where("user_id = ?", userID).
		Update("status", "closed").Error
}

// LFT 列表分页常量（波 P103）。
//
// lftDefaultLimit 沿用原写死的 60：不传 limit 的调用方行为不变。
// lftMaxLimit 5000 是「挡住 limit=999999 拖全表」的工程保险——原来那个
// Limit(60) 是写死的 cap，招募大厅一长串就该分页而不是继续堆。
const (
	lftDefaultLimit = 60
	lftMaxLimit     = 5000
)

// ListLFT 列出求组队卡片；可按定位与段位过滤。
//
// 段位现在是枚举列，过滤器分两种走法：
//   - 输入能归一成枚举（含中文别名）→ 精确匹配，避免 "master" 命中不到；
//   - 输入仍是半截文本（前端筛选框是自由输入、防抖 400ms）→ 退回枚举字符串的
//     模糊匹配，让 "pl" 这类边打字边筛的过程仍有结果，不至于整页闪空。
//
// 波 P103：limit/offset 分页 + total（第二个返回值）。
//
// 为什么定位过滤要分两条路走：role 过滤在 SQL **之后**用 containsRole 做
// （preferred_roles 是 jsonb 数组，命中判定是「数组含某元素」，Go 侧比
// jsonb @> 更省事），所以一条 SQL Count 数出来的总数会包含定位不匹配的卡片——
// 分页条页数与「筛完实际能翻出来多少」对不上，末页会是空的。于是：
//   - 无 role 过滤：SQL 侧 Count + Limit/Offset（常规路径，最省）；
//   - 有 role 过滤：取全量（status+tier 已筛）→ Go 过滤 → 长度即 total →
//     在 Go 里切页。open 状态的求组队卡片是百量级，全取可接受。
func (s *Service) ListLFT(role, tier string, limit, offset int) ([]*LFTView, int, error) {
	if limit <= 0 {
		limit = lftDefaultLimit
	}
	if limit > lftMaxLimit {
		limit = lftMaxLimit
	}
	if offset < 0 {
		offset = 0
	}
	role = strings.TrimSpace(role)

	// buildScope：Count 与 Find 各用一条链——gorm 的链式 statement 被 Count
	// 沾污后不可复用（同 transfer.go 的 buildScope 教训）。
	// Preload 挂在 Find 那条链上而不是这里：Count 不认 Preload，
	// 混在一起只是白搭一个 clause。
	buildScope := func() *gorm.DB {
		query := s.DB.Model(&model.LFTPost{}).Where("status = ?", "open")
		if raw := strings.TrimSpace(tier); raw != "" {
			if normalized, err := normalizeRankTier(raw); err == nil && normalized != "" {
				query = query.Where("rank_tier = ?", normalized)
			} else {
				query = query.Where("rank_tier ILIKE ?", "%"+raw+"%")
			}
		}
		return query
	}

	if role == "" {
		var total int64
		if err := buildScope().Count(&total).Error; err != nil {
			return nil, 0, err
		}
		var posts []model.LFTPost
		if err := buildScope().Preload("User").Order("updated_at DESC").
			Limit(limit).Offset(offset).Find(&posts).Error; err != nil {
			return nil, 0, err
		}
		views := make([]*LFTView, 0, len(posts))
		for i := range posts {
			views = append(views, buildLFTView(&posts[i]))
		}
		return views, int(total), nil
	}

	// 定位过滤路：全量取 → Go 过滤 → total=len → 切页。
	var posts []model.LFTPost
	if err := buildScope().Preload("User").Order("updated_at DESC").Find(&posts).Error; err != nil {
		return nil, 0, err
	}
	matched := make([]*LFTView, 0, len(posts))
	for i := range posts {
		view := buildLFTView(&posts[i])
		if !containsRole(view.PreferredRoles, role) {
			continue
		}
		matched = append(matched, view)
	}
	total := len(matched)
	if offset >= total {
		return make([]*LFTView, 0), total, nil
	}
	end := offset + limit
	if end > total {
		end = total
	}
	return matched[offset:end], total, nil
}

func containsRole(roles []string, role string) bool {
	for _, item := range roles {
		if item == role {
			return true
		}
	}
	return false
}

// InviteLFT 由队长向求组队玩家发送入队邀请。
func (s *Service) InviteLFT(actorID, teamID, lftUserID string) (*InviteView, error) {
	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if !isTeamCaptain(&team, actorID) {
		return nil, Forbidden("仅队长可发送邀请")
	}
	// 停用闸门：和转会邀请、战队页邀请同一口径。
	if isTeamSuspended(&team) {
		return nil, Conflict("战队已停用，暂停发送邀请")
	}
	if isTeamMember(&team, lftUserID) {
		return nil, Conflict("该玩家已在队中")
	}

	var post model.LFTPost
	if err := s.DB.Where("user_id = ? AND status = ?", lftUserID, "open").First(&post).Error; err != nil {
		return nil, NotFound("该玩家当前未开放求组队")
	}

	var pending int64
	if err := s.DB.Model(&model.TeamInvite{}).
		Where("team_id = ? AND user_id = ? AND status = ?", teamID, lftUserID, model.InvitePending).
		Count(&pending).Error; err != nil {
		return nil, err
	}
	if pending > 0 {
		return nil, Conflict("已发送过邀请，等待对方处理")
	}

	invite := model.TeamInvite{
		ID:        uuid.NewString(),
		TeamID:    teamID,
		UserID:    lftUserID,
		Status:    model.InvitePending,
		CreatedAt: time.Now().UTC(),
	}
	if err := s.DB.Create(&invite).Error; err != nil {
		return nil, err
	}
	return &InviteView{
		ID:        invite.ID,
		Status:    string(invite.Status),
		CreatedAt: invite.CreatedAt,
		Team:      briefFromTeam(&team),
	}, nil
}

// MyInvites 列出我收到的入队邀请。
func (s *Service) MyInvites(userID string) ([]*InviteView, error) {
	var invites []model.TeamInvite
	if err := s.DB.Preload("Team").Preload("User").
		Where("user_id = ? AND status = ?", userID, model.InvitePending).
		Order("created_at DESC").Find(&invites).Error; err != nil {
		return nil, err
	}
	views := make([]*InviteView, 0, len(invites))
	for i := range invites {
		views = append(views, &InviteView{
			ID:        invites[i].ID,
			Status:    string(invites[i].Status),
			CreatedAt: invites[i].CreatedAt,
			Team:      briefFromTeam(invites[i].Team),
		})
	}
	return views, nil
}

// RespondInvite 接受或拒绝邀请。
func (s *Service) RespondInvite(userID, inviteID string, accept bool) (*TeamView, error) {
	var invite model.TeamInvite
	if err := s.DB.Preload("Team").Preload("Team.Members").
		First(&invite, "id = ?", inviteID).Error; err != nil {
		return nil, NotFound("邀请不存在")
	}
	if invite.UserID != userID {
		return nil, Forbidden("这不是发给你的邀请")
	}
	if invite.Status != model.InvitePending {
		return nil, Conflict("该邀请已处理")
	}
	// 邀请发出后战队才被停用的，接受时拦住（拒绝照常放行）。
	if accept && isTeamSuspended(invite.Team) {
		return nil, Conflict("这支战队已停用，暂不能入队")
	}

	status := model.InviteDeclined
	if accept {
		status = model.InviteAccepted
	}
	if err := s.DB.Model(&invite).Update("status", status).Error; err != nil {
		return nil, err
	}
	if !accept {
		return nil, nil
	}

	team := invite.Team
	if team == nil {
		return nil, NotFound("战队已解散")
	}
	if err := s.DB.Create(&model.TeamMember{
		ID:       uuid.NewString(),
		TeamID:   team.ID,
		UserID:   userID,
		Role:     model.MemberMember,
		JoinedAt: time.Now().UTC(),
	}).Error; err != nil {
		return nil, Conflict("加入失败：你可能已在其他战队中")
	}
	if err := endMercenaryContractsOnJoin(s.DB, team.ID, userID); err != nil {
		return nil, err
	}
	// 波 P42：入队路径此前零详情失效——tdetail2 键（2s TTL）里队长视角的
	// 名单快照最长旧 2 秒，memberCount 停在旧数（api-e2e 波 P42 抓出来）。
	s.InvalidateTeams(team.ID)
	// 波 P6：接受后给队长发一条铃铛——不然队长得自己刷名单才知道进了人。
	if captainID := s.teamCaptainID(team.ID); captainID != "" {
		var member model.User
		if err := s.DB.First(&member, "id = ?", userID).Error; err == nil {
			name := firstNonBlank(member.Nickname, member.Username)
			s.notify(
				captainID,
				NotifyTeamJoined,
				name+" 加入了战队",
				"「"+team.Name+"」接受了入队邀请，队伍现在 "+strconv.Itoa(len(team.Members)+1)+" 人。",
				"/teams/"+team.ID,
			)
		}
	}
	return s.TeamDetail(team.ID, userID)
}

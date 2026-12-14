package service

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 大厅帖子类型：招募队友 / 找队 / 集锦。
const (
	HallTypeRecruit = "recruit"
	HallTypeLFG     = "lfg"
	HallTypeClip    = "clip"

	HallStatusOpen   = "open"
	HallStatusClosed = "closed"
)

const (
	hallTitleMin       = 2
	hallTitleMax       = 120
	hallBodyMax        = 2000
	hallRankTierMax    = 32
	hallRegionMax      = 32
	hallContactMax     = 120
	hallURLMax         = 512
	hallSlotsMax       = 10
	hallPositionsMax   = 5
	hallListDefault    = 30
	hallListMax        = 60
	hallCommentBodyMax = 500
	hallCommentsLimit  = 100
)

// HallPostView 是大厅对外结构：作者与战队的展示字段在这里补齐，
// liked 表示「当前登录用户是否点过赞」（未登录恒为 false）。
type HallPostView struct {
	ID           string    `json:"id"`
	Type         string    `json:"type"`
	Title        string    `json:"title"`
	Body         string    `json:"body"`
	AuthorID     string    `json:"authorId"`
	AuthorName   string    `json:"authorName"`
	AvatarURL    string    `json:"avatarUrl"`
	TeamID       string    `json:"teamId"`
	TeamName     string    `json:"teamName"`
	TeamTag      string    `json:"teamTag"`
	RankTier     string    `json:"rankTier"`
	Positions    []string  `json:"positions"`
	Region       string    `json:"region"`
	Contact      string    `json:"contact"`
	MediaURL     string    `json:"mediaUrl"`
	CoverURL     string    `json:"coverUrl"`
	Slots        int       `json:"slots"`
	Status       string    `json:"status"`
	Likes        int       `json:"likes"`
	CommentCount int       `json:"commentCount"`
	Liked        bool      `json:"liked"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// HallCommentView 是评论的对外结构。
type HallCommentView struct {
	ID         string    `json:"id"`
	PostID     string    `json:"postId"`
	UserID     string    `json:"userId"`
	AuthorName string    `json:"authorName"`
	AvatarURL  string    `json:"avatarUrl"`
	Body       string    `json:"body"`
	CreatedAt  time.Time `json:"createdAt"`
}

// HallPostInput 是发帖入参（POST /api/hall 的 body）。
type HallPostInput struct {
	Type      string   `json:"type"`
	Title     string   `json:"title"`
	Body      string   `json:"body"`
	TeamID    string   `json:"teamId"`
	RankTier  string   `json:"rankTier"`
	Positions []string `json:"positions"`
	Region    string   `json:"region"`
	Contact   string   `json:"contact"`
	MediaURL  string   `json:"mediaUrl"`
	CoverURL  string   `json:"coverUrl"`
	Slots     int      `json:"slots"`
}

// HallQuery 是大厅列表的过滤条件；type/role 传空或 all 表示不筛。
type HallQuery struct {
	Type  string
	Role  string
	Rank  string
	Q     string
	Limit int
}

// ListHallPosts 按创建时间倒序列出大厅帖子。
func (s *Service) ListHallPosts(q HallQuery, viewerID string) ([]*HallPostView, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = hallListDefault
	}
	if limit > hallListMax {
		limit = hallListMax
	}

	query := s.DB.Model(&model.HallPost{})
	if postType, ok, err := hallTypeFilter(q.Type); err != nil {
		return nil, err
	} else if ok {
		query = query.Where("type = ?", postType)
	}
	if role, ok, err := hallRoleFilter(q.Role); err != nil {
		return nil, err
	} else if ok {
		raw, err := json.Marshal([]string{role})
		if err != nil {
			return nil, err
		}
		query = query.Where("positions @> ?", string(raw))
	}
	if rank := strings.TrimSpace(q.Rank); rank != "" {
		query = query.Where("rank_tier ILIKE ?", "%"+rank+"%")
	}
	if keyword := strings.TrimSpace(q.Q); keyword != "" {
		like := "%" + strings.ToLower(keyword) + "%"
		query = query.Where("LOWER(title) LIKE ? OR LOWER(body) LIKE ?", like, like)
	}

	var posts []model.HallPost
	if err := query.Order("created_at DESC").Limit(limit).Find(&posts).Error; err != nil {
		return nil, err
	}
	return s.buildHallViews(posts, viewerID)
}

func hallPostID(id string) error {
	id = strings.TrimSpace(id)
	if _, err := uuid.Parse(id); err != nil {
		return NotFound("帖子不存在")
	}
	return nil
}

// HallPostDetail 返回单个帖子与评论（评论按时间正序，最多 100 条）。
func (s *Service) HallPostDetail(postID, viewerID string) (*HallPostView, []*HallCommentView, error) {
	postID = strings.TrimSpace(postID)
	if err := hallPostID(postID); err != nil {
		return nil, nil, err
	}
	var post model.HallPost
	err := s.DB.First(&post, "id = ?", postID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, NotFound("帖子不存在")
	}
	if err != nil {
		return nil, nil, err
	}
	views, err := s.buildHallViews([]model.HallPost{post}, viewerID)
	if err != nil {
		return nil, nil, err
	}
	var comments []model.HallComment
	if err := s.DB.Where("post_id = ?", post.ID).Order("created_at ASC").
		Limit(hallCommentsLimit).Find(&comments).Error; err != nil {
		return nil, nil, err
	}
	commentViews, err := s.buildHallCommentViews(comments)
	if err != nil {
		return nil, nil, err
	}
	return views[0], commentViews, nil
}

// CreateHallPost 登录用户发帖；挂战队时要求本人是队内成员（管理员除外）。
func (s *Service) CreateHallPost(user *model.User, in HallPostInput) (*HallPostView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	postType, err := normalizeHallType(in.Type)
	if err != nil {
		return nil, err
	}
	title, err := normalizeHallText(in.Title, hallTitleMax, "标题", true)
	if err != nil {
		return nil, err
	}
	if utf8.RuneCountInString(title) < hallTitleMin {
		return nil, BadRequest("标题至少 %d 个字符", hallTitleMin)
	}
	body, err := normalizeHallText(in.Body, hallBodyMax, "正文", false)
	if err != nil {
		return nil, err
	}
	rankTier, err := normalizeHallText(in.RankTier, hallRankTierMax, "段位", false)
	if err != nil {
		return nil, err
	}
	region, err := normalizeHallText(in.Region, hallRegionMax, "地区", false)
	if err != nil {
		return nil, err
	}
	contact, err := normalizeHallText(in.Contact, hallContactMax, "联系方式", false)
	if err != nil {
		return nil, err
	}
	positions, err := normalizeHallPositions(in.Positions)
	if err != nil {
		return nil, err
	}
	mediaURL, err := normalizeHallURL(in.MediaURL, "媒体链接")
	if err != nil {
		return nil, err
	}
	coverURL, err := normalizeHallURL(in.CoverURL, "封面链接")
	if err != nil {
		return nil, err
	}
	slots := in.Slots
	if slots < 0 || slots > hallSlotsMax {
		return nil, BadRequest("招募名额需在 0-%d 之间", hallSlotsMax)
	}

	var teamID *string
	if raw := strings.TrimSpace(in.TeamID); raw != "" {
		var team model.Team
		err := s.DB.Preload("Members").First(&team, "id = ?", raw).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("战队不存在")
		}
		if err != nil {
			return nil, err
		}
		if user.Role != model.RoleAdmin && !isTeamMember(&team, user.ID) {
			return nil, Forbidden("只能为所在战队发帖")
		}
		id := team.ID
		teamID = &id
	}

	post := &model.HallPost{
		ID:        uuid.NewString(),
		Type:      postType,
		Title:     title,
		Body:      body,
		AuthorID:  user.ID,
		TeamID:    teamID,
		RankTier:  rankTier,
		Positions: positions,
		Region:    region,
		Contact:   contact,
		MediaURL:  mediaURL,
		CoverURL:  coverURL,
		Slots:     slots,
		Status:    HallStatusOpen,
	}
	if err := s.DB.Create(post).Error; err != nil {
		return nil, ErrFromDB(err, "发布帖子失败")
	}
	views, err := s.buildHallViews([]model.HallPost{*post}, user.ID)
	if err != nil {
		return nil, err
	}
	return views[0], nil
}

// ToggleHallLike 切换点赞：已点过则取消，未点过则点赞，返回最新状态与总数。
func (s *Service) ToggleHallLike(user *model.User, postID string) (bool, int, error) {
	if user == nil {
		return false, 0, Unauthorized("请先登录")
	}
	postID = strings.TrimSpace(postID)
	if err := hallPostID(postID); err != nil {
		return false, 0, err
	}
	var post model.HallPost
	err := s.DB.First(&post, "id = ?", postID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, 0, NotFound("帖子不存在")
	}
	if err != nil {
		return false, 0, err
	}

	liked := false
	likes := 0
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var existing model.HallLike
		lookup := tx.Where("post_id = ? AND user_id = ?", post.ID, user.ID).First(&existing).Error
		switch {
		case errors.Is(lookup, gorm.ErrRecordNotFound):
			entry := &model.HallLike{ID: uuid.NewString(), PostID: post.ID, UserID: user.ID}
			if err := tx.Create(entry).Error; err != nil {
				return err
			}
			liked = true
		case lookup != nil:
			return lookup
		default:
			if err := tx.Delete(&existing).Error; err != nil {
				return err
			}
		}
		var count int64
		if err := tx.Model(&model.HallLike{}).Where("post_id = ?", post.ID).Count(&count).Error; err != nil {
			return err
		}
		likes = int(count)
		return tx.Model(&model.HallPost{}).Where("id = ?", post.ID).Update("likes", count).Error
	})
	if err != nil {
		return false, 0, ErrFromDB(err, "点赞失败")
	}
	return liked, likes, nil
}

// AddHallComment 登录用户评论，并同步帖子的评论计数。
func (s *Service) AddHallComment(user *model.User, postID, body string) (*HallCommentView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	postID = strings.TrimSpace(postID)
	if err := hallPostID(postID); err != nil {
		return nil, err
	}
	text, err := normalizeHallText(body, hallCommentBodyMax, "评论内容", true)
	if err != nil {
		return nil, err
	}
	var post model.HallPost
	loadErr := s.DB.Select("id, status").First(&post, "id = ?", postID).Error
	if errors.Is(loadErr, gorm.ErrRecordNotFound) {
		return nil, NotFound("帖子不存在")
	}
	if loadErr != nil {
		return nil, loadErr
	}
	if post.Status == HallStatusClosed {
		return nil, Conflict("该帖子已关闭，无法评论")
	}

	comment := &model.HallComment{
		ID:     uuid.NewString(),
		PostID: post.ID,
		UserID: user.ID,
		Body:   text,
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(comment).Error; err != nil {
			return err
		}
		var count int64
		if err := tx.Model(&model.HallComment{}).Where("post_id = ?", post.ID).Count(&count).Error; err != nil {
			return err
		}
		return tx.Model(&model.HallPost{}).Where("id = ?", post.ID).
			Update("comment_count", count).Error
	})
	if err != nil {
		return nil, ErrFromDB(err, "发布评论失败")
	}

	views, err := s.buildHallCommentViews([]model.HallComment{*comment})
	if err != nil {
		return nil, err
	}
	return views[0], nil
}

// DeleteHallPost 删除帖子：作者本人或管理员，评论与点赞一并清理。
func (s *Service) DeleteHallPost(actor *model.User, postID string) error {
	if actor == nil {
		return Unauthorized("请先登录")
	}
	postID = strings.TrimSpace(postID)
	if err := hallPostID(postID); err != nil {
		return err
	}
	var post model.HallPost
	err := s.DB.Select("id, author_id").First(&post, "id = ?", postID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("帖子不存在")
	}
	if err != nil {
		return err
	}
	if actor.ID != post.AuthorID && actor.Role != model.RoleAdmin {
		return Forbidden("只有作者或管理员可以删除帖子")
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("post_id = ?", post.ID).Delete(&model.HallComment{}).Error; err != nil {
			return err
		}
		if err := tx.Where("post_id = ?", post.ID).Delete(&model.HallLike{}).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", post.ID).Delete(&model.HallPost{}).Error
	})
}

// buildHallViews 把帖子模型转换成视图：批量补齐作者、战队与点赞状态。
func (s *Service) buildHallViews(posts []model.HallPost, viewerID string) ([]*HallPostView, error) {
	views := make([]*HallPostView, 0, len(posts))
	if len(posts) == 0 {
		return views, nil
	}
	authorIDs := make([]string, 0, len(posts))
	teamIDs := make([]string, 0, len(posts))
	postIDs := make([]string, 0, len(posts))
	for i := range posts {
		post := &posts[i]
		authorIDs = append(authorIDs, post.AuthorID)
		if post.TeamID != nil && *post.TeamID != "" {
			teamIDs = append(teamIDs, *post.TeamID)
		}
		postIDs = append(postIDs, post.ID)
	}
	authors, err := s.hallUserBriefs(authorIDs)
	if err != nil {
		return nil, err
	}
	teams, err := s.hallTeamBriefs(teamIDs)
	if err != nil {
		return nil, err
	}
	liked := map[string]bool{}
	viewerID = strings.TrimSpace(viewerID)
	if viewerID != "" {
		var likes []model.HallLike
		if err := s.DB.Where("user_id = ? AND post_id IN ?", viewerID, postIDs).
			Find(&likes).Error; err != nil {
			return nil, err
		}
		for i := range likes {
			liked[likes[i].PostID] = true
		}
	}

	for i := range posts {
		post := &posts[i]
		view := &HallPostView{
			ID:           post.ID,
			Type:         post.Type,
			Title:        post.Title,
			Body:         post.Body,
			AuthorID:     post.AuthorID,
			RankTier:     post.RankTier,
			Positions:    hallPositions(post.Positions),
			Region:       post.Region,
			Contact:      post.Contact,
			MediaURL:     post.MediaURL,
			CoverURL:     post.CoverURL,
			Slots:        post.Slots,
			Status:       post.Status,
			Likes:        post.Likes,
			CommentCount: post.CommentCount,
			Liked:        liked[post.ID],
			CreatedAt:    post.CreatedAt,
			UpdatedAt:    post.UpdatedAt,
		}
		if author := authors[post.AuthorID]; author != nil {
			view.AuthorName = author.Username
			view.AvatarURL = author.AvatarURL
		}
		if post.TeamID != nil {
			view.TeamID = *post.TeamID
			if team := teams[*post.TeamID]; team != nil {
				view.TeamName = team.Name
				view.TeamTag = team.Tag
			}
		}
		views = append(views, view)
	}
	return views, nil
}

// buildHallCommentViews 把评论模型转换成视图，并批量补齐作者信息。
func (s *Service) buildHallCommentViews(comments []model.HallComment) ([]*HallCommentView, error) {
	views := make([]*HallCommentView, 0, len(comments))
	if len(comments) == 0 {
		return views, nil
	}
	userIDs := make([]string, 0, len(comments))
	for i := range comments {
		userIDs = append(userIDs, comments[i].UserID)
	}
	authors, err := s.hallUserBriefs(userIDs)
	if err != nil {
		return nil, err
	}
	for i := range comments {
		comment := &comments[i]
		view := &HallCommentView{
			ID:        comment.ID,
			PostID:    comment.PostID,
			UserID:    comment.UserID,
			Body:      comment.Body,
			CreatedAt: comment.CreatedAt,
		}
		if author := authors[comment.UserID]; author != nil {
			view.AuthorName = author.Username
			view.AvatarURL = author.AvatarURL
		}
		views = append(views, view)
	}
	return views, nil
}

// hallUserBriefs 批量取用户展示字段，避免逐条查用户表。
func (s *Service) hallUserBriefs(ids []string) (map[string]*model.User, error) {
	out := map[string]*model.User{}
	unique := dedupeIDs(ids)
	if len(unique) == 0 {
		return out, nil
	}
	var users []model.User
	if err := s.DB.Select("id, username, avatar_url").Where("id IN ?", unique).
		Find(&users).Error; err != nil {
		return nil, err
	}
	for i := range users {
		out[users[i].ID] = &users[i]
	}
	return out, nil
}

// hallTeamBriefs 批量取战队展示字段。
func (s *Service) hallTeamBriefs(ids []string) (map[string]*model.Team, error) {
	out := map[string]*model.Team{}
	unique := dedupeIDs(ids)
	if len(unique) == 0 {
		return out, nil
	}
	var teams []model.Team
	if err := s.DB.Select("id, name, tag, logo_url").Where("id IN ?", unique).
		Find(&teams).Error; err != nil {
		return nil, err
	}
	for i := range teams {
		out[teams[i].ID] = &teams[i]
	}
	return out, nil
}

// dedupeIDs 去空去重，保持首次出现顺序。
func dedupeIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

// hallPositions 保证 positions 序列化为 [] 而不是 null。
func hallPositions(positions model.StringList) []string {
	out := make([]string, 0, len(positions))
	out = append(out, positions...)
	return out
}

func normalizeHallType(raw string) (string, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return HallTypeRecruit, nil
	}
	switch value {
	case HallTypeRecruit, HallTypeLFG, HallTypeClip:
		return value, nil
	default:
		return "", BadRequest("未知帖子类型：%s（可选 recruit / lfg / clip）", raw)
	}
}

// hallTypeFilter 解析列表的类型过滤：空或 all 表示不筛。
func hallTypeFilter(raw string) (string, bool, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" || value == "all" {
		return "", false, nil
	}
	postType, err := normalizeHallType(value)
	if err != nil {
		return "", false, err
	}
	return postType, true, nil
}

// hallRoleFilter 解析定位过滤：空或 all 表示不筛，其余必须是合法定位。
func hallRoleFilter(raw string) (string, bool, error) {
	role := strings.ToLower(strings.TrimSpace(raw))
	if role == "" || role == "all" {
		return "", false, nil
	}
	if !validPositions[role] {
		return "", false, BadRequest("未知的传奇定位：%s", raw)
	}
	return role, true, nil
}

// normalizeHallPositions 清洗定位列表：小写、去空、去重、限个数。
func normalizeHallPositions(raw []string) (model.StringList, error) {
	out := make(model.StringList, 0, len(raw))
	seen := map[string]bool{}
	for _, item := range raw {
		position := strings.ToLower(strings.TrimSpace(item))
		if position == "" || seen[position] {
			continue
		}
		if !validPositions[position] {
			return nil, BadRequest("未知的传奇定位：%s", item)
		}
		seen[position] = true
		out = append(out, position)
	}
	if len(out) > hallPositionsMax {
		return nil, BadRequest("定位最多 %d 个", hallPositionsMax)
	}
	return out, nil
}

// normalizeHallText 统一处理大厅文本字段：去空格、必填校验、按字符限长。
func normalizeHallText(raw string, max int, label string, required bool) (string, error) {
	value := strings.TrimSpace(raw)
	if required && value == "" {
		return "", BadRequest("请填写%s", label)
	}
	if utf8.RuneCountInString(value) > max {
		return "", BadRequest("%s最多 %d 个字符", label, max)
	}
	return value, nil
}

// normalizeHallURL 校验媒体/封面链接：可为空，支持 http(s) 或站内相对路径。
func normalizeHallURL(raw, label string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if utf8.RuneCountInString(value) > hallURLMax {
		return "", BadRequest("%s最多 %d 个字符", label, hallURLMax)
	}
	lower := strings.ToLower(value)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(value, "/") {
		return "", BadRequest("%s需为 http(s) 开头的链接", label)
	}
	return value, nil
}

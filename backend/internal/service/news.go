package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	newsTitleMin   = 4
	newsTitleMax   = 80
	newsSummaryMax = 280
	newsTagsMax    = 8
	newsTagLenMax  = 24
	// newsListMax 波 P103：200→5000 拆 cap。原来是后台列表的写死上限，
	// 公开列表另有一道 50 的 cap——两道都是「cap 落进可见数据量」的形态：
	// 资讯一多，翻不到底也搜不全。前端接真分页后 cap 只剩
	// 「挡住 limit=999999 拖全表」的工程保险职责。
	newsListMax = 5000
	// newsListDefaultLimit 是公开列表的缺省页大小（原写死的 10 不变）。
	newsListDefaultLimit = 10
)

// NewsView 是资讯的对外结构（公开列表与后台共用）。
//
// AuthorName 来自 users.username 批量查询，不暴露作者邮箱等信息。
type NewsView struct {
	ID          string     `json:"id"`
	Slug        string     `json:"slug"`
	Title       string     `json:"title"`
	Summary     string     `json:"summary"`
	Body        string     `json:"body"`
	CoverURL    string     `json:"coverUrl"`
	Tags        []string   `json:"tags"`
	Pinned      bool       `json:"pinned"`
	Status      string     `json:"status"`
	AuthorID    string     `json:"authorId"`
	AuthorName  string     `json:"authorName"`
	PublishedAt *time.Time `json:"publishedAt"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}

// NewsList 是资讯列表响应：items 为当前页，total 为过滤后的全量条数。
type NewsList struct {
	Items []*NewsView `json:"items"`
	Total int64       `json:"total"`
}

// CreateNewsInput 是管理员创建资讯的入参。
type CreateNewsInput struct {
	Title       string     `json:"title"`
	Slug        string     `json:"slug"`
	Summary     string     `json:"summary"`
	Body        string     `json:"body"`
	CoverURL    string     `json:"coverUrl"`
	Tags        []string   `json:"tags"`
	Pinned      bool       `json:"pinned"`
	Status      string     `json:"status"`
	PublishedAt *time.Time `json:"publishedAt"`
}

// NewsPatch 是管理员局部更新资讯的入参，nil 字段表示不修改。
type NewsPatch struct {
	Title       *string    `json:"title"`
	Slug        *string    `json:"slug"`
	Summary     *string    `json:"summary"`
	Body        *string    `json:"body"`
	CoverURL    *string    `json:"coverUrl"`
	Tags        *[]string  `json:"tags"`
	Pinned      *bool      `json:"pinned"`
	Status      *string    `json:"status"`
	PublishedAt *time.Time `json:"publishedAt"`
}

// ListNews 返回已发布资讯，按置顶 + 发布时间倒序；tag 命中 jsonb 数组即算匹配。
//
// 波 P103：加 offset。total 本来就在（NewsList.Total，同 tag scope 的已发布
// 总数），缺的只是 Offset——之前无论前端翻到哪一页都只能拿到第 1 页。
func (s *Service) ListNews(tag string, limit, offset int) (*NewsList, error) {
	if limit <= 0 {
		limit = newsListDefaultLimit
	}
	if limit > newsListMax {
		limit = newsListMax
	}
	if offset < 0 {
		offset = 0
	}
	tag = strings.TrimSpace(tag)

	base := s.DB.Model(&model.NewsPost{}).Where("status = ?", model.NewsPublished)
	if tag != "" {
		list, err := json.Marshal([]string{tag})
		if err != nil {
			return nil, err
		}
		base = base.Where("tags @> ?", string(list))
	}

	var total int64
	if err := base.Count(&total).Error; err != nil {
		return nil, err
	}

	var posts []model.NewsPost
	if err := base.Order("pinned DESC, published_at DESC NULLS LAST, created_at DESC").
		Limit(limit).Offset(offset).Find(&posts).Error; err != nil {
		return nil, err
	}
	items, err := s.buildNewsViews(posts)
	if err != nil {
		return nil, err
	}
	return &NewsList{Items: items, Total: total}, nil
}

// NewsBySlug 按 slug 读取单篇已发布资讯；草稿与不存在同样返回 404。
func (s *Service) NewsBySlug(slug string) (*NewsView, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return nil, NotFound("资讯不存在")
	}
	var post model.NewsPost
	err := s.DB.Where("slug = ? AND status = ?", slug, model.NewsPublished).First(&post).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("资讯不存在")
	}
	if err != nil {
		return nil, err
	}
	views, err := s.buildNewsViews([]model.NewsPost{post})
	if err != nil {
		return nil, err
	}
	if len(views) == 0 {
		return nil, NotFound("资讯不存在")
	}
	return views[0], nil
}

// AdminNewsList 返回全部资讯（含草稿），供管理后台使用。
func (s *Service) AdminNewsList() (*NewsList, error) {
	var total int64
	if err := s.DB.Model(&model.NewsPost{}).Count(&total).Error; err != nil {
		return nil, err
	}
	var posts []model.NewsPost
	if err := s.DB.Order("pinned DESC, created_at DESC").Limit(newsListMax).Find(&posts).Error; err != nil {
		return nil, err
	}
	items, err := s.buildNewsViews(posts)
	if err != nil {
		return nil, err
	}
	return &NewsList{Items: items, Total: total}, nil
}

// CreateNews 管理员新建资讯；slug 未指定时按标题自动生成并保证唯一。
func (s *Service) CreateNews(author *model.User, in CreateNewsInput) (*NewsView, error) {
	if author == nil {
		return nil, Unauthorized("请先登录")
	}
	// 细分键闸门（体检修补）：news.publish——建稿 / 改稿 / 删稿是同一条
	// 资讯生产线上的三笔，此前三条路都只过枚举守卫、零键判定。
	if err := s.RequirePermissionForUser(author, PermNewsPublish); err != nil {
		return nil, err
	}
	title, err := normalizeNewsTitle(in.Title)
	if err != nil {
		return nil, err
	}
	body := strings.TrimSpace(in.Body)
	if body == "" {
		return nil, BadRequest("资讯正文不能为空")
	}
	summary, err := normalizeNewsSummary(in.Summary)
	if err != nil {
		return nil, err
	}
	tags, err := normalizeNewsTags(in.Tags)
	if err != nil {
		return nil, err
	}
	status, err := normalizeNewsStatus(in.Status, model.NewsDraft)
	if err != nil {
		return nil, err
	}
	slug, err := s.uniqueNewsSlug(in.Slug, title)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	publishedAt := in.PublishedAt
	if status == model.NewsPublished && publishedAt == nil {
		publishedAt = &now
	}

	post := &model.NewsPost{
		ID:          uuid.NewString(),
		Slug:        slug,
		Title:       title,
		Summary:     summary,
		Body:        body,
		CoverURL:    strings.TrimSpace(in.CoverURL),
		Tags:        model.StringList(tags),
		Pinned:      in.Pinned,
		Status:      status,
		AuthorID:    author.ID,
		PublishedAt: publishedAt,
	}
	if err := s.DB.Create(post).Error; err != nil {
		return nil, ErrFromDB(err, "创建资讯失败")
	}
	views, err := s.buildNewsViews([]model.NewsPost{*post})
	if err != nil {
		return nil, err
	}
	return views[0], nil
}

// UpdateNews 管理员局部更新资讯；状态切到 published 且 published_at 为空时写入当前时间。
func (s *Service) UpdateNews(actor *model.User, newsID string, patch NewsPatch) (*NewsView, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequirePermissionForUser(actor, PermNewsPublish); err != nil {
		return nil, err
	}
	var post model.NewsPost
	if err := s.DB.First(&post, "id = ?", newsID).Error; err != nil {
		return nil, NotFound("资讯不存在")
	}

	updates := map[string]any{}
	if patch.Title != nil {
		title, err := normalizeNewsTitle(*patch.Title)
		if err != nil {
			return nil, err
		}
		updates["title"] = title
	}
	if patch.Slug != nil {
		slug, err := s.uniqueNewsSlug(*patch.Slug, post.Title)
		if err != nil {
			return nil, err
		}
		if slug != post.Slug {
			var count int64
			if err := s.DB.Model(&model.NewsPost{}).
				Where("slug = ? AND id <> ?", slug, post.ID).Count(&count).Error; err != nil {
				return nil, err
			}
			if count > 0 {
				return nil, Conflict("该 slug 已被占用")
			}
		}
		updates["slug"] = slug
	}
	if patch.Summary != nil {
		summary, err := normalizeNewsSummary(*patch.Summary)
		if err != nil {
			return nil, err
		}
		updates["summary"] = summary
	}
	if patch.Body != nil {
		body := strings.TrimSpace(*patch.Body)
		if body == "" {
			return nil, BadRequest("资讯正文不能为空")
		}
		updates["body"] = body
	}
	if patch.CoverURL != nil {
		updates["cover_url"] = strings.TrimSpace(*patch.CoverURL)
	}
	if patch.Tags != nil {
		tags, err := normalizeNewsTags(*patch.Tags)
		if err != nil {
			return nil, err
		}
		updates["tags"] = model.StringList(tags)
	}
	if patch.Pinned != nil {
		updates["pinned"] = *patch.Pinned
	}

	nextStatus := post.Status
	if patch.Status != nil {
		status, err := normalizeNewsStatus(*patch.Status, post.Status)
		if err != nil {
			return nil, err
		}
		nextStatus = status
		updates["status"] = status
	}

	switch {
	case patch.PublishedAt != nil:
		updates["published_at"] = *patch.PublishedAt
	case nextStatus == model.NewsPublished && post.PublishedAt == nil:
		// 首次发布：没有发布时间就补当前时间。
		updates["published_at"] = time.Now().UTC()
	}

	if len(updates) > 0 {
		if err := s.DB.Model(&post).Updates(updates).Error; err != nil {
			return nil, ErrFromDB(err, "更新资讯失败")
		}
	}
	if err := s.DB.First(&post, "id = ?", post.ID).Error; err != nil {
		return nil, err
	}
	views, err := s.buildNewsViews([]model.NewsPost{post})
	if err != nil {
		return nil, err
	}
	return views[0], nil
}

// DeleteNews 删除资讯。
//
// actor 是体检修补加的：删稿与建稿 / 改稿同一条生产线，闸门也要同一条
// （news.publish）——此前这条签名连 actor 都没有，任何过了枚举守卫的
// staff 都能删。
func (s *Service) DeleteNews(actor *model.User, newsID string) error {
	if err := s.RequirePermissionForUser(actor, PermNewsPublish); err != nil {
		return err
	}
	res := s.DB.Where("id = ?", newsID).Delete(&model.NewsPost{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return NotFound("资讯不存在")
	}
	return nil
}

// buildNewsViews 把模型转换成视图，并批量补齐作者用户名。
func (s *Service) buildNewsViews(posts []model.NewsPost) ([]*NewsView, error) {
	views := make([]*NewsView, 0, len(posts))
	if len(posts) == 0 {
		return views, nil
	}
	authorIDs := make([]string, 0, len(posts))
	for i := range posts {
		if posts[i].AuthorID != "" {
			authorIDs = append(authorIDs, posts[i].AuthorID)
		}
	}
	names, err := s.usernamesByID(authorIDs)
	if err != nil {
		return nil, err
	}
	for i := range posts {
		post := &posts[i]
		views = append(views, &NewsView{
			ID:          post.ID,
			Slug:        post.Slug,
			Title:       post.Title,
			Summary:     post.Summary,
			Body:        post.Body,
			CoverURL:    post.CoverURL,
			Tags:        newsTags(post.Tags),
			Pinned:      post.Pinned,
			Status:      string(post.Status),
			AuthorID:    post.AuthorID,
			AuthorName:  names[post.AuthorID],
			PublishedAt: post.PublishedAt,
			CreatedAt:   post.CreatedAt,
			UpdatedAt:   post.UpdatedAt,
		})
	}
	return views, nil
}

// usernamesByID 批量取用户名，避免逐条查询用户表。
func (s *Service) usernamesByID(ids []string) (map[string]string, error) {
	out := map[string]string{}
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
	type row struct {
		ID       string
		Username string
	}
	var rows []row
	if err := s.DB.Table("users").Select("id, username").
		Where("id IN ?", unique).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, item := range rows {
		out[item.ID] = item.Username
	}
	return out, nil
}

// uniqueNewsSlug 生成唯一 slug：优先使用显式传入值，其次标题，冲突时加随机后缀。
func (s *Service) uniqueNewsSlug(explicit, title string) (string, error) {
	base := slugify(explicit)
	if base == "" {
		base = slugify(title)
	}
	if base == "" {
		base = "news-" + time.Now().Format("20060102")
	}
	if len(base) > 60 {
		base = base[:60]
	}
	for i := 0; i < 8; i++ {
		candidate := base
		if i > 0 {
			candidate = fmt.Sprintf("%s-%04d", base, rand.Intn(9000)+1000)
		}
		var count int64
		if err := s.DB.Model(&model.NewsPost{}).Where("slug = ?", candidate).Count(&count).Error; err != nil {
			return "", err
		}
		if count == 0 {
			return candidate, nil
		}
	}
	return fmt.Sprintf("%s-%d", base, time.Now().Unix()), nil
}

// newsTags 保证 tags 序列化为 [] 而不是 null。
func newsTags(tags model.StringList) []string {
	out := make([]string, 0, len(tags))
	out = append(out, tags...)
	return out
}

func normalizeNewsTitle(raw string) (string, error) {
	title := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(title)
	if n < newsTitleMin || n > newsTitleMax {
		return "", BadRequest("资讯标题需为 %d-%d 个字符", newsTitleMin, newsTitleMax)
	}
	return title, nil
}

func normalizeNewsSummary(raw string) (string, error) {
	summary := strings.TrimSpace(raw)
	if utf8.RuneCountInString(summary) > newsSummaryMax {
		return "", BadRequest("资讯摘要最多 %d 个字符", newsSummaryMax)
	}
	return summary, nil
}

func normalizeNewsTags(raw []string) ([]string, error) {
	out := make([]string, 0, len(raw))
	seen := map[string]bool{}
	for _, item := range raw {
		tag := strings.TrimSpace(item)
		if tag == "" || seen[tag] {
			continue
		}
		if utf8.RuneCountInString(tag) > newsTagLenMax {
			return nil, BadRequest("单个标签最多 %d 个字符", newsTagLenMax)
		}
		seen[tag] = true
		out = append(out, tag)
	}
	if len(out) > newsTagsMax {
		return nil, BadRequest("标签最多 %d 个", newsTagsMax)
	}
	sort.Strings(out)
	return out, nil
}

func normalizeNewsStatus(raw string, fallback model.NewsStatus) (model.NewsStatus, error) {
	status := model.NewsStatus(strings.ToLower(strings.TrimSpace(raw)))
	if status == "" {
		return fallback, nil
	}
	if !status.Valid() {
		return "", BadRequest("未知资讯状态：%s（可选 draft / published）", raw)
	}
	return status, nil
}

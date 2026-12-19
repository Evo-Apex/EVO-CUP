package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 公告的文案上限：标题一行 160 字符够写「赛季结算补偿公告」这类句子；
// 正文 4000 字符够贴一份短规则。超限直接在入口挡掉，不交给数据库报截断。
const (
	announcementTitleMax = 160
	announcementBodyMax  = 4000
	// announcementListDefault 是后台列表默认条数：公告是低频资源，200 条以内
	// 一次拉完即可，不做翻页。
	announcementListDefault = 200
)

// AnnouncementView 是公告对外的只读形状。
type AnnouncementView struct {
	ID            string    `json:"id"`
	Title         string    `json:"title"`
	Body          string    `json:"body"`
	Published     bool      `json:"published"`
	CreatedBy     string    `json:"createdBy"`
	CreatedByName string    `json:"createdByName"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// CreateAnnouncementInput 是新建公告的请求体。
type CreateAnnouncementInput struct {
	Title     string `json:"title"`
	Body      string `json:"body"`
	Published bool   `json:"published"`
}

// AnnouncementPatch 是编辑公告的请求体：零值与缺省无法区分时由 handler 直接
// 整份替换（公告没有「局部字段」语义，编辑就是重写）。
type AnnouncementPatch struct {
	Title     string `json:"title"`
	Body      string `json:"body"`
	Published bool   `json:"published"`
}

func normalizeAnnouncementTitle(raw string) (string, error) {
	title := strings.TrimSpace(raw)
	if title == "" {
		return "", errors.New("公告标题不能为空")
	}
	if utf8.RuneCountInString(title) > announcementTitleMax {
		return "", errors.New("公告标题最多 160 字符")
	}
	return title, nil
}

func normalizeAnnouncementBody(raw string) (string, error) {
	body := strings.TrimSpace(raw)
	if utf8.RuneCountInString(body) > announcementBodyMax {
		return "", errors.New("公告正文最多 4000 字符")
	}
	return body, nil
}

func (s *Service) buildAnnouncementView(ctx context.Context, row *model.Announcement) *AnnouncementView {
	view := &AnnouncementView{
		ID:        row.ID,
		Title:     row.Title,
		Body:      row.Body,
		Published: row.Published,
		CreatedBy: row.CreatedBy,
		CreatedAt: row.CreatedAt,
		UpdatedAt: row.UpdatedAt,
	}
	if row.CreatedBy != "" {
		var author model.User
		if err := s.DB.WithContext(ctx).Select("id", "username").
			Where("id = ?", row.CreatedBy).First(&author).Error; err == nil {
			view.CreatedByName = author.Username
		}
	}
	return view
}

// AdminAnnouncements 返回后台列表：最新在前，缺省 200 条一次拉完。
func (s *Service) AdminAnnouncements(limit int) ([]*AnnouncementView, error) {
	if limit <= 0 || limit > announcementListDefault {
		limit = announcementListDefault
	}
	var rows []model.Announcement
	if err := s.DB.Order("created_at DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]*AnnouncementView, 0, len(rows))
	for i := range rows {
		out = append(out, s.buildAnnouncementView(context.Background(), &rows[i]))
	}
	return out, nil
}

// ActiveAnnouncement 返回用户端弹窗候选：最新一条已发布公告，没有则 nil。
func (s *Service) ActiveAnnouncement() (*AnnouncementView, error) {
	var row model.Announcement
	err := s.DB.Where("published = ?", true).Order("created_at DESC").First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.buildAnnouncementView(context.Background(), &row), nil
}

// CreateAnnouncement 新建公告并返回视图。
func (s *Service) CreateAnnouncement(actor *model.User, in CreateAnnouncementInput) (*AnnouncementView, error) {
	if err := s.RequirePermissionForUser(actor, PermAnnouncementsManage); err != nil {
		return nil, err
	}
	title, err := normalizeAnnouncementTitle(in.Title)
	if err != nil {
		return nil, err
	}
	body, err := normalizeAnnouncementBody(in.Body)
	if err != nil {
		return nil, err
	}
	row := model.Announcement{
		ID:        uuid.NewString(),
		Title:     title,
		Body:      body,
		Published: in.Published,
	}
	if actor != nil {
		row.CreatedBy = actor.ID
	}
	if err := s.DB.Create(&row).Error; err != nil {
		return nil, err
	}
	return s.buildAnnouncementView(context.Background(), &row), nil
}

// UpdateAnnouncement 整份替换标题 / 正文 / 发布开关。
func (s *Service) UpdateAnnouncement(actor *model.User, announcementID string, patch AnnouncementPatch) (*AnnouncementView, error) {
	if err := s.RequirePermissionForUser(actor, PermAnnouncementsManage); err != nil {
		return nil, err
	}
	if _, err := uuid.Parse(announcementID); err != nil {
		return nil, NotFound("公告不存在")
	}
	title, err := normalizeAnnouncementTitle(patch.Title)
	if err != nil {
		return nil, err
	}
	body, err := normalizeAnnouncementBody(patch.Body)
	if err != nil {
		return nil, err
	}
	var row model.Announcement
	if err := s.DB.Where("id = ?", announcementID).First(&row).Error; err != nil {
		return nil, NotFound("公告不存在")
	}
	row.Title = title
	row.Body = body
	row.Published = patch.Published
	if err := s.DB.Save(&row).Error; err != nil {
		return nil, err
	}
	return s.buildAnnouncementView(context.Background(), &row), nil
}

// DeleteAnnouncement 删除一条公告（弹窗候选随之消失，无需清理已读标记）。
func (s *Service) DeleteAnnouncement(actor *model.User, announcementID string) error {
	if err := s.RequirePermissionForUser(actor, PermAnnouncementsManage); err != nil {
		return err
	}
	if _, err := uuid.Parse(announcementID); err != nil {
		return NotFound("公告不存在")
	}
	res := s.DB.Where("id = ?", announcementID).Delete(&model.Announcement{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return NotFound("公告不存在")
	}
	return nil
}

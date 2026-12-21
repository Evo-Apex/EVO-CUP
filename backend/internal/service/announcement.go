package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 公告的文案上限：标题一行 160 字符够写「赛季结算补偿公告」这类句子；
// 正文 4000 字符够贴一份短规则。超限直接在入口挡掉，不交给数据库报截断。
const (
	announcementTitleMax = 160
	// 波 O：正文走 Markdown + 粘贴贴图，流程指南级别的公告会超 4000 字——
	// 上限提到 20000，跟前端 Textarea 的 maxLength 同口径。
	announcementBodyMax = 20000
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
	Audience      string    `json:"audience"`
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
	// Audience 是弹窗人群：all 全站 / pending 资料待审核 / approved 资料已通过。
	Audience string `json:"audience"`
}

// AnnouncementPatch 是编辑公告的请求体：零值与缺省无法区分时由 handler 直接
// 整份替换（公告没有「局部字段」语义，编辑就是重写）。
type AnnouncementPatch struct {
	Title     string `json:"title"`
	Body      string `json:"body"`
	Published bool   `json:"published"`
	Audience  string `json:"audience"`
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

// normalizeAnnouncementAudience 清洗人群取值；空串按 all（老调用方不传 audience）。
func normalizeAnnouncementAudience(raw string) (string, error) {
	audience := strings.ToLower(strings.TrimSpace(raw))
	if audience == "" {
		return model.AnnAudienceAll, nil
	}
	switch audience {
	case model.AnnAudienceAll, model.AnnAudiencePending, model.AnnAudienceApproved:
		return audience, nil
	default:
		return "", errors.New("未知公告人群（可选 all / pending / approved）")
	}
}

// announcementAudienceMatches 判断一条公告的人群是否罩得住某个用户：
// all 罩全站；pending / approved 对用户的资料审核状态精确匹配。
func announcementAudienceMatches(audience string, user *model.User) bool {
	switch audience {
	case model.AnnAudienceAll, "":
		return true
	case model.AnnAudiencePending:
		return user != nil && user.VerifyStatus == model.VerifyPending
	case model.AnnAudienceApproved:
		return user != nil && user.VerifyStatus == model.VerifyApproved
	default:
		// 未知人群按 all 处理：历史行或手改库时宁可多弹也别漏。
		return true
	}
}

func (s *Service) buildAnnouncementView(ctx context.Context, row *model.Announcement) *AnnouncementView {
	view := &AnnouncementView{
		ID:        row.ID,
		Title:     row.Title,
		Body:      row.Body,
		Published: row.Published,
		Audience:  row.Audience,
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

// ActiveAnnouncement 返回用户端弹窗候选：按当前登录者的资料审核状态，
// 在最新已发布公告里取第一条人群罩得住他的；没有则 nil。
//
// 为什么取 20 条再挑而不是直接 First：人群是「已发布」里的二级过滤，
// 最新一条可能是发给别的群体的，直接取第一会漏掉该弹的那条。
func (s *Service) ActiveAnnouncement(user *model.User) (*AnnouncementView, error) {
	var rows []model.Announcement
	if err := s.DB.Where("published = ?", true).Order("created_at DESC").Limit(20).Find(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		if announcementAudienceMatches(rows[i].Audience, user) {
			return s.buildAnnouncementView(context.Background(), &rows[i]), nil
		}
	}
	return nil, nil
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
	audience, err := normalizeAnnouncementAudience(in.Audience)
	if err != nil {
		return nil, err
	}
	row := model.Announcement{
		ID:        uuid.NewString(),
		Title:     title,
		Body:      body,
		Published: in.Published,
		Audience:  audience,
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
	audience, err := normalizeAnnouncementAudience(patch.Audience)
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
	row.Audience = audience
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

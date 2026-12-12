package service

import (
	"errors"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 反馈类型：Bug / 功能建议 / 其它。
const (
	FeedbackBug     = "bug"
	FeedbackFeature = "feature"
	FeedbackOther   = "other"
	// FeedbackCheat 是「举报开挂 / 炸鱼」：走同一个反馈通道，方便赛事组统一分诊。
	FeedbackCheat = "cheat"
)

// 反馈处理状态：新提交 / 已分诊 / 已解决。
const (
	FeedbackStatusNew      = "new"
	FeedbackStatusTriaged  = "triaged"
	FeedbackStatusResolved = "resolved"
)

const (
	feedbackTitleMax   = 120
	feedbackBodyMax    = 2000
	feedbackContactMax = 160
	feedbackPageMax    = 160
	feedbackTargetMax  = 200
	feedbackListMax    = 200
)

// FeedbackInput 是反馈提交入参（允许匿名，因此没有登录态依赖）。
type FeedbackInput struct {
	Type    string `json:"type"`
	Target  string `json:"target"`
	Title   string `json:"title"`
	Body    string `json:"body"`
	Contact string `json:"contact"`
	Page    string `json:"page"`
}

// CreateFeedback 保存一条反馈；user 为 nil 时按匿名反馈入库。
func (s *Service) CreateFeedback(user *model.User, in FeedbackInput) (*model.Feedback, error) {
	feedbackType, err := normalizeFeedbackType(in.Type)
	if err != nil {
		return nil, err
	}
	title, err := normalizeHallText(in.Title, feedbackTitleMax, "标题", true)
	if err != nil {
		return nil, err
	}
	body, err := normalizeHallText(in.Body, feedbackBodyMax, "反馈内容", true)
	if err != nil {
		return nil, err
	}
	contact, err := normalizeHallText(in.Contact, feedbackContactMax, "联系方式", false)
	if err != nil {
		return nil, err
	}
	page, err := normalizeHallText(in.Page, feedbackPageMax, "页面地址", false)
	if err != nil {
		return nil, err
	}
	target, err := normalizeHallText(in.Target, feedbackTargetMax, "被举报对象", false)
	if err != nil {
		return nil, err
	}
	// 举报类必须写清被举报对象，否则赛事组没法受理。
	if feedbackType == FeedbackCheat && target == "" {
		return nil, BadRequest("举报请填写被举报对象的 EA ID 或昵称")
	}

	entry := &model.Feedback{
		ID:      uuid.NewString(),
		Type:    feedbackType,
		Title:   title,
		Body:    body,
		Contact: contact,
		Page:    page,
		Target:  target,
		Status:  FeedbackStatusNew,
	}
	if user != nil && user.ID != "" {
		id := user.ID
		entry.UserID = &id
	}
	if err := s.DB.Create(entry).Error; err != nil {
		return nil, ErrFromDB(err, "提交反馈失败")
	}
	return entry, nil
}

// AdminFeedback 按状态列出反馈；status 为空或 all 时返回全部，按时间倒序。
func (s *Service) AdminFeedback(status string, limit int) ([]model.Feedback, error) {
	query := s.DB.Model(&model.Feedback{})
	if value := strings.ToLower(strings.TrimSpace(status)); value != "" && value != "all" {
		normalized, err := normalizeFeedbackStatus(value)
		if err != nil {
			return nil, err
		}
		query = query.Where("status = ?", normalized)
	}
	items := make([]model.Feedback, 0, 16)
	if err := query.Order("created_at DESC").
		Limit(normalizeAdminLimit(limit)).Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// AdminFeedbackView 是后台反馈详情：一条完整记录 + 提交人（若还能查到）。
//
// 为什么不直接用 model.Feedback：详情页要显示「谁提的」才能回复与回访 ——
// 但 Feedback 只存了 user_id，列表接口也不做 join（列表不需要这个字段，
// 每条都 join 一次是纯浪费）；详情一次只读一条，多查一次用户是值得的。
//
// UserID/Username/Email 都带 omitempty：匿名反馈（或用户已注销）时
// 这三个字段整块不出现，前端按「匿名」渲染，不会显示成三个空串。
type AdminFeedbackView struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	Title   string `json:"title"`
	Body    string `json:"body"`
	Contact string `json:"contact"`
	Page    string `json:"page"`
	Target  string `json:"target"`
	Status  string `json:"status"`
	// UserID 是提交人；匿名反馈时为空。
	UserID    string    `json:"userId,omitempty"`
	Username  string    `json:"username,omitempty"`
	Email     string    `json:"email,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// AdminFeedbackDetail 读一条反馈的完整记录（后台详情页）。
//
// 「用户不存在」不算 404：反馈本身还在，它只是变成了「匿名历史反馈」——
// 用户注销后再把这条反馈一起藏掉，等于把「当时有人举报过这个人」这件事
// 一起删了，而举报的处置结论恰恰要靠这条记录支撑。
// 所以这里只在反馈行不存在时回 404（含 id 不是 uuid 的情况）。
func (s *Service) AdminFeedbackDetail(actor *model.User, feedbackID string) (*AdminFeedbackView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(feedbackID)
	if id == "" || !bulkIDIsUUID(id) {
		return nil, NotFound("反馈不存在")
	}
	var entry model.Feedback
	if err := s.DB.First(&entry, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("反馈不存在")
		}
		return nil, err
	}

	view := &AdminFeedbackView{
		ID:        entry.ID,
		Type:      entry.Type,
		Title:     entry.Title,
		Body:      entry.Body,
		Contact:   entry.Contact,
		Page:      entry.Page,
		Target:    entry.Target,
		Status:    entry.Status,
		CreatedAt: entry.CreatedAt,
		UpdatedAt: entry.UpdatedAt,
	}
	if entry.UserID != nil {
		if userID := strings.TrimSpace(*entry.UserID); userID != "" {
			view.UserID = userID
			var user model.User
			// 只 select 三个字段：详情不需要整份用户（里面还有哈希、偏好等），
			// 而多读的列一旦被序列化出去就是一次不必要的泄露面。
			if err := s.DB.Select("id, username, email").
				First(&user, "id = ?", view.UserID).Error; err == nil {
				view.Username = user.Username
				view.Email = user.Email
			}
		}
	}
	return view, nil
}

// AdminUpdateFeedbackStatus 管理员推进反馈状态。
func (s *Service) AdminUpdateFeedbackStatus(actor *model.User, feedbackID, status string) (*model.Feedback, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	next, err := normalizeFeedbackStatus(status)
	if err != nil {
		return nil, err
	}
	var entry model.Feedback
	if err := s.DB.First(&entry, "id = ?", strings.TrimSpace(feedbackID)).Error; err != nil {
		return nil, NotFound("反馈不存在")
	}
	if entry.Status != next {
		if err := s.DB.Model(&entry).Update("status", next).Error; err != nil {
			return nil, ErrFromDB(err, "更新反馈状态失败")
		}
		entry.Status = next
		entry.UpdatedAt = time.Now().UTC()
	}
	return &entry, nil
}

func normalizeFeedbackType(raw string) (string, error) {
	// 举报开挂 / 炸鱼走同一个反馈通道，type=cheat，target 填被举报对象。
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return FeedbackOther, nil
	}
	switch value {
	case FeedbackBug, FeedbackFeature, FeedbackOther, FeedbackCheat:
		return value, nil
	default:
		return "", BadRequest("未知反馈类型：%s（可选 bug / feature / cheat / other）", raw)
	}
}

func normalizeFeedbackStatus(raw string) (string, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch value {
	case FeedbackStatusNew, FeedbackStatusTriaged, FeedbackStatusResolved:
		return value, nil
	case "":
		return "", BadRequest("请指定反馈状态")
	default:
		return "", BadRequest("未知反馈状态：%s（可选 new / triaged / resolved）", raw)
	}
}

package service

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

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

// NotifyFeedbackNote 是「运营在反馈上留了备注」的通知类型。
//
// 定义在 feedback.go 而不是 notification.go：这条通知只服务反馈通道，
// 与反馈的状态流转一起改、一起读（与 team_apply.go 的 NotifyTeamVerify 同一做法）。
const NotifyFeedbackNote = "feedback_note"

const (
	feedbackTitleMax   = 120
	feedbackBodyMax    = 2000
	feedbackContactMax = 160
	feedbackPageMax    = 160
	feedbackTargetMax  = 200
	feedbackListMax    = 200
	// feedbackAdminNoteMax 与 feedbacks.admin_note 的 varchar(500) 对齐。
	// 超过列宽的写入会被 Postgres 以 22001 顶回来，运营只看到「服务器开小差」，
	// 而「备注写太长」本该在表单那一步就 400 说清楚。
	feedbackAdminNoteMax = 500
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
//
// 「二次反馈」就是再提交一条（前端在反馈页再填一次）：目前没有独立的
// 「回复某条反馈」接口（feedbacks 表没有 replies 子表），运营在后台留下的
// adminNote 会随通知发回给提交人（见 AdminUpdateFeedback 的 notifyFeedbackNote）。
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
//
// 直接回 model.Feedback（含 adminNote）：列表与详情要显示同一份「运营备注」，
// 列表不做 join 只有用户信息缺席 —— 备注是本表的列，不需要额外查询。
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
	// AdminNote 是运营留下的处理备注（让用户知道要补什么）。
	// 与列表同一列同名（feedback.adminNote）：详情与列表读的是同一份备注，
	// 少了这个字段会让详情页把「已留的备注」显示成空白，运营以为自己没保存。
	AdminNote string `json:"adminNote"`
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
		AdminNote: entry.AdminNote,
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

// AdminFeedbackPatch 是 PATCH /api/admin/feedback/:id 的入参：状态与备注都可选。
//
// 用指针而不是字符串：要区分「没传」与「传了空串」——
// adminNote 传空串是「清空备注」，没传则保持原样；一个 string 字段两种语义合一，
// 前端每次保存都会把旧备注一起回传、运营永远清不掉它。
type AdminFeedbackPatch struct {
	Status    *string `json:"status"`
	AdminNote *string `json:"adminNote"`
}

// Empty 判断这次 PATCH 是不是什么都没改。
//
// 空串的 status 也算「没改」：状态没有「清空」这个动作，只可能是表单留了个空选项；
// 一个什么字段都没给（或只给了空 status）的 PATCH 应当 400，
// 而不是回 200 让运营以为自己保存成功了。
func (p AdminFeedbackPatch) Empty() bool {
	return p.AdminNote == nil &&
		(p.Status == nil || strings.TrimSpace(*p.Status) == "")
}

// normalizeFeedbackAdminNote 归一运营备注：去空白、最多 500 个字符（列宽）。
//
// 空串是合法的：它表示「把备注清掉」。不把空串判成 400，是因为运营
// 写错一句之后唯一的补救就是把那句删掉 —— 判成错误等于逼人再写一句废话。
func normalizeFeedbackAdminNote(raw string) (string, error) {
	note := strings.TrimSpace(raw)
	if utf8.RuneCountInString(note) > feedbackAdminNoteMax {
		return "", BadRequest("运营备注最多 %d 个字符", feedbackAdminNoteMax)
	}
	return note, nil
}

// adminFeedbackColumns 计算 PATCH 真正要写的列（纯函数，可脱库断言）。
//
// 两个字段都按值比对：前端每次打开弹窗都会把当前状态 / 备注一起回传，
// 无脑写一遍会把 updated_at 顶成「刚刚」，让队列的排序从
// 「谁最后真正改了什么」变成「谁最后点了保存」。
//
// 第二个返回值（noteChanged）表示备注真的变了：只有它才该给提交人发通知，
// 状态流转、或者原样保存都不该让用户收到一条「运营回复了你」。
func adminFeedbackColumns(entry *model.Feedback, patch AdminFeedbackPatch) (map[string]any, bool, error) {
	if entry == nil {
		return nil, false, NotFound("反馈不存在")
	}
	columns := make(map[string]any, 3)
	noteChanged := false
	if patch.Status != nil {
		if raw := strings.TrimSpace(*patch.Status); raw != "" {
			status, err := normalizeFeedbackStatus(raw)
			if err != nil {
				return nil, false, err
			}
			if status != entry.Status {
				columns["status"] = status
			}
		}
	}
	if patch.AdminNote != nil {
		note, err := normalizeFeedbackAdminNote(*patch.AdminNote)
		if err != nil {
			return nil, false, err
		}
		if note != entry.AdminNote {
			columns["admin_note"] = note
			noteChanged = true
		}
	}
	return columns, noteChanged, nil
}

// feedbackNoteNotifyBody 拼「运营回复了你」的通知正文。
//
// 通知正文上限 280 字、备注上限 500 字：直接拼会被 Notify 截在半句话上，
// 这里显式把备注截到 160 并补一个省略号，标题也截到 40 ——
// 运营在后台能看到完整备注，用户至少能看到「是在哪一条上回复的」。
func feedbackNoteNotifyBody(title, note string) string {
	const noteLimit = 160
	summary := note
	if runes := []rune(note); len(runes) > noteLimit {
		summary = string(runes[:noteLimit]) + "…"
	}
	return "你在反馈「" + clipRunes(strings.TrimSpace(title), 40) + "」里收到一条回复：" + summary +
		"。需要补充信息时可以在反馈页再次提交。"
}

// AdminUpdateFeedback 更新一条反馈的处理状态 / 运营备注（一个 PATCH 两件事）。
//
// 为什么合成一个方法：运营在同一个详情弹窗里改状态、写备注，
// 分成两个接口会让他点一次「保存」发两条请求 —— 第二条失败时
// 状态已经改了、备注没写，界面上却只弹一句「保存失败」。
func (s *Service) AdminUpdateFeedback(actor *model.User, feedbackID string, patch AdminFeedbackPatch) (*model.Feedback, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	if patch.Empty() {
		return nil, BadRequest("请指定要更新的状态或备注")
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

	columns, noteChanged, err := adminFeedbackColumns(&entry, patch)
	if err != nil {
		return nil, err
	}
	// 什么都没变：回当前记录（200），而不是再写一次 updated_at。
	// 运营重复点两次保存不该让这条反馈跳到队列最前面。
	if len(columns) == 0 {
		return &entry, nil
	}
	// updated_at 显式写：map 更新里 GORM 不一定会自动补这一列，
	// 而队列按 updated_at 排序，漏了它会让刚处理过的条目沉在最后。
	columns["updated_at"] = time.Now().UTC()
	if err := s.DB.Model(&model.Feedback{}).Where("id = ?", entry.ID).Updates(columns).Error; err != nil {
		return nil, ErrFromDB(err, "更新反馈失败")
	}

	// 通知放在写库成功之后：写失败却已经发「运营回复了你」，
	// 用户点进反馈页只会看到一句旧备注，然后以为通知发错了。
	if noteChanged {
		if note, ok := columns["admin_note"].(string); ok && note != "" {
			s.notifyFeedbackNote(&entry, note)
		}
	}

	if err := s.DB.First(&entry, "id = ?", entry.ID).Error; err != nil {
		return nil, err
	}
	return &entry, nil
}

// notifyFeedbackNote 把「运营留了备注」发给提交人。
//
// 匿名反馈没有收件人（user_id 为空），什么都不发：这一点与反馈本身
// 允许匿名提交一致 —— 收不到通知不等于处理不了，只是没人可回访。
func (s *Service) notifyFeedbackNote(entry *model.Feedback, note string) {
	if entry == nil || entry.UserID == nil {
		return
	}
	userID := strings.TrimSpace(*entry.UserID)
	if userID == "" {
		return
	}
	s.notify(userID, NotifyFeedbackNote, "反馈已回复", feedbackNoteNotifyBody(entry.Title, note), "/feedback")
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

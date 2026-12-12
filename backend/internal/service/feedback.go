package service

import (
	"errors"
	"sort"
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

// 反馈回复的作者类型。
//
// 两种类型共用 feedback_replies 一张表（见 model.FeedbackReply）：
//   - user 是提交人自己在反馈下的补充；
//   - staff 是运营在后台给出的回复。
//
// 不落「具体是谁写的」以外的东西：作者类型只决定前端气泡的左右与配色，
// 具体昵称在回包里由 users 表补齐（见 FeedbackReplyView.Username）。
const (
	FeedbackAuthorUser  = "user"
	FeedbackAuthorStaff = "staff"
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
	// feedbackReplyBodyMax 与 feedback_replies.body 的 varchar(1000) 对齐。
	// 同一条列宽：超长值会被 Postgres 以 22001 拒掉，而那时回复已经「看起来发出去了」。
	feedbackReplyBodyMax = 1000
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

// CreateFeedbackReply 是提交人为自己的反馈补一条回复（登录，且只能回自己的）。
//
// 为什么不做匿名回复：反馈允许匿名提交，但「回复」需要一条能通知到的账号 ——
// 匿名的回执没有归属，发一条回复既推不回给人，也无法在后台确认「是谁补的」。
//
// 校验顺序：登录 → 内容 → 反馈与归属。内容放在查库之前，空回复不必多读一次库；
// 归属放在内容之后，非本人即使写了合法内容也拿不到「这条反馈存在」以外的信息。
//
// 回复不会改反馈状态：运营还没看过这条补充，替它标成「已解决」只会让队列失真；
// 状态流转仍由后台 PATCH /api/admin/feedback/:id 决定（见 AdminUpdateFeedback）。
func (s *Service) CreateFeedbackReply(actor *model.User, feedbackID, body string) (*FeedbackReplyView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	text, err := normalizeFeedbackReplyBody(body)
	if err != nil {
		return nil, err
	}
	entry, err := s.loadFeedbackForReply(feedbackID)
	if err != nil {
		return nil, err
	}
	if !feedbackReplyOwnedBy(entry, actor.ID) {
		return nil, Forbidden("只能回复自己的反馈")
	}

	reply := newFeedbackReply(entry.ID, actor.ID, FeedbackAuthorUser, text, time.Now())
	if err := s.DB.Create(reply).Error; err != nil {
		return nil, ErrFromDB(err, "提交反馈回复失败")
	}
	view := feedbackReplyView(reply, actor.Username)
	return &view, nil
}

// FeedbackDetail 读提交人自己的反馈详情 + 回复时间线（登录，且只能看自己的）。
//
// 与后台详情分开：这里不返回提交人昵称 / 邮箱（用户自己的资料不必再从反馈回一次），
// 但把运营备注（AdminNote）带上 —— 它是给提交人看的「请补什么」，
// 少了它，用户收到「反馈已回复」的通知点进来却看不到那句回复说了什么。
func (s *Service) FeedbackDetail(actor *model.User, feedbackID string) (*FeedbackDetailView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	entry, err := s.loadFeedbackForReply(feedbackID)
	if err != nil {
		return nil, err
	}
	if !feedbackReplyOwnedBy(entry, actor.ID) {
		return nil, Forbidden("只能查看自己的反馈")
	}
	replies, err := s.feedbackReplies(entry.ID)
	if err != nil {
		return nil, err
	}
	return &FeedbackDetailView{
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
		Replies:   replies,
	}, nil
}

// MarkFeedbackRepliesSeen 把「我名下反馈」的全部运营回复刷成已读（v33 · E-2）。
//
// 一条 UPDATE 打完，不逐条读再写：已读是水位语义（last_seen_at = 现在），
// 之后新到的运营回复 last_seen_at 仍是 NULL，自然重新变成未读 ——
// 不需要「读完一条销一条」的账本，也就不存在销账漏网的中间态。
//
// 只刷 staff 回复：用户自己的补充没有「已读未读」，
// 顺手把它们也刷了只会让后台的分诊水位跟着用户的行为乱跳。
// 匿名反馈（user_id 为空）不在任何人的名下，天然不参与。
func (s *Service) MarkFeedbackRepliesSeen(actor *model.User) (int64, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return 0, Unauthorized("请先登录")
	}
	userID := strings.TrimSpace(actor.ID)
	result := s.DB.Model(&model.FeedbackReply{}).
		Where("author_type = ?", FeedbackAuthorStaff).
		Where("feedback_id IN (?)", s.DB.Model(&model.Feedback{}).
			Select("id").Where("user_id = ?", userID)).
		Update("last_seen_at", time.Now().UTC())
	if result.Error != nil {
		return 0, ErrFromDB(result.Error, "标记反馈已读失败")
	}
	return result.RowsAffected, nil
}

// FeedbackUnreadCount 数「我还没读过的运营回复」（v33 · E-2）。
//
// 未读口径与 MarkFeedbackRepliesSeen 的水位语义严格互补：
// last_seen_at 为空（从没刷过）或早于回复自身的 created_at（刷完之后又来的新回复）
// 都算未读。两条 SQL 用同一组条件，角标与「标记已读」不会出现对不上的缝隙。
//
// 只数 staff 回复；登录守卫与 MarkFeedbackRepliesSeen 同口径（未登录回 401，
// 前端按「没登录 = 没角标」处理，不弹错）。
func (s *Service) FeedbackUnreadCount(actor *model.User) (int64, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return 0, Unauthorized("请先登录")
	}
	userID := strings.TrimSpace(actor.ID)
	var count int64
	if err := s.DB.Model(&model.FeedbackReply{}).
		Where("author_type = ?", FeedbackAuthorStaff).
		Where("feedback_id IN (?)", s.DB.Model(&model.Feedback{}).
			Select("id").Where("user_id = ?", userID)).
		Where("last_seen_at IS NULL OR last_seen_at < created_at").
		Count(&count).Error; err != nil {
		return 0, ErrFromDB(err, "读取反馈未读数失败")
	}
	return count, nil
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

// FeedbackReplyView 是反馈时间线上的一条回复（用户补充 / 运营回复共用同一形状）。
//
// 为什么不直接回 model.FeedbackReply：模型里只有 user_id，前端拿不到昵称；
// 而且模型的 User 关联一旦被预加载，整份用户对象（含邮箱等）都有被序列化出去的风险 ——
// 这里只挑出「谁、哪种身份、说了什么、什么时候」四件事。
//
// AuthorType 是作者类型（user / staff），前端按它决定气泡方向；UserID/AuthorName
// 都带 omitempty：账号注销后回复本身还在，那两个字段整块不出现，前端按「已注销」渲染。
//
// 昵称字段叫 authorName 而不是 username：与 HallCommentView 的 authorName 同一套
// 展示契约（后台时间线 / 用户详情都按这个名字读），不必为「大厅评论」与
// 「反馈回复」各记一个字段名。
type FeedbackReplyView struct {
	ID         string    `json:"id"`
	FeedbackID string    `json:"feedbackId"`
	AuthorType string    `json:"authorType"`
	Body       string    `json:"body"`
	UserID     string    `json:"userId,omitempty"`
	AuthorName string    `json:"authorName,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
	// LastSeenAt 是提交人读过这条回复的时间（v33 · E-2）：
	// 只有运营回复带它；空值 = 未读。后台时间线按它标「已读 / 未读」。
	LastSeenAt *time.Time `json:"lastSeenAt,omitempty"`
}

// FeedbackDetailView 是用户端的反馈详情：自己的反馈 + 回复时间线。
//
// 与后台详情（AdminFeedbackView）分开而不是共用一个类型：
// 后台详情要带提交人昵称 / 邮箱（运营回访用），用户详情不该把「后台还能看到统计」
// 这类字段一起带到公开回包里；两边共用的只有反馈本身的字段与 replies。
//
// Replies 永远是非 nil 切片（服务层用 make 初始化）：前端直接 forEach，
// null 会让详情页在「还没有回复」时直接崩掉。
type FeedbackDetailView struct {
	ID        string              `json:"id"`
	Type      string              `json:"type"`
	Title     string              `json:"title"`
	Body      string              `json:"body"`
	Contact   string              `json:"contact"`
	Page      string              `json:"page"`
	Target    string              `json:"target"`
	Status    string              `json:"status"`
	AdminNote string              `json:"adminNote"`
	CreatedAt time.Time           `json:"createdAt"`
	UpdatedAt time.Time           `json:"updatedAt"`
	Replies   []FeedbackReplyView `json:"replies"`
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
	// Replies 是与提交人之间的回复时间线（按 createdAt 升序）。
	// 与用户详情共用同一份形状：运营在后台看到的顺序必须和用户看到的一样，
	// 否则「谁先回的」会在两边给出两个答案。
	Replies []FeedbackReplyView `json:"replies"`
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
	// 时间线在详情里一次读齐：运营打开一条反馈就能看到「用户补了什么、自己回过什么」，
	// 不必再点一次「加载回复」；每次详情只读一条，多一次查询是值得的。
	replies, err := s.feedbackReplies(entry.ID)
	if err != nil {
		return nil, err
	}
	view.Replies = replies
	return view, nil
}

// AdminCreateFeedbackReply 是运营在后台回复一条反馈（feedback.manage）。
//
// 权限：feedback.manage —— 回复会随通知发给提交人、也会出现在详情里，
// 等于「以官方口径回应用户」，与「看这条反馈」是同一格能力（见 adminDetail）。
//
// 通知只发给提交人（匿名反馈没有收件人，什么都不发）：用户自己的回复
// 不通知运营 —— 后台队列本来就是运营主动打开看的，再塞一条通知只会让
// 「未读」变成「有没有人补过话」的噪音。
//
// 通知放在写库成功之后：写失败却已经发了「运营回复了你」，
// 用户点进来只会看到一句旧内容，然后以为通知发错了。
func (s *Service) AdminCreateFeedbackReply(actor *model.User, feedbackID, body string) (*FeedbackReplyView, error) {
	if err := s.RequirePermission(roleString(actor), PermFeedbackManage); err != nil {
		return nil, err
	}
	text, err := normalizeFeedbackReplyBody(body)
	if err != nil {
		return nil, err
	}
	entry, err := s.loadFeedbackForReply(feedbackID)
	if err != nil {
		return nil, err
	}

	reply := newFeedbackReply(entry.ID, actor.ID, FeedbackAuthorStaff, text, time.Now())
	if err := s.DB.Create(reply).Error; err != nil {
		return nil, ErrFromDB(err, "回复反馈失败")
	}
	s.notifyFeedbackReply(entry, text)
	view := feedbackReplyView(reply, actor.Username)
	return &view, nil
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

// loadFeedbackForReply 读一条反馈（用户详情 / 用户回复共用）。
//
// id 为空或不是 UUID、行不存在都回 404：与后台详情同一口径，
// 前端不必为「格式不对」与「已经删了」显示两种不同的错误。
func (s *Service) loadFeedbackForReply(feedbackID string) (*model.Feedback, error) {
	id := strings.TrimSpace(feedbackID)
	if id == "" || !bulkIDIsUUID(id) {
		return nil, NotFound("反馈不存在")
	}
	var entry model.Feedback
	if err := s.DB.First(&entry, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("反馈不存在")
		}
		return nil, ErrFromDB(err, "读取反馈失败")
	}
	return &entry, nil
}

// feedbackReplies 读一条反馈的完整回复时间线（升序）。
//
// 排序放在 SQL 里（created_at + id）：同一时刻的两条需要一个稳定的次序，
// 只按 created_at 排会让两条回复在两次刷新之间换位置。
func (s *Service) feedbackReplies(feedbackID string) ([]FeedbackReplyView, error) {
	replies := make([]model.FeedbackReply, 0, 8)
	if err := s.DB.Where("feedback_id = ?", feedbackID).
		Order("created_at ASC").Order("id ASC").Find(&replies).Error; err != nil {
		return nil, ErrFromDB(err, "读取反馈回复失败")
	}
	usernames, err := s.feedbackReplyUsernames(replies)
	if err != nil {
		return nil, err
	}
	return feedbackReplyViews(replies, usernames), nil
}

// feedbackReplyUsernames 批量取回复作者的昵称（一次 IN 查询，不逐条查用户）。
//
// 只 select id / username：回复气泡不需要邮箱、角色或哈希；
// 用 dedupeIDs 去空去重，避免 IN (”) 被 Postgres 当成非法 uuid。
func (s *Service) feedbackReplyUsernames(replies []model.FeedbackReply) (map[string]string, error) {
	ids := make([]string, 0, len(replies))
	for i := range replies {
		ids = append(ids, replies[i].UserID)
	}
	unique := dedupeIDs(ids)
	out := make(map[string]string, len(unique))
	if len(unique) == 0 {
		return out, nil
	}
	var users []model.User
	if err := s.DB.Select("id, username").Where("id IN ?", unique).
		Find(&users).Error; err != nil {
		return nil, ErrFromDB(err, "读取反馈回复作者失败")
	}
	for i := range users {
		out[users[i].ID] = users[i].Username
	}
	return out, nil
}

// notifyFeedbackReply 把「运营回复了你」发给提交人。
//
// 沿用 NotifyFeedbackNote 这个类型：前端已经按它渲染「反馈已回复」的通知，
// 多一个 feedback_reply 只会多一段没上线的图标 / 跳转映射；两者点进去
// 都是同一个反馈详情，正文也由同一个 feedbackNoteNotifyBody 拼装。
func (s *Service) notifyFeedbackReply(entry *model.Feedback, body string) {
	if entry == nil || entry.UserID == nil {
		return
	}
	userID := strings.TrimSpace(*entry.UserID)
	if userID == "" {
		return
	}
	s.notify(userID, NotifyFeedbackNote, "反馈已回复", feedbackNoteNotifyBody(entry.Title, body), "/feedback")
}

// normalizeFeedbackReplyBody 归一回复正文：去空白、必填、最多 1000 个字符。
//
// 空回复判成 400 而不是「发一条空白」：空白气泡在两边都看不出「谁说了什么」，
// 而运营往往会以为用户已经补充过、回头找不到任何内容。
func normalizeFeedbackReplyBody(raw string) (string, error) {
	body := strings.TrimSpace(raw)
	if body == "" {
		return "", BadRequest("请填写回复内容")
	}
	if utf8.RuneCountInString(body) > feedbackReplyBodyMax {
		return "", BadRequest("回复最多 %d 个字符", feedbackReplyBodyMax)
	}
	return body, nil
}

// feedbackReplyOwnedBy 判断反馈是否属于该用户（匿名反馈没有主人）。
//
// 不比较指针：指向同一个 id 的两个字符串也可以是不同的指针；
// 空串 / 空白都按「没有归属」处理，与 feedbacks.user_id 可空的语义一致。
func feedbackReplyOwnedBy(entry *model.Feedback, userID string) bool {
	if entry == nil || entry.UserID == nil {
		return false
	}
	owner := strings.TrimSpace(*entry.UserID)
	actor := strings.TrimSpace(userID)
	return owner != "" && actor != "" && owner == actor
}

// sortFeedbackReplies 按「时间升序、同一时刻按 id 升序」排时间线。
//
// 同一时刻用 id 兜底：created_at 在 Postgres 是微秒精度，但测试 / 手写快照
// 里可能出现同一秒的多条；不稳定排序会让两次请求给出两个「谁先谁后」。
func sortFeedbackReplies(replies []model.FeedbackReply) {
	sort.SliceStable(replies, func(i, j int) bool {
		if replies[i].CreatedAt.Equal(replies[j].CreatedAt) {
			return replies[i].ID < replies[j].ID
		}
		return replies[i].CreatedAt.Before(replies[j].CreatedAt)
	})
}

// feedbackReplyViews 把回复行转换成回包（纯函数；会就地排序入参切片）。
//
// 昵称缺失（用户注销 / 查询失败）时留空：回包仍然给出作者类型与内容，
// 前端按「已注销」渲染，而不是把整条回复从时间线里藏掉。
func feedbackReplyViews(replies []model.FeedbackReply, usernames map[string]string) []FeedbackReplyView {
	sortFeedbackReplies(replies)
	out := make([]FeedbackReplyView, 0, len(replies))
	for i := range replies {
		out = append(out, feedbackReplyView(&replies[i], usernames[replies[i].UserID]))
	}
	return out
}

// newFeedbackReply 造一条待写入的回复（纯函数，方便单测作者类型与时间）。
//
// AuthorType 由调用方显式传入而不是按「有没有后台权限」猜：
// 用户回复与运营回复走的是两条入口（CreateFeedbackReply / AdminCreateFeedbackReply），
// 在入口里定身份比在写库处再判一次角色要清楚；这里只负责把字段装好。
func newFeedbackReply(feedbackID, userID, authorType, body string, now time.Time) *model.FeedbackReply {
	return &model.FeedbackReply{
		ID:         uuid.NewString(),
		FeedbackID: strings.TrimSpace(feedbackID),
		UserID:     strings.TrimSpace(userID),
		AuthorType: authorType,
		Body:       body,
		CreatedAt:  now.UTC(),
	}
}

// feedbackReplyView 拼一条回复回包（含昵称）。
//
// AuthorType 缺省按 user 回：模型列有 default 'user'，但手写快照 / 旧行里
// 可能是空串；前端把空串当成「非 user」就会把用户补充渲染成运营回复。
func feedbackReplyView(reply *model.FeedbackReply, authorName string) FeedbackReplyView {
	if reply == nil {
		return FeedbackReplyView{}
	}
	authorType := strings.TrimSpace(reply.AuthorType)
	if authorType == "" {
		authorType = FeedbackAuthorUser
	}
	view := FeedbackReplyView{
		ID:         reply.ID,
		FeedbackID: reply.FeedbackID,
		AuthorType: authorType,
		Body:       reply.Body,
		CreatedAt:  reply.CreatedAt,
	}
	if reply.LastSeenAt != nil {
		view.LastSeenAt = reply.LastSeenAt
	}
	if userID := strings.TrimSpace(reply.UserID); userID != "" {
		view.UserID = userID
	}
	view.AuthorName = strings.TrimSpace(authorName)
	return view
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

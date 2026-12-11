package service

import (
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「聊天举报」：选手举报一条消息 → 后台处理（驳回 / 删消息 / 禁言）。
//
// 为什么举报要单独落表，而不是复用屏蔽词或禁言：
//   - 词表是「机器判定」，只能拦已知的坏词；举报是「人判定」，覆盖代练、人身攻击、
//     阴阳怪气这些词表写不出来的东西；
//   - 举报行的价值是「谁在什么时候觉得哪句话有问题」这条流程记录：
//     删掉消息、禁言作者都只是处理结果，流程本身要能复盘（驳回也是结论）。
//
// 状态机只有一条：open → resolved / dismissed，之后不再变动。
// 已处理的举报再处理返回 409：重复禁言会让时长被意外续期，
// 重复删消息虽然没有副作用，但「同一个举报被处理了两次」的流水是错的。

const (
	// chatReportNoteMax 与 model.ChatReport.Note 的列宽（size:300）对齐。
	chatReportNoteMax = 300

	// chatReportSnippetMax：后台列表里每条举报只展示 60 字正文片段。
	// 举报列表一屏要看几十条，整段正文会把「谁举报了什么理由」挤出视野；
	// 需要看全文时后台可以点进消息详情。
	chatReportSnippetMax = 60

	// chatReportLimitDefault / chatReportLimitMax：后台举报列表分页口径。
	chatReportLimitDefault = 50
	chatReportLimitMax     = 200

	// chatReportMuteDefaultMinutes 是「举报处理时顺手禁言」的默认时长（60 分钟 = 1 小时）。
	// 取 1 小时而不是 7 天：举报处理是「先止血」，是否升级成长期禁言应该由人再决定一次。
	chatReportMuteDefaultMinutes = 60
)

// 举报理由白名单。取值用英文短词是为了入库稳定（中文标签随时可改，键不能改），
// 展示文案由 reportReasonLabel 单独映射。
const (
	reportReasonAbuse    = "abuse"
	reportReasonPolitics = "politics"
	reportReasonSexual   = "sexual"
	reportReasonSpam     = "spam"
	reportReasonOther    = "other"
)

// ChatReportView 是后台举报列表的一行：
// 除了举报本身，还带被举报消息的片段 / 作者与举报人用户名 ——
// 处理人不用回表反查就能判断「这条举报该不该成立」。
type ChatReportView struct {
	ID                string                 `json:"id"`
	MessageID         string                 `json:"messageId"`
	RoomType          model.ChatRoomType     `json:"roomType"`
	RoomID            string                 `json:"roomId"`
	MessageSnippet    string                 `json:"messageSnippet"`
	MessageDeleted    bool                   `json:"messageDeleted"`
	MessageAuthorID   string                 `json:"messageAuthorId,omitempty"`
	MessageAuthorName string                 `json:"messageAuthorName,omitempty"`
	ReporterID        string                 `json:"reporterId"`
	ReporterName      string                 `json:"reporterName,omitempty"`
	Reason            string                 `json:"reason"`
	ReasonLabel       string                 `json:"reasonLabel"`
	Note              string                 `json:"note,omitempty"`
	Status            model.ChatReportStatus `json:"status"`
	HandledBy         string                 `json:"handledBy,omitempty"`
	HandledAt         *time.Time             `json:"handledAt,omitempty"`
	CreatedAt         time.Time              `json:"createdAt"`
}

// normalizeReportReason 校验举报理由白名单，容忍大小写与首尾空白。
//
// 白名单而不是自由文本：理由决定后台的处理路径（spam 直接删、「other」要看全文），
// 自由文本会让统计「哪类举报最多」变成一次人工归类。
func normalizeReportReason(raw string) (string, error) {
	reason := strings.ToLower(strings.TrimSpace(raw))
	switch reason {
	case reportReasonAbuse, reportReasonPolitics, reportReasonSexual, reportReasonSpam, reportReasonOther:
		return reason, nil
	default:
		return "", BadRequest("未知的举报理由：%s（可选 abuse / politics / sexual / spam / other）", strings.TrimSpace(raw))
	}
}

// reportReasonLabel 把入库的理由翻译成后台看得懂的中文。
func reportReasonLabel(reason string) string {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case reportReasonAbuse:
		return "辱骂攻击"
	case reportReasonPolitics:
		return "政治敏感"
	case reportReasonSexual:
		return "色情低俗"
	case reportReasonSpam:
		return "广告刷屏"
	case reportReasonOther:
		return "其他"
	default:
		return "未知理由"
	}
}

// normalizeReportStatus 把 ?status= 归一成「要过滤的状态」或空串（不过滤）。
//
// 空值与 all 都表示「全部」：后台首屏默认就是待处理 + 已处理的混合列表。
// 拼错的状态要报错 —— 静默回落成「不过滤」会让人以为「已处理的举报一条都没有」。
func normalizeReportStatus(raw string) (model.ChatReportStatus, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch value {
	case "", "all", "any":
		return "", nil
	}
	status := model.ChatReportStatus(value)
	switch status {
	case model.ReportOpen, model.ReportResolved, model.ReportDismissed:
		return status, nil
	default:
		return "", BadRequest("未知的举报状态：%s（可选 open / resolved / dismissed）", strings.TrimSpace(raw))
	}
}

// hasOpenChatReport 判断「同一个人是否已经举报过同一条消息且还没处理完」。
//
// 抽成纯函数是因为这条规则最容易写错：如果把已驳回 / 已处理的举报也算进去，
// 用户就再也没有机会举报第二次（比如第一次被误判驳回）；
// 反过来完全不查重，同一条消息可以被一个人刷出几十条举报把后台淹掉。
func hasOpenChatReport(rows []model.ChatReport, reporterID, messageID string) bool {
	reporterID = strings.TrimSpace(reporterID)
	messageID = strings.TrimSpace(messageID)
	if reporterID == "" || messageID == "" {
		return false
	}
	for i := range rows {
		row := &rows[i]
		if row.Status != model.ReportOpen {
			continue
		}
		if strings.EqualFold(row.ReporterID, reporterID) && strings.EqualFold(row.MessageID, messageID) {
			return true
		}
	}
	return false
}

// chatReportPlan 是「处理动作 → 落库状态 + 要触发的副作用」的展开结果。
//
// 用结构体而不是在用例里 switch 三次：动作、结果状态、副作用是一组必须同步变化的事实，
// 分开写最容易出现「加了新动作但忘了改状态」这种静默 bug。
type chatReportPlan struct {
	Status model.ChatReportStatus
	Delete bool
	Mute   bool
}

// resolvePlan 校验处理动作并展开成执行计划。
func resolvePlan(action string) (chatReportPlan, error) {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "dismiss":
		return chatReportPlan{Status: model.ReportDismissed}, nil
	case "delete_message":
		return chatReportPlan{Status: model.ReportResolved, Delete: true}, nil
	case "mute_user":
		return chatReportPlan{Status: model.ReportResolved, Mute: true}, nil
	default:
		return chatReportPlan{}, BadRequest("未知的举报处理动作：%s（可选 dismiss / delete_message / mute_user）", strings.TrimSpace(action))
	}
}

// planMuteMinutes 归一「举报处理时的禁言时长」。
//
// 不传（<=0）按 60 分钟算，越界钳到 1 分钟–7 天：
// AdminMuteUser 对越界会回 400，而「举报处理」这一步不该因为前端少传一个字段就整体失败。
func planMuteMinutes(minutes int) int {
	if minutes <= 0 {
		return chatReportMuteDefaultMinutes
	}
	if minutes < chatMuteMinMinutes {
		return chatMuteMinMinutes
	}
	if minutes > chatMuteMaxMinutes {
		return chatMuteMaxMinutes
	}
	return minutes
}

// ReportChatMessage 提交一条举报。
//
// 顺序有讲究：先判消息「存在且未删除」，再判「不是自己」，最后查重。
// 如果先查重，一条已被删除的消息在重复举报时会被回成 409「你已举报过」，
// 而用户真正需要知道的是「这条消息已经没了」。
func (s *Service) ReportChatMessage(actor *model.User, messageID, reason, note string) (*ChatReportView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	id := strings.TrimSpace(messageID)
	if id == "" {
		return nil, BadRequest("缺少消息标识")
	}
	normalizedReason, err := normalizeReportReason(reason)
	if err != nil {
		return nil, err
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > chatReportNoteMax {
		return nil, BadRequest("补充说明最多 %d 个字符", chatReportNoteMax)
	}

	var msg model.ChatMessage
	err = s.DB.Preload("User").Where("id::text = ?", id).Take(&msg).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("消息不存在")
	}
	if err != nil {
		return nil, err
	}
	// 已删除的消息不开放举报：内容已经从房间消失，处理动作没有可执行的对象。
	if msg.DeletedAt != nil {
		return nil, NotFound("消息已被删除，无需举报")
	}
	if msg.UserID == actor.ID {
		return nil, BadRequest("不能举报自己发的消息")
	}

	var existing []model.ChatReport
	if err := s.DB.Where("reporter_id = ? AND message_id = ?", actor.ID, msg.ID).
		Find(&existing).Error; err != nil {
		return nil, err
	}
	if hasOpenChatReport(existing, actor.ID, msg.ID) {
		return nil, Conflict("你已经举报过这条消息，正在等待处理")
	}

	now := time.Now().UTC()
	report := &model.ChatReport{
		ID:         uuid.NewString(),
		MessageID:  msg.ID,
		ReporterID: actor.ID,
		Reason:     normalizedReason,
		Note:       note,
		Status:     model.ReportOpen,
		CreatedAt:  now,
	}
	// Omit("handled_by")：列是 uuid，零值空串会被 Postgres 判成非法 uuid（22P02）。
	// 刚提交的举报本来就没人处理过，这一列该留 NULL 而不是空串。
	if err := s.DB.Omit("handled_by").Create(report).Error; err != nil {
		return nil, ErrFromDB(err, "提交举报失败")
	}

	view := &ChatReportView{
		ID:                report.ID,
		MessageID:         msg.ID,
		RoomType:          msg.RoomType,
		RoomID:            msg.RoomID,
		MessageSnippet:    clipRunes(msg.Body, chatReportSnippetMax),
		MessageDeleted:    false,
		MessageAuthorID:   msg.UserID,
		MessageAuthorName: chatUsername(msg.User),
		ReporterID:        actor.ID,
		ReporterName:      strings.TrimSpace(actor.Username),
		Reason:            report.Reason,
		ReasonLabel:       reportReasonLabel(report.Reason),
		Note:              report.Note,
		Status:            report.Status,
		CreatedAt:         report.CreatedAt,
	}
	return view, nil
}

// AdminChatReports 按状态检索举报：返回当前页 items 与同一 where 下的 total。
//
// 消息正文与用户名一次性批量补齐（先取本页举报，再按 ID 集合查消息与用户），
// 而不是逐行回表：一页 200 条就是 400 次往返，后台列表会明显卡顿。
func (s *Service) AdminChatReports(status string, limit, offset int) ([]*ChatReportView, int64, error) {
	normalizedStatus, err := normalizeReportStatus(status)
	if err != nil {
		return nil, 0, err
	}
	pageLimit := limit
	if pageLimit <= 0 {
		pageLimit = chatReportLimitDefault
	}
	if pageLimit > chatReportLimitMax {
		pageLimit = chatReportLimitMax
	}
	if offset < 0 {
		offset = 0
	}

	scope := func(db *gorm.DB) *gorm.DB {
		db = db.Model(&model.ChatReport{})
		if normalizedStatus != "" {
			db = db.Where("status = ?", normalizedStatus)
		}
		return db
	}

	var total int64
	if err := scope(s.DB).Count(&total).Error; err != nil {
		return nil, 0, err
	}

	var rows []model.ChatReport
	if err := scope(s.DB).
		Order("created_at DESC, id DESC").
		Limit(pageLimit).
		Offset(offset).
		Find(&rows).Error; err != nil {
		return nil, 0, err
	}

	items, err := s.buildChatReportViews(rows)
	if err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// buildChatReportViews 把举报模型补齐成后台视图（消息片段 + 作者 + 举报人）。
func (s *Service) buildChatReportViews(rows []model.ChatReport) ([]*ChatReportView, error) {
	if len(rows) == 0 {
		return []*ChatReportView{}, nil
	}

	messageIDs := make([]string, 0, len(rows))
	seenMessage := make(map[string]bool, len(rows))
	for i := range rows {
		id := strings.TrimSpace(rows[i].MessageID)
		if id == "" || seenMessage[id] {
			continue
		}
		seenMessage[id] = true
		messageIDs = append(messageIDs, id)
	}
	messages := make(map[string]*model.ChatMessage, len(messageIDs))
	if len(messageIDs) > 0 {
		var msgs []model.ChatMessage
		if err := s.DB.Preload("User").Where("id::text IN ?", messageIDs).Find(&msgs).Error; err != nil {
			return nil, err
		}
		for i := range msgs {
			messages[msgs[i].ID] = &msgs[i]
		}
	}

	// 举报人：本页里出现过的 reporter_id 一次查完，避免每行一次 SELECT。
	reporterIDs := make([]string, 0, len(rows))
	seenReporter := make(map[string]bool, len(rows))
	for i := range rows {
		id := strings.TrimSpace(rows[i].ReporterID)
		if id == "" || seenReporter[id] {
			continue
		}
		seenReporter[id] = true
		reporterIDs = append(reporterIDs, id)
	}
	reporters := make(map[string]string, len(reporterIDs))
	if len(reporterIDs) > 0 {
		var users []model.User
		if err := s.DB.Select("id", "username").Where("id::text IN ?", reporterIDs).Find(&users).Error; err != nil {
			return nil, err
		}
		for i := range users {
			reporters[users[i].ID] = users[i].Username
		}
	}

	items := make([]*ChatReportView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		view := &ChatReportView{
			ID:           row.ID,
			MessageID:    row.MessageID,
			ReporterID:   row.ReporterID,
			ReporterName: reporters[row.ReporterID],
			Reason:       row.Reason,
			ReasonLabel:  reportReasonLabel(row.Reason),
			Note:         row.Note,
			Status:       row.Status,
			HandledBy:    row.HandledBy,
			HandledAt:    row.HandledAt,
			CreatedAt:    row.CreatedAt,
		}
		if msg := messages[row.MessageID]; msg != nil {
			view.RoomType = msg.RoomType
			view.RoomID = msg.RoomID
			view.MessageSnippet = clipRunes(msg.Body, chatReportSnippetMax)
			view.MessageDeleted = msg.DeletedAt != nil
			view.MessageAuthorID = msg.UserID
			view.MessageAuthorName = chatUsername(msg.User)
		}
		items = append(items, view)
	}
	return items, nil
}

// AdminResolveChatReport 处理一条举报。
//
// 顺序是「先做重活、再落状态」：删消息 / 禁言都可能因为参数或业务规则失败，
// 一旦先写了 resolved 再失败，举报就被永久标成已处理、再也点不动。
// 反过来重活成功、状态没落上也只留下 open（下次还能点），比数据说谎轻得多。
func (s *Service) AdminResolveChatReport(actor *model.User, id, action string, minutes int) (*ChatReportView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	plan, err := resolvePlan(action)
	if err != nil {
		return nil, err
	}
	reportID := strings.TrimSpace(id)
	if reportID == "" {
		return nil, NotFound("举报不存在")
	}

	var report model.ChatReport
	err = s.DB.Where("id::text = ?", reportID).Take(&report).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("举报不存在")
	}
	if err != nil {
		return nil, err
	}
	if report.Status != model.ReportOpen {
		return nil, Conflict("该举报已处理，无需重复操作")
	}

	// 被举报消息可能已经被作者或别的管理员删掉了：删除动作幂等即可，
	// 但禁言需要作者，消息不在就只能回 404 —— 不能凭空猜一个用户禁言。
	var msg model.ChatMessage
	msgErr := s.DB.Where("id = ?", report.MessageID).Take(&msg).Error
	if msgErr != nil && !errors.Is(msgErr, gorm.ErrRecordNotFound) {
		return nil, msgErr
	}
	messageExists := msgErr == nil

	switch {
	case plan.Delete:
		if messageExists {
			if err := s.deleteChatMessage(actor, msg.ID, true); err != nil {
				return nil, err
			}
		}
	case plan.Mute:
		if !messageExists {
			return nil, NotFound("举报对应的消息已不存在，无法禁言作者")
		}
		// 禁言原因带上举报理由：后台禁言名单里能直接看出「为什么被禁」，
		// 不必再回举报表反查。
		muteReason := "举报处理：" + reportReasonLabel(report.Reason)
		if _, err := s.AdminMuteUser(actor, msg.UserID, planMuteMinutes(minutes), muteReason); err != nil {
			return nil, err
		}
	}

	now := time.Now().UTC()
	res := s.DB.Model(&model.ChatReport{}).
		Where("id = ? AND status = ?", report.ID, model.ReportOpen).
		Updates(map[string]any{
			"status":     plan.Status,
			"handled_by": actor.ID,
			"handled_at": now,
		})
	if res.Error != nil {
		return nil, ErrFromDB(res.Error, "更新举报状态失败")
	}
	// 两个管理员同时处理同一条举报：后到的那个已经不满足 status=open，
	// 回 409 让他刷新，而不是覆盖前一个人的结论。
	if res.RowsAffected == 0 {
		return nil, Conflict("该举报已被其他管理员处理")
	}

	report.Status = plan.Status
	report.HandledBy = actor.ID
	report.HandledAt = &now
	views, err := s.buildChatReportViews([]model.ChatReport{report})
	if err != nil {
		return nil, err
	}
	if len(views) == 0 {
		return nil, NotFound("举报不存在")
	}
	return views[0], nil
}

// chatUsername 取用户名，nil 时给空串：被举报消息的作者可能已被删除账号。
func chatUsername(user *model.User) string {
	if user == nil {
		return ""
	}
	return strings.TrimSpace(user.Username)
}

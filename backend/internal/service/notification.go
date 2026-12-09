package service

import (
	"fmt"
	"log"
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

// 通知类型：前端按 type 选图标/配色，取值一旦上线就不要再改。
const (
	NotifyRegistration        = "registration"          // 报名成功（正选）
	NotifyWaitlist            = "registration_waitlist" // 报名进入候补
	NotifyPromoted            = "registration_promoted" // 候补转正
	NotifyCheckinDisqualified = "checkin_disqualified"  // 未签到判负
	NotifyMatchSettled        = "match_settled"         // 单局结算
)

const (
	notificationDefaultLimit = 20
	notificationMaxLimit     = 100
	auditDefaultLimit        = 50
	auditMaxLimit            = 200

	notificationTitleMax = 120
	notificationBodyMax  = 280
	notificationLinkMax  = 256
	notificationTypeMax  = 32
	auditActionMax       = 64
	auditTargetTypeMax   = 32
	auditTargetIDMax     = 64
	auditDetailMax       = 500
	auditActorNameMax    = 64
)

// NotificationList 是通知列表响应：items 为当前页，unread 为全部未读数（不是本页未读）。
type NotificationList struct {
	Items  []model.Notification `json:"items"`
	Unread int64                `json:"unread"`
}

// Notify 给指定用户写一条站内通知。超长字段按字符数截断，避免入库报错。
func (s *Service) Notify(userID, notifType, title, body, link string) error {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil
	}
	entry := &model.Notification{
		ID:     uuid.NewString(),
		UserID: userID,
		Type:   clipRunes(strings.TrimSpace(notifType), notificationTypeMax),
		Title:  clipRunes(strings.TrimSpace(title), notificationTitleMax),
		Body:   clipRunes(strings.TrimSpace(body), notificationBodyMax),
		Link:   clipRunes(strings.TrimSpace(link), notificationLinkMax),
	}
	return s.DB.Create(entry).Error
}

// notify 是 Notify 的静默版本：通知失败只记日志，绝不影响报名/判负/结算等主流程。
func (s *Service) notify(userID, notifType, title, body, link string) {
	if err := s.Notify(userID, notifType, title, body, link); err != nil {
		log.Printf("notify: user=%s type=%s: %v", userID, notifType, err)
	}
}

// Notifications 返回用户最近的 limit 条通知与全部未读数。
func (s *Service) Notifications(userID string, limit int) (*NotificationList, error) {
	if limit <= 0 {
		limit = notificationDefaultLimit
	}
	if limit > notificationMaxLimit {
		limit = notificationMaxLimit
	}
	items := make([]model.Notification, 0, limit)
	out := &NotificationList{Items: items}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return out, nil
	}
	if err := s.DB.Where("user_id = ?", userID).
		Order("created_at DESC").Limit(limit).Find(&items).Error; err != nil {
		return nil, err
	}
	var unread int64
	if err := s.DB.Model(&model.Notification{}).
		Where("user_id = ? AND is_read = ?", userID, false).Count(&unread).Error; err != nil {
		return nil, err
	}
	out.Items = items
	out.Unread = unread
	return out, nil
}

// MarkNotificationRead 把一条通知标记为已读；通知必须属于该用户。
func (s *Service) MarkNotificationRead(userID, notificationID string) error {
	notificationID = strings.TrimSpace(notificationID)
	if userID == "" || notificationID == "" {
		return NotFound("通知不存在")
	}
	res := s.DB.Model(&model.Notification{}).
		Where("id = ? AND user_id = ?", notificationID, userID).
		Update("is_read", true)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return NotFound("通知不存在")
	}
	return nil
}

// MarkAllNotificationsRead 把该用户的未读通知一次性清空。
func (s *Service) MarkAllNotificationsRead(userID string) error {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return Unauthorized("请先登录")
	}
	return s.DB.Model(&model.Notification{}).
		Where("user_id = ? AND is_read = ?", userID, false).
		Update("is_read", true).Error
}

// RecordAudit 写一条管理操作审计。
// 审计是旁路能力：写失败只记日志，绝不影响主流程的返回结果。
func (s *Service) RecordAudit(actor *model.User, action, targetType, targetID, detail string) {
	entry := &model.AuditLog{
		ID:         uuid.NewString(),
		Action:     clipRunes(strings.TrimSpace(action), auditActionMax),
		TargetType: clipRunes(strings.TrimSpace(targetType), auditTargetTypeMax),
		TargetID:   clipRunes(strings.TrimSpace(targetID), auditTargetIDMax),
		Detail:     clipRunes(strings.TrimSpace(detail), auditDetailMax),
	}
	if actor != nil {
		entry.ActorID = actor.ID
		entry.ActorName = clipRunes(strings.TrimSpace(actor.Username), auditActorNameMax)
	}
	if err := s.DB.Create(entry).Error; err != nil {
		log.Printf("audit: %s %s/%s by %s: %v", entry.Action, entry.TargetType, entry.TargetID, entry.ActorName, err)
	}
}

// AuditLogs 按时间倒序返回最近的管理操作审计。
func (s *Service) AuditLogs(limit int) ([]model.AuditLog, error) {
	if limit <= 0 {
		limit = auditDefaultLimit
	}
	if limit > auditMaxLimit {
		limit = auditMaxLimit
	}
	items := make([]model.AuditLog, 0, limit)
	if err := s.DB.Order("created_at DESC").Limit(limit).Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// teamCaptainID 查战队队长；战队不存在或已解散时返回空串。
func (s *Service) teamCaptainID(teamID string) string {
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		return ""
	}
	var team model.Team
	if err := s.DB.Select("id, captain_id").First(&team, "id = ?", teamID).Error; err != nil {
		return ""
	}
	return team.CaptainID
}

// teamCaptainIDs 批量查队长，避免逐队查询。
func (s *Service) teamCaptainIDs(teamIDs []string) map[string]string {
	out := map[string]string{}
	unique := make([]string, 0, len(teamIDs))
	seen := map[string]bool{}
	for _, id := range teamIDs {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return out
	}
	var teams []model.Team
	if err := s.DB.Select("id, captain_id").Where("id IN ?", unique).Find(&teams).Error; err != nil {
		log.Printf("notify: load captains: %v", err)
		return out
	}
	for i := range teams {
		out[teams[i].ID] = teams[i].CaptainID
	}
	return out
}

// notifyMatchSettled 给已确认队伍的队长发「第 N 局已结算」。
func (s *Service) notifyMatchSettled(t *model.Tournament, matchNumber int) {
	if t == nil {
		return
	}
	var teamIDs []string
	if err := s.DB.Model(&model.Registration{}).
		Where("tournament_id = ? AND status = ?", t.ID, model.RegConfirmed).
		Pluck("team_id", &teamIDs).Error; err != nil {
		log.Printf("notify: load confirmed teams %s: %v", t.ID, err)
		return
	}
	captains := s.teamCaptainIDs(teamIDs)
	title := fmt.Sprintf("第 %d 局已结算", matchNumber)
	body := fmt.Sprintf("「%s」第 %d 局成绩已录入，积分榜已同步更新。", t.Title, matchNumber)
	link := "/tournaments/" + t.ID
	for _, teamID := range teamIDs {
		s.notify(captains[teamID], NotifyMatchSettled, title, body, link)
	}
}

// clipRunes 按字符（而不是字节）截断，中文不会被截出半个字。
func clipRunes(raw string, max int) string {
	if max <= 0 {
		return ""
	}
	runes := []rune(raw)
	if len(runes) <= max {
		return raw
	}
	return string(runes[:max])
}

package service

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 公开信息只包含荣誉和当前免审状态，不返回审核员或调整说明。
type MetalMedalAward struct {
	Status    string    `json:"status"`
	AwardedAt time.Time `json:"awardedAt"`
}

type MetalMedalPlayer struct {
	ID        string     `json:"id"`
	Username  string     `json:"username"`
	EAID      string     `json:"eaId"`
	AvatarURL string     `json:"avatarUrl"`
	Nickname  string     `json:"nickname"`
	Status    string     `json:"status"`
	AwardedAt *time.Time `json:"awardedAt"`
}

type MetalMedalList struct {
	Items   []MetalMedalPlayer `json:"items"`
	Total   int64              `json:"total"`
	Awarded int64              `json:"awarded"`
}

type MetalMedalAdjustment struct {
	Action string `json:"action"`
	Note   string `json:"note"`
}

const metalMedalStatusSQL = "CASE WHEN m.user_id IS NULL THEN 'none' ELSE 'exempt' END"

func (s *Service) PlayerMetalMedal(userID string) (*MetalMedalAward, error) {
	id, err := uuid.Parse(userID)
	if err != nil {
		return nil, BadRequest("选手编号无效")
	}
	var award MetalMedalAward
	result := s.DB.Table("metal_medals m").Joins("JOIN users u ON u.id = m.user_id").
		Select(metalMedalStatusSQL+" AS status, m.awarded_at").
		Where("m.user_id = ? AND m.exempt", id).Scan(&award)
	if result.Error != nil {
		return nil, ErrFromDB(result.Error, "读取金属杯勋章失败")
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	return &award, nil
}

func (s *Service) AdminMetalMedals(actor *model.User, q, status string, limit, offset int) (*MetalMedalList, error) {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return nil, err
	}
	base := s.DB.Table("users u").Joins("LEFT JOIN metal_medals m ON m.user_id = u.id AND m.exempt")
	switch status {
	case "", "all":
	case "none", "exempt":
		base = base.Where(metalMedalStatusSQL+" = ?", status)
	default:
		return nil, BadRequest("未知的勋章状态")
	}
	if term := strings.TrimSpace(q); term != "" {
		pattern := "%" + term + "%"
		base = base.Where("u.username ILIKE ? OR u.ea_id ILIKE ? OR u.nickname ILIKE ?", pattern, pattern, pattern)
	}
	// 持章即免审，awarded 为全站持章人数，total 只统计当前筛选结果。
	out := &MetalMedalList{Items: []MetalMedalPlayer{}}
	if err := s.DB.Table("metal_medals m").Joins("JOIN users u ON u.id = m.user_id").
		Where("m.exempt").Count(&out.Awarded).Error; err != nil {
		return nil, ErrFromDB(err, "统计金属杯勋章失败")
	}
	if err := base.Session(&gorm.Session{}).Count(&out.Total).Error; err != nil {
		return nil, ErrFromDB(err, "统计选手人数失败")
	}
	if limit <= 0 {
		limit = 25
	}
	err := base.Select("u.id, u.username, u.ea_id, u.avatar_url, u.nickname, m.awarded_at, " + metalMedalStatusSQL + " AS status").
		Order("m.awarded_at DESC NULLS LAST, u.username ASC, u.id ASC").
		Limit(normalizeAdminLimit(limit)).Offset(max(offset, 0)).Scan(&out.Items).Error
	if err != nil {
		return nil, ErrFromDB(err, "读取金属杯勋章列表失败")
	}
	return out, nil
}

func (in MetalMedalAdjustment) validate() error {
	switch in.Action {
	case "grant", "revoke":
	default:
		return BadRequest("未知的金属杯勋章操作")
	}
	if utf8.RuneCountInString(in.Note) > 120 {
		return BadRequest("调整说明最多 120 个字符")
	}
	return nil
}

func (s *Service) AdjustMetalMedal(actor *model.User, userID string, in MetalMedalAdjustment) error {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return err
	}
	id, err := uuid.Parse(userID)
	if err != nil {
		return BadRequest("选手编号无效")
	}
	userID = id.String()
	in.Note = strings.TrimSpace(in.Note)
	if err := in.validate(); err != nil {
		return err
	}

	var changedEvents []string
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var player model.User
		user := tx.Clauses(clause.Locking{Strength: "KEY SHARE"}).Select("id", "username").Where("id = ?", userID).Limit(1).Find(&player)
		if user.Error != nil {
			return user.Error
		}
		if user.RowsAffected == 0 {
			return NotFound("选手不存在")
		}

		action := "颁发金属杯勋章并开启免审"
		if in.Action == "grant" {
			// 仅允许重新颁发已撤销的勋章，避免并发发章改写有效授予日期。
			medal := model.MetalMedal{UserID: userID, Exempt: true, AwardedAt: time.Now().UTC(), ReviewerID: actor.ID}
			result := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "user_id"}},
				DoUpdates: clause.AssignmentColumns([]string{"exempt", "awarded_at", "reviewer_id", "updated_at"}),
				Where:     clause.Where{Exprs: []clause.Expression{gorm.Expr("NOT metal_medals.exempt")}},
			}).Create(&medal)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("选手已持有金属杯勋章，请刷新后核对")
			}
		} else {
			result := tx.Model(&model.MetalMedal{}).Where("user_id = ? AND exempt", userID).
				Updates(map[string]any{"exempt": false, "reviewer_id": actor.ID})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("该选手未持有金属杯勋章，请刷新后核对")
			}
			action = "撤销金属杯勋章并取消免审"
			var err error
			changedEvents, err = onMetalExemptionRevoked(tx, userID)
			if err != nil {
				return err
			}
		}
		detail := action + " · " + player.Username
		if in.Note != "" {
			detail += " · " + in.Note
		}
		// 资格调整和审计同事务，任何一步失败都不留下部分变更。
		return tx.Create(&model.AuditLog{
			ID: uuid.NewString(), ActorID: actor.ID, ActorName: actor.Username,
			Action: "metal_medal." + in.Action, TargetType: "user", TargetID: userID, Detail: detail,
		}).Error
	})
	if err != nil {
		return ErrFromDB(err, "更新金属杯勋章失败")
	}
	// 提交成功后仅通知页面重新读取报名，不广播选手身份或后台备注。
	for _, id := range changedEvents {
		s.InvalidateTournaments(id)
		s.publish(id, "registration", nil)
	}
	return nil
}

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

const greenMedal = "green"
const mvpMedal = "mvp"

type CommunityAward struct {
	Kind      string    `json:"kind"`
	AwardedAt time.Time `json:"awardedAt"`
}

// 公开查询只返回有效荣誉，不泄露违规、撤销或审核人员信息。
func (s *Service) PlayerCommunityMedals(userID string) ([]CommunityAward, error) {
	id, err := uuid.Parse(userID)
	if err != nil {
		return nil, BadRequest("选手编号无效")
	}
	items := []CommunityAward{}
	err = s.DB.Table("community_medals m").Joins("JOIN users u ON u.id=m.user_id").
		Select("m.kind, m.awarded_at").Where("m.user_id=? AND m.active", id).Order("m.kind").Scan(&items).Error
	return items, err
}

func checkCommunityKind(kind string) error {
	if kind != greenMedal && kind != mvpMedal {
		return BadRequest("未知勋章")
	}
	return nil
}

const communityStatusSQL = "CASE WHEN m.user_id IS NULL THEN 'none' WHEN m.active THEN 'active' ELSE 'revoked' END"

func (s *Service) AdminCommunityMedals(actor *model.User, kind, q, status string, limit, offset int) (*MetalMedalList, error) {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return nil, err
	}
	if err := checkCommunityKind(kind); err != nil {
		return nil, err
	}
	base := s.DB.Table("users u").Joins("LEFT JOIN community_medals m ON m.user_id=u.id AND m.kind=?", kind)
	switch status {
	case "", "all":
	case "active", "revoked", "none":
		base = base.Where(communityStatusSQL+" = ?", status)
	default:
		return nil, BadRequest("未知勋章状态")
	}
	if q = strings.TrimSpace(q); q != "" {
		term := "%" + q + "%"
		base = base.Where("(u.username ILIKE ? OR u.nickname ILIKE ? OR u.ea_id ILIKE ?)", term, term, term)
	}
	list := &MetalMedalList{Items: []MetalMedalPlayer{}}
	if err := s.DB.Table("community_medals m").Joins("JOIN users u ON u.id=m.user_id").Where("m.kind=? AND m.active", kind).Count(&list.Awarded).Error; err != nil {
		return nil, err
	}
	if err := base.Session(&gorm.Session{}).Count(&list.Total).Error; err != nil {
		return nil, err
	}
	err := base.Select("u.id, u.username, u.nickname, u.avatar_url, u.ea_id, m.awarded_at, " + communityStatusSQL + " AS status").
		Order("m.active DESC NULLS LAST, m.updated_at DESC NULLS LAST, u.username, u.id").
		Limit(normalizeAdminLimit(limit)).Offset(max(0, offset)).Scan(&list.Items).Error
	return list, err
}

func medalAudit(tx *gorm.DB, actor *model.User, action, target, id, detail string) error {
	return tx.Create(&model.AuditLog{ID: uuid.NewString(), ActorID: actor.ID, ActorName: actor.Username,
		Action: action, TargetType: target, TargetID: id, Detail: detail}).Error
}

func (s *Service) AdjustCommunityMedal(actor *model.User, kind, userID string, in MetalMedalAdjustment) error {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return err
	}
	if err := checkCommunityKind(kind); err != nil {
		return err
	}
	id, err := uuid.Parse(userID)
	if err != nil {
		return BadRequest("选手编号无效")
	}
	userID = id.String()
	in.Note = strings.TrimSpace(in.Note)
	if (in.Action != "grant" && in.Action != "revoke") || utf8.RuneCountInString(in.Note) > 120 {
		return BadRequest("请选择授予或撤销，说明不超过 120 字")
	}
	var events []string
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var player model.User
		if err := tx.Clauses(clause.Locking{Strength: "KEY SHARE"}).Select("id", "username").First(&player, "id=?", userID).Error; err != nil {
			return err
		}
		active := in.Action == "grant"
		now := time.Now().UTC()
		var result *gorm.DB
		detail := "撤销"
		if active && kind == mvpMedal {
			detail = "颁发"
			result = tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "user_id"}, {Name: "kind"}},
				DoUpdates: clause.AssignmentColumns([]string{"active", "awarded_at", "reviewer_id", "updated_at"}),
				Where:     clause.Where{Exprs: []clause.Expression{gorm.Expr("NOT community_medals.active")}},
			}).Create(&model.CommunityMedal{UserID: userID, Kind: kind, Active: true, AwardedAt: now, ReviewerID: actor.ID})
		} else {
			// 绿玩的初次授予只能来自确认结算。恢复时沿用最初的获得日期。
			if active {
				detail = "恢复"
			}
			result = tx.Model(&model.CommunityMedal{}).Where("user_id=? AND kind=? AND active=?", userID, kind, !active).
				Updates(map[string]any{"active": active, "reviewer_id": actor.ID})
		}
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			if kind == greenMedal && active {
				return Conflict("只可恢复已撤销的绿玩资格，首次授予须经赛后结算")
			}
			return Conflict("勋章状态不允许该操作，请刷新后核对")
		}
		if kind == greenMedal && !active {
			var err error
			events, err = onGreenExemptionRevoked(tx, userID)
			if err != nil {
				return err
			}
		}
		if kind == greenMedal {
			detail += "绿玩"
		} else {
			detail += "EVO 系列赛 MVP"
		}
		detail += " · " + player.Username
		if in.Note != "" {
			detail += " · " + in.Note
		}
		return medalAudit(tx, actor, "community_medal."+kind+"."+in.Action, "user", userID, detail)
	})
	if err == nil {
		for _, id := range events {
			s.InvalidateTournaments(id)
			s.publish(id, "registration", nil)
		}
	}
	return err
}

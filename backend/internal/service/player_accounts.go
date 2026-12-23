package service

import (
	"fmt"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

type PlayerOverstatAccount struct {
	OverstatID string `json:"overstatId"`
	Name       string `json:"name"`
	Source     string `json:"source"`
}

func lockOverstatBindings(tx *gorm.DB) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error
}

func (s *Service) accountEditor(actor *model.User, id string) (*model.User, error) {
	for _, perm := range []string{PermUsersManage, PermEloManage} {
		if err := s.RequirePermissionForUser(actor, perm); err != nil {
			return nil, err
		}
	}
	return s.eloAccount(id)
}

func (s *Service) AdminOverstatAccounts(actor *model.User, id string) ([]PlayerOverstatAccount, error) {
	user, err := s.accountEditor(actor, id)
	if err != nil {
		return nil, err
	}
	var players []model.OverstatPlayer
	if err := s.DB.Where("user_id = ?", user.ID).Order("overstat_id").Find(&players).Error; err != nil {
		return nil, err
	}
	items := make([]PlayerOverstatAccount, 0, len(players))
	for _, player := range players {
		source := player.BindingSource
		if source != "manual" && source != "auto" {
			source = "unknown"
		}
		items = append(items, PlayerOverstatAccount{player.OverstatID, player.Name, source})
	}
	return items, nil
}

// 在一个事务里替换指定编号，重算失败或新编号冲突时，原有绑定保持不变。
func (s *Service) ReplaceOverstatAccount(actor *model.User, userID, oldID, raw string) error {
	user, err := s.accountEditor(actor, userID)
	if err != nil {
		return err
	}
	id, name, err := parseOverstatRef(raw)
	if err != nil {
		return err
	}
	if oldID == "" || id == oldID {
		return BadRequest("请选择原账号并填写不同的 Overstat 编号")
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := lockOverstatBindings(tx); err != nil {
			return err
		}
		var target model.OverstatPlayer
		if err := tx.Where("overstat_id = ?", id).Limit(1).Find(&target).Error; err != nil {
			return err
		}
		if target.UserID == user.ID {
			return Conflict("该选手已绑定这个 Overstat 编号")
		}
		if target.UserID != "" {
			return Conflict("新编号已绑定其他选手，请先核实归属")
		}
		unlink := tx.Model(&model.OverstatPlayer{}).Where("overstat_id = ? AND user_id = ?", oldID, user.ID).
			Updates(map[string]any{"user_id": nil, "bound_by": actor.ID, "binding_source": "unbound"})
		if unlink.Error != nil {
			return unlink.Error
		}
		if unlink.RowsAffected != 1 {
			return Conflict("原绑定已经变化，请刷新后重试")
		}
		return bindOverstatAccount(tx, id, name, user.ID, actor.ID)
	})
	if err != nil {
		return ErrFromDB(err, "更换失败")
	}
	s.InvalidatePoints()
	s.RecordAudit(actor, "elo.bind", "overstat_player", id, fmt.Sprintf("%s 更换 Overstat 编号 %s → %s", user.Username, oldID, id))
	s.notify(user.ID, NotifyOverstatBound, "Overstat 账号已更换", fmt.Sprintf("编号 %s 已更换为 %s，ELO 已重新计算。", oldID, id), "/profile#overstat")
	return nil
}

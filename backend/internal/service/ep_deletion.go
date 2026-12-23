package service

import (
	"errors"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 删除可能同时清掉参赛队、报名、单局成绩和选手绑定。必须先和 EP 确认、
// Overstat 导入及绑定串行，再锁战队或账号，不能拿着账号锁等另一笔结算。
func lockEPDeletion(tx *gorm.DB) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error
}

func lockTeamForDeletion(tx *gorm.DB, teamID string) (*model.Team, error) {
	if err := lockEPDeletion(tx); err != nil {
		return nil, err
	}
	var team model.Team
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&team, "id=?", teamID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("战队不存在")
	}
	return &team, err
}

// 删号时只有用户独自带队才会连队删除。查询和清理共用事务，避免按过期的队长身份删掉已转让的战队。
func lockUserDeletionTeams(tx *gorm.DB, userID string) ([]string, error) {
	if err := lockEPDeletion(tx); err != nil {
		return nil, err
	}
	var teams []model.Team
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Preload("Members").
		Where("captain_id=?", userID).Order("id").Find(&teams).Error; err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(teams))
	for _, team := range teams {
		if err := guardEPTeamDeletion(tx, team.ID); err != nil {
			return nil, err
		}
		for _, member := range team.Members {
			if member.UserID != userID {
				return nil, userDeleteBlocked("该用户是战队「%s」的队长，请先转让队长或解散战队", team.Name)
			}
		}
		ids = append(ids, team.ID)
	}
	return ids, nil
}

// 已开赛或完赛的 EP 比赛可能尚未导入成绩，也可能已发放后需要更正。
// 只看确认报名、实际成绩、导入关联或结算记录，取消的比赛和单纯的候补、退赛记录不挡删除。
func guardEPTeamDeletion(tx *gorm.DB, teamID string) error {
	var needed bool
	if err := tx.Raw(`SELECT EXISTS (
		SELECT 1 FROM tournaments t WHERE t.reward_type=? AND t.status IN ? AND (
			EXISTS (SELECT 1 FROM registrations r WHERE r.tournament_id=t.id AND r.team_id=? AND r.status=?)
			OR EXISTS (SELECT 1 FROM match_results m WHERE m.tournament_id=t.id AND m.team_id=?)
			OR EXISTS (SELECT 1 FROM overstat_imports i, jsonb_each_text(NULLIF(i.teams,'null'::jsonb)) tm
				WHERE i.tournament_id=t.id AND tm.value=?)
			OR EXISTS (SELECT 1 FROM ep_settlements s WHERE s.tournament_id=t.id AND
				s.rows @> jsonb_build_array(jsonb_build_object('teamId',?::text)))
		))`, model.RewardTypeEvoPoints, []model.TournamentStatus{model.TStatusOngoing, model.TStatusFinished},
		teamID, model.RegConfirmed, teamID, teamID, teamID).Scan(&needed).Error; err != nil {
		return err
	}
	if needed {
		return Conflict("EP 赛事发放或更正仍需保留该战队的报名和成绩，不能删除战队。请转让队长或联系管理员停用战队")
	}
	return nil
}

// 不能按现有队员名单推断历史参赛者。选手可能已离队或作为雇佣兵出场，
// 删除账号会清除 Overstat 绑定，首次发放前也要保留可核验的原始账号。
func guardEPUserDeletion(tx *gorm.DB, userID string) error {
	var needed bool
	if err := tx.Raw(`SELECT EXISTS (
		SELECT 1 FROM tournaments t WHERE t.reward_type=? AND t.status IN ? AND (
			EXISTS (SELECT 1 FROM registrations r WHERE r.tournament_id=t.id AND r.status=? AND
				r.roster @> jsonb_build_array(jsonb_build_object('userId',?::text)))
			OR EXISTS (SELECT 1 FROM overstat_imports i JOIN overstat_players p ON p.user_id=?
				WHERE i.tournament_id=t.id AND (i.data->'players') @> jsonb_build_array(jsonb_build_object('id',p.overstat_id))
				AND NOT (i.data->'players') @> jsonb_build_array(jsonb_build_object('id',p.overstat_id,'games',0)))
			OR EXISTS (SELECT 1 FROM ep_settlements s WHERE s.tournament_id=t.id AND
				s.rows @> jsonb_build_array(jsonb_build_object('userId',?::text)))
		))`, model.RewardTypeEvoPoints, []model.TournamentStatus{model.TStatusOngoing, model.TStatusFinished},
		model.RegConfirmed, userID, userID, userID).Scan(&needed).Error; err != nil {
		return err
	}
	if needed {
		return userDeleteBlocked("该账号有关联的 EP 赛事，发放和更正仍需原参赛账号及绑定。请改为停用账号")
	}
	return nil
}

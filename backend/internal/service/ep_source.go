package service

import (
	"errors"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	epSourceUsed       = "这份赛果已经在另一场赛事发放过 EP，请回到原赛事重导并按差额更正"
	epSourceLocked     = "本场已发放 EP，不能撤销、回退或删除，请在原赛事重导最终赛果并按差额更正"
	epSourceIncomplete = "本场已发放 EP，请重导带逐局 CSV 的最终赛果，保留完整结算依据"
)

func hasEPSettlement(tx *gorm.DB, tournamentID string) (bool, error) {
	var settled bool
	err := tx.Raw("SELECT EXISTS (SELECT 1 FROM ep_settlements WHERE tournament_id = ?)", tournamentID).Scan(&settled).Error
	return settled, err
}

// 与确认 EP 的顺序一致。涉及导入、撤销时先拿 eloRebuildLock，再锁赛事。
// 查结算记录必须单独执行，才能看到等待行锁期间其他事务刚提交的首笔结算。
func lockEPEvent(tx *gorm.DB, id string) (*model.Tournament, bool, error) {
	var t model.Tournament
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&t, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, NotFound("赛事不存在")
	}
	if err != nil {
		return nil, false, err
	}
	settled, err := hasEPSettlement(tx, id)
	return &t, settled, err
}

// guardEPEventUpdate 要核对的字段。改到任何一个都必须走事务，不能直接写库。
func touchesEPGuard(updates map[string]any) bool {
	for _, column := range []string{"status", "mode", "reward_type", "format", "total_matches"} {
		if _, ok := updates[column]; ok {
			return true
		}
	}
	return false
}

func guardEPEventUpdate(tx *gorm.DB, id string, updates map[string]any) error {
	status, changeStatus := updates["status"].(model.TournamentStatus)
	mode, changeMode := updates["mode"].(model.TournamentMode)
	reward, changeReward := updates["reward_type"].(model.RewardType)
	format, changeFormat := updates["format"].(model.Format)
	total, changeTotal := updates["total_matches"].(int)
	loss := changeStatus && status != model.TStatusFinished ||
		changeMode && mode != model.ModeBattleRoyale || changeReward && reward != model.RewardTypeEvoPoints
	if !loss && !changeTotal && !changeFormat {
		return nil
	}
	event, settled, err := lockEPEvent(tx, id)
	if err != nil || !settled {
		return err
	}
	if loss {
		return Conflict(epSourceLocked)
	}
	// 积分制只计算设定的总局数。赛点制不限局数，但切回积分制时也要按实际终局核对。
	if !changeFormat {
		format = event.Format
	}
	if format == model.FormatPoints {
		if !changeTotal {
			total = event.TotalMatches
		}
		var played int
		if err := tx.Model(&model.Match{}).Select("COALESCE(MAX(match_number), 0)").
			Where("tournament_id = ? AND status = ?", id, model.MatchCompleted).Scan(&played).Error; err != nil {
			return err
		}
		if total < played {
			return Conflict("本场已发放 EP，实际已完成 %d 局，积分制总局数不能低于已完成局数", played)
		}
	}
	return nil
}

func epSourceTaken(tx *gorm.DB, fingerprint, tournamentID string) (bool, error) {
	var source model.EPSource
	q := tx.Where("fingerprint = ?", fingerprint).Limit(1).Find(&source)
	return q.RowsAffected != 0 && source.TournamentID != tournamentID, q.Error
}

// 不同赛事可并发确认。由指纹主键裁决归属，原场再次更正仍可使用同一份数据。
func claimEPSource(tx *gorm.DB, fingerprint, tournamentID string) error {
	q := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&model.EPSource{
		Fingerprint: fingerprint, TournamentID: tournamentID,
	})
	if q.Error != nil || q.RowsAffected == 1 {
		return q.Error
	}
	if used, err := epSourceTaken(tx, fingerprint, tournamentID); err != nil {
		return err
	} else if used {
		return Conflict(epSourceUsed)
	}
	return nil
}

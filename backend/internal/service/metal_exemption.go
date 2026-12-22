package service

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const metalEventError = "金属杯免审仅适用于已开启报名审核的官方战队赛"

// 查询当前资格，为审核员标出本次阵容中仍需核对的人。筛选、统计和报名结果不读取前端状态。
func (s *Service) attachMetalExemptions(rows []*AdminRegistrationView) error {
	var ids []string
	for _, row := range rows {
		if !row.MetalExemptionEnabled {
			continue
		}
		for _, p := range row.RosterVerifications {
			if p.UserID != "" {
				ids = append(ids, p.UserID)
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var exempt []string
	if err := s.DB.Model(&model.MetalMedal{}).Where("user_id IN ? AND exempt", ids).Pluck("user_id", &exempt).Error; err != nil {
		return err
	}
	allowed := map[string]bool{}
	for _, id := range exempt {
		allowed[id] = true
	}
	for _, row := range rows {
		if row.MetalExemptionEnabled {
			for _, p := range row.RosterVerifications {
				p.MetalExempt = allowed[p.UserID]
			}
		}
	}
	return nil
}

func needsManualReview(reg *model.Registration) bool {
	return reg.ManualReviewRequired || reg.ReviewStatus == model.RegReviewRejected || reg.ReviewStatus == model.RegReviewInfoRequests
}

// 一律按服务器校验后的报名阵容计算，顺序、昵称和截图变化不算换人。
func metalRosterIDs(roster []model.RosterEntry) []string {
	if len(roster) < minMembersToRegister || len(roster) > maxRosterEntries {
		return nil
	}
	ids := make([]string, 0, len(roster))
	for _, p := range roster {
		if p.UserID == "" || slices.Contains(ids, p.UserID) {
			return nil
		}
		ids = append(ids, p.UserID)
	}
	slices.Sort(ids)
	return ids
}

// 锁定资格和赛事直至报名写入。资格与报名审核独立，不改变正选/候补席位。
func (s *Service) saveWithMetalReview(t *model.Tournament, reg *model.Registration, previous []model.RosterEntry, write func(*gorm.DB) error) error {
	if !t.MetalExemptionEnabled || !metalEventAllowed(t.Kind, entryModeOf(t), t.ReviewRequired) ||
		reg.ManualReviewRequired || reg.Solo || reg.Slot == model.RegSlotSubstitute {
		return write(s.DB)
	}
	ids := metalRosterIDs(reg.Roster)
	if len(ids) == 0 || slices.Equal(ids, metalRosterIDs(previous)) {
		return write(s.DB)
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var medals []model.MetalMedal
		if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Where("user_id IN ? AND exempt", ids).Order("user_id").Find(&medals).Error; err != nil {
			return err
		}
		if len(medals) == len(ids) {
			var current model.Tournament
			if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).First(&current, "id = ?", t.ID).Error; err != nil {
				return err
			}
			if !current.MetalExemptionEnabled || !metalEventAllowed(current.Kind, entryModeOf(&current), current.ReviewRequired) ||
				current.Status != model.TStatusRegistering || !time.Now().Before(effectiveRegistrationClose(&current)) {
				return Conflict("赛事报名条件已变化，请刷新后重试")
			}
			now := time.Now().UTC()
			reg.MetalAutoApproved = true
			reg.ReviewStatus = model.RegReviewApproved
			reg.ReviewedAt = &now
		}
		return write(tx)
	})
}

func metalEventAllowed(kind model.TournamentKind, mode string, review bool) bool {
	return kindOrDefault(kind) == model.KindOfficial && mode == EntryTeams && review
}

// 审核开关、赛事来源和报名形态可在同一个 PATCH 中调整，按修改后的组合判断。
func updateMetalEvent(t *model.Tournament, patch TournamentPatch, updates map[string]any) error {
	kind, mode, review := t.Kind, entryModeOf(t), t.ReviewRequired
	if k, ok := updates["kind"].(model.TournamentKind); ok {
		kind = k
	}
	if m, ok := updates["entry_mode"].(string); ok {
		mode = m
	}
	if flag, ok := updates["review_required"].(bool); ok {
		review = flag
	}
	allowed := metalEventAllowed(kind, mode, review)
	if patch.MetalExemptionEnabled != nil {
		if *patch.MetalExemptionEnabled && !allowed {
			return BadRequest(metalEventError)
		}
		updates["metal_exemption_enabled"] = *patch.MetalExemptionEnabled
	} else if !allowed && t.MetalExemptionEnabled {
		updates["metal_exemption_enabled"] = false
	}
	return nil
}

// 取消免审只影响尚未公布的自动审核结果。按固定顺序锁赛事，与公布事务互斥。
// 勋章写入方已锁定选手的勋章行，自动通过报名也需先取得相同的行锁。
func onMetalExemptionRevoked(tx *gorm.DB, userID string) ([]string, error) {
	match, err := json.Marshal([]map[string]string{{"userId": userID}})
	if err != nil {
		return nil, err
	}
	const affected = "metal_auto_approved AND review_status = ? AND roster @> ?::jsonb"
	var events []model.Tournament
	if err := tx.Model(&model.Tournament{}).Select("id").
		Where("roster_published_at IS NULL AND status IN ?", []model.TournamentStatus{model.TStatusRegistering, model.TStatusCheckin}).
		Where("id IN (SELECT tournament_id FROM registrations WHERE "+affected+")", model.RegReviewApproved, string(match)).
		Order("id").Clauses(clause.Locking{Strength: "UPDATE"}).Find(&events).Error; err != nil {
		return nil, err
	}
	var changed []string
	for _, event := range events {
		result := tx.Model(&model.Registration{}).Where("tournament_id = ?", event.ID).
			Where(affected, model.RegReviewApproved, string(match)).
			Updates(map[string]any{"review_status": model.RegReviewPending, "metal_auto_approved": false,
				"reviewed_at": nil, "reviewed_by": "", "updated_at": time.Now().UTC()})
		if result.Error != nil {
			return nil, result.Error
		}
		if result.RowsAffected > 0 {
			changed = append(changed, event.ID)
		}
	}
	return changed, nil
}

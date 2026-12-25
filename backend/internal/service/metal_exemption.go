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

const greenEventError = "绿玩免审仅适用于无门槛、开启报名审核的 EVO CUP 官方常规战队赛，不能与金属杯免审同时开启"

// 只有赛管在后台明确指定的常规系列赛才认绿玩。零 ELO 门槛本身不代表常规赛。
func greenEventAllowed(kind model.TournamentKind, mode string, review bool, brand string, minElo int, metal bool) bool {
	return metalEventAllowed(kind, mode, review) && brand == model.TBrandEvoCup && minElo == 0 && !metal
}

func greenReviewEnabled(t *model.Tournament) bool {
	return t.GreenExemptionEnabled && greenEventAllowed(t.Kind, entryModeOf(t), t.ReviewRequired, t.Brand, t.MinAverageElo, t.MetalExemptionEnabled)
}

// 一场赛事只认一种免审资格，不能用两种勋章拼出全员免审。
func exemptionQuery(db *gorm.DB, green bool) *gorm.DB {
	if green {
		return db.Model(&model.CommunityMedal{}).Where("kind = ? AND active", greenMedal)
	}
	return db.Model(&model.MetalMedal{}).Where("exempt")
}

// 按两种资格分别批量查询，名单只标出适用于该场的免审资格。
func (s *Service) attachMedalExemptions(rows []*AdminRegistrationView) error {
	for _, green := range []bool{false, true} {
		members := map[string][]*RosterVerifyBrief{}
		for _, row := range rows {
			if (green && !row.GreenExemptionEnabled) || (!green && !row.MetalExemptionEnabled) {
				continue
			}
			for _, p := range row.RosterVerifications {
				if p.UserID != "" {
					members[p.UserID] = append(members[p.UserID], p)
				}
			}
		}
		if len(members) == 0 {
			continue
		}
		ids := make([]string, 0, len(members))
		for id := range members {
			ids = append(ids, id)
		}
		var exempt []string
		if err := exemptionQuery(s.DB, green).Where("user_id IN ?", ids).Pluck("user_id", &exempt).Error; err != nil {
			return err
		}
		for _, id := range exempt {
			for _, p := range members[id] {
				if green {
					p.GreenExempt = true
				} else {
					p.MetalExempt = true
				}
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
func (s *Service) saveWithMedalReview(t *model.Tournament, reg *model.Registration, previous []model.RosterEntry, write func(*gorm.DB) error) error {
	green := greenReviewEnabled(t)
	if (!green && !t.MetalExemptionEnabled) || !metalEventAllowed(t.Kind, entryModeOf(t), t.ReviewRequired) ||
		reg.ManualReviewRequired || reg.Solo || reg.Slot == model.RegSlotSubstitute {
		return write(s.DB)
	}
	ids := metalRosterIDs(reg.Roster)
	if len(ids) == 0 || slices.Equal(ids, metalRosterIDs(previous)) {
		return write(s.DB)
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		var medals []string
		if err := exemptionQuery(tx, green).Clauses(clause.Locking{Strength: "SHARE"}).Where("user_id IN ?", ids).Order("user_id").Pluck("user_id", &medals).Error; err != nil {
			return err
		}
		if len(medals) == len(ids) {
			var current model.Tournament
			if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).First(&current, "id = ?", t.ID).Error; err != nil {
				return err
			}
			if (green && !greenReviewEnabled(&current)) || (!green && !current.MetalExemptionEnabled) ||
				!metalEventAllowed(current.Kind, entryModeOf(&current), current.ReviewRequired) ||
				current.Status != model.TStatusRegistering || !time.Now().Before(effectiveRegistrationClose(&current)) {
				return Conflict("赛事报名条件已变化，请刷新后重试")
			}
			now := time.Now().UTC()
			reg.MetalAutoApproved, reg.GreenAutoApproved = !green, green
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
func updateMedalEvent(t *model.Tournament, patch TournamentPatch, updates map[string]any) error {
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
	brand, minElo, metal := t.Brand, t.MinAverageElo, t.MetalExemptionEnabled
	if b, ok := updates["brand"].(string); ok {
		brand = b
	}
	if min, ok := updates["min_average_elo"].(int); ok {
		minElo = min
	}
	if m, ok := updates["metal_exemption_enabled"].(bool); ok {
		metal = m
	}
	greenAllowed := greenEventAllowed(kind, mode, review, brand, minElo, metal)
	if patch.GreenExemptionEnabled != nil {
		if *patch.GreenExemptionEnabled && !greenAllowed {
			return BadRequest(greenEventError)
		}
		updates["green_exemption_enabled"] = *patch.GreenExemptionEnabled
	} else if !greenAllowed && t.GreenExemptionEnabled {
		updates["green_exemption_enabled"] = false
	}
	return nil
}

// 报名、名单公布及赛事改门槛使用同一赛事锁。关掉绿玩资格时，未公布名单中
// 依赖绿玩自动过审的报名退回待审；人工结论、已公布名单和已开赛的结果保持原样。
func (s *Service) saveTournamentChanges(t *model.Tournament, patch TournamentPatch, updates map[string]any) error {
	// 状态 / 模式 / 奖励 / 赛制 / 总局数也要走事务（EP guard），不能落快路径。
	if patch.GreenExemptionEnabled == nil && patch.MetalExemptionEnabled == nil &&
		patch.Brand == nil && patch.MinAverageElo == nil && patch.ReviewRequired == nil &&
		patch.Kind == nil && patch.EntryMode == nil && patch.SoloEnabled == nil &&
		!touchesEPGuard(updates) {
		if len(updates) == 0 {
			return nil
		}
		return s.DB.Model(t).Updates(updates).Error
	}
	var current model.Tournament
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&current, "id = ?", t.ID).Error; err != nil {
			return err
		}
		if err := updateMedalEvent(&current, patch, updates); err != nil {
			return err
		}
		// EP 商城：改赛事配置先核对没有进行中的结算 / 发码 / 发货冲突。
		if err := guardEPEventUpdate(tx, t.ID, updates); err != nil {
			return err
		}
		wasGreen := current.GreenExemptionEnabled
		q := tx.Model(&current)
		modeRewardTouched := patch.Mode != nil || updates["reward_type"] != nil
		if modeRewardTouched {
			// 避免两名管理员分别改模式和奖励，两次单独校验都通过却写出无效组合。
			q = q.Where("mode = ? AND reward_type = ?", current.Mode, current.RewardType)
		}
		result := q.Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 && modeRewardTouched {
			return Conflict("赛事已变更，请刷新后重新核对模式和奖励")
		}
		if wasGreen && updates["green_exemption_enabled"] == false && current.RosterPublishedAt == nil &&
			(current.Status == model.TStatusRegistering || current.Status == model.TStatusCheckin) {
			return tx.Model(&model.Registration{}).Where("tournament_id = ? AND green_auto_approved AND review_status = ?", current.ID, model.RegReviewApproved).
				Updates(clearApproval("green_auto_approved")).Error
		}
		return nil
	})
	if err != nil {
		return err
	}
	// 与快路径一致，把保存后的值写回 t，后续的收藏通知要按新状态和新标题判断。
	*t = current
	return nil
}

func clearApproval(column string) map[string]any {
	return map[string]any{"review_status": model.RegReviewPending, column: false,
		"reviewed_at": nil, "reviewed_by": "", "updated_at": time.Now().UTC()}
}

// 取消免审只影响尚未公布的自动审核结果。按固定顺序锁赛事，与公布事务互斥。
// 勋章写入方已锁定选手的勋章行，自动通过报名也需先取得相同的行锁。
func onMetalExemptionRevoked(tx *gorm.DB, userID string) ([]string, error) {
	return onExemptionRevoked(tx, userID, "metal_auto_approved")
}

func onGreenExemptionRevoked(tx *gorm.DB, userID string) ([]string, error) {
	return onExemptionRevoked(tx, userID, "green_auto_approved")
}

func onExemptionRevoked(tx *gorm.DB, userID, column string) ([]string, error) {
	match, err := json.Marshal([]map[string]string{{"userId": userID}})
	if err != nil {
		return nil, err
	}
	affected := column + " AND review_status = ? AND roster @> ?::jsonb"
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
			Updates(clearApproval(column))
		if result.Error != nil {
			return nil, result.Error
		}
		if result.RowsAffected > 0 {
			changed = append(changed, event.ID)
		}
	}
	return changed, nil
}

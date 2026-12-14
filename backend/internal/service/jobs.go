package service

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// StartJobs 启动赛前自动化任务（签到开启、自动递补、开赛）。
//
// 采用固定间隔轮询而不是一次性定时器，保证服务重启后能自愈。
func (s *Service) StartJobs(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 30 * time.Second
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.Tick(ctx)
			}
		}
	}()
}

// Tick 扫一遍处于报名/签到阶段的赛事并推进状态机。
func (s *Service) Tick(ctx context.Context) {
	var tournaments []model.Tournament
	if err := s.DB.
		Where("status IN ?", []model.TournamentStatus{model.TStatusRegistering, model.TStatusCheckin}).
		Find(&tournaments).Error; err != nil {
		log.Printf("jobs: load tournaments: %v", err)
		return
	}
	now := time.Now().UTC()
	for i := range tournaments {
		s.advance(ctx, &tournaments[i], now)
	}
}

func (s *Service) advance(ctx context.Context, t *model.Tournament, now time.Time) {
	switch t.Status {
	case model.TStatusRegistering:
		if !now.Before(t.CheckinOpensAt) {
			if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
				Update("status", model.TStatusCheckin).Error; err != nil {
				log.Printf("jobs: open check-in %s: %v", t.ID, err)
				return
			}
			s.publishTournament(t.ID)
		}
	case model.TStatusCheckin:
		if !now.Before(t.StartsAt) {
			s.finalizeStart(ctx, t, now)
			return
		}
		if !now.Before(t.StartsAt.Add(-checkinCutoff)) {
			s.closeCheckIn(ctx, t, now)
		}
	}
}

// closeCheckIn 在开赛前 5 分钟清理未签到正选，并按候补顺序自动递补。
func (s *Service) closeCheckIn(ctx context.Context, t *model.Tournament, now time.Time) {
	var regs []model.Registration
	if err := s.DB.
		Where("tournament_id = ? AND status = ? AND is_checked_in = ? AND promoted_at IS NULL",
			t.ID, model.RegConfirmed, false).
		Order("created_at ASC").
		Find(&regs).Error; err != nil {
		log.Printf("jobs: load unchecked registrations %s: %v", t.ID, err)
		return
	}
	if len(regs) == 0 {
		return
	}
	changed := false
	for i := range regs {
		promoted, err := s.Alloc.Remove(ctx, t.ID, regs[i].TeamID)
		if err != nil {
			log.Printf("jobs: release slot %s/%s: %v", t.ID, regs[i].TeamID, err)
		}
		if err := s.DB.Model(&model.Registration{}).Where("id = ?", regs[i].ID).
			Updates(map[string]any{"status": model.RegDisqualified, "is_checked_in": false}).Error; err != nil {
			log.Printf("jobs: disqualify %s: %v", regs[i].ID, err)
			continue
		}
		changed = true
		// 未签到判负通知：只提示队长本人，避免全队刷屏。
		s.notify(s.teamCaptainID(regs[i].TeamID), NotifyCheckinDisqualified, "未签到判负",
			fmt.Sprintf("「%s」签到截止时未完成签到，本场判负并释放正选名额。", t.Title),
			"/tournaments/"+t.ID)
		s.publish(t.ID, "registration", map[string]any{
			"tournamentId": t.ID,
			"teamId":       regs[i].TeamID,
			"status":       string(model.RegDisqualified),
			"reason":       "checkin_timeout",
		})
		if promoted != "" {
			s.markPromoted(t.ID, promoted, now)
		}
	}
	if changed {
		s.syncWaitlistPositions(t.ID)
		s.publishTournament(t.ID)
	}
}

// finalizeStart 开赛：清理剩余未签到正选，锁定为进行中，并重建分配器状态。
func (s *Service) finalizeStart(ctx context.Context, t *model.Tournament, now time.Time) {
	var unchecked []model.Registration
	if err := s.DB.
		Where("tournament_id = ? AND status = ? AND is_checked_in = ?", t.ID, model.RegConfirmed, false).
		Find(&unchecked).Error; err != nil {
		log.Printf("jobs: load unchecked at start %s: %v", t.ID, err)
		return
	}
	for i := range unchecked {
		if err := s.DB.Model(&model.Registration{}).Where("id = ?", unchecked[i].ID).
			Updates(map[string]any{"status": model.RegDisqualified, "is_checked_in": false}).Error; err != nil {
			log.Printf("jobs: disqualify at start %s: %v", unchecked[i].ID, err)
		}
	}
	if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
		Update("status", model.TStatusOngoing).Error; err != nil {
		log.Printf("jobs: start tournament %s: %v", t.ID, err)
		return
	}
	s.rebuildAllocator(ctx, t.ID)
	s.publishTournament(t.ID)
}

// rebuildAllocator 用数据库真实状态覆盖分配器，避免赛前淘汰把候补又递补进来。
func (s *Service) rebuildAllocator(ctx context.Context, tournamentID string) {
	var confirmed []model.Registration
	if err := s.DB.
		Where("tournament_id = ? AND status = ?", tournamentID, model.RegConfirmed).
		Order("created_at ASC").Find(&confirmed).Error; err != nil {
		log.Printf("jobs: rebuild confirmed %s: %v", tournamentID, err)
		return
	}
	var waitlist []model.Registration
	if err := s.DB.
		Where("tournament_id = ? AND status = ?", tournamentID, model.RegWaitlist).
		Order("waitlist_pos ASC, created_at ASC").Find(&waitlist).Error; err != nil {
		log.Printf("jobs: rebuild waitlist %s: %v", tournamentID, err)
		return
	}
	var capacity = 20
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", tournamentID).Error; err == nil && t.MaxTeams > 0 {
		capacity = t.MaxTeams
	}
	confirmedIDs := make([]string, 0, len(confirmed))
	for _, reg := range confirmed {
		confirmedIDs = append(confirmedIDs, reg.TeamID)
	}
	waitIDs := make([]string, 0, len(waitlist))
	for _, reg := range waitlist {
		waitIDs = append(waitIDs, reg.TeamID)
	}
	if err := s.Alloc.Hydrate(ctx, tournamentID, capacity, confirmedIDs, waitIDs); err != nil {
		log.Printf("jobs: hydrate allocator %s: %v", tournamentID, err)
	}
}

func (s *Service) publishTournament(tournamentID string) {
	view, _, err := s.TournamentDetail(tournamentID, "")
	if err != nil {
		return
	}
	s.publish(tournamentID, "tournament", view)
}

// HydrateFromDB 服务启动时用数据库状态重建所有进行中赛事的分配器。
func (s *Service) HydrateFromDB(ctx context.Context) {
	var tournaments []model.Tournament
	if err := s.DB.
		Where("status IN ?", []model.TournamentStatus{model.TStatusRegistering, model.TStatusCheckin, model.TStatusOngoing}).
		Find(&tournaments).Error; err != nil {
		log.Printf("startup: load tournaments: %v", err)
		return
	}
	for i := range tournaments {
		s.rebuildAllocator(ctx, tournaments[i].ID)
		s.syncWaitlistPositions(tournaments[i].ID)
	}
	log.Printf("startup: rebuilt %d tournament allocators", len(tournaments))
}

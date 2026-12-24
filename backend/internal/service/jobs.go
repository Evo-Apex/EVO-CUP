package service

import (
	"context"
	"log"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// StartJobs 启动赛前自动化任务（报名截止、开赛）。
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

// Tick 扫一遍处于报名 / 报名已截止阶段的赛事并推进状态机。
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
		// 报名截止：状态切到 checkin（现在表示「报名已截止」）。
		// 波 P16：设了显式截止时间读它，没设按开赛前 3 小时（effectiveRegistrationClose）。
		if !now.Before(effectiveRegistrationClose(t)) {
			if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
				Update("status", model.TStatusCheckin).Error; err != nil {
				log.Printf("jobs: close registration %s: %v", t.ID, err)
				return
			}
			s.publishTournament(t.ID)
		}
	case model.TStatusCheckin:
		s.tickLanding(t)
		if !now.Before(t.StartsAt) {
			s.finalizeStart(ctx, t)
		}
	}
}

// finalizeStart 开赛：锁定为进行中，并重建分配器状态。
// 2026-12-15 起取消签到，已确认的队伍开赛时不再因「未签到」被判负。
func (s *Service) finalizeStart(ctx context.Context, t *model.Tournament) {
	if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
		Update("status", model.TStatusOngoing).Error; err != nil {
		log.Printf("jobs: start tournament %s: %v", t.ID, err)
		return
	}
	s.rebuildAllocator(ctx, t.ID)
	s.publishTournament(t.ID)
}

// rebuildAllocator 用数据库真实状态覆盖分配器，避免分配器里的名额和数据库对不上。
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
	s.publishTournamentEvent(tournamentID, "tournament", view)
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

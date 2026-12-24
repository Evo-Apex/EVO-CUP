package service

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 波 P35：首页三个大数字的 30s 缓存——每个访客首屏都打，而数字（战队数/
// 选手数/已结束赛事）一天变不了几次。版本号控制：写路径经 InvalidateTeams
// 顺带 Bump（下面），TTL 兜底 30s 就够新。
const (
	cacheNSSiteStats = "sstats"
	siteStatsTTL     = 30 * time.Second
)

// SiteStats 是首页「赛事统计」的三个大数字，公开、与登录态无关。
type SiteStats struct {
	// Teams 是注册的战队数（所有已建的战队）。
	Teams int64 `json:"teams"`
	// Players 是注册的选手数：只算选手账号（选手、队长），
	// 管理员、维护者、主办方这些工作人员账号不算。
	Players int64 `json:"players"`
	// TournamentsHeld 是已举办的比赛数：只算已结束的赛事。
	TournamentsHeld int64 `json:"tournamentsHeld"`
}

// SiteStats 数首页的三个数字：战队数、选手账号数、已结束的赛事数。
func (s *Service) SiteStats() (*SiteStats, error) {
	if s.cacheOn() {
		key := cacheNSSiteStats + ":" + s.Cache.Version(s.ctx(), cacheNSSiteStats)
		var cached SiteStats
		if s.Cache.GetJSON(s.ctx(), key, &cached) {
			return &cached, nil
		}
		stats, err := s.siteStatsFromDB()
		if err != nil {
			return nil, err
		}
		_ = s.Cache.SetJSON(s.ctx(), key, stats, siteStatsTTL)
		return stats, nil
	}
	return s.siteStatsFromDB()
}

func (s *Service) siteStatsFromDB() (*SiteStats, error) {
	stats := &SiteStats{}
	if err := s.DB.Model(&model.Team{}).Count(&stats.Teams).Error; err != nil {
		return nil, err
	}
	if err := s.DB.Model(&model.User{}).
		Where("role IN ?", []model.Role{model.RolePlayer, model.RoleCaptain}).
		Count(&stats.Players).Error; err != nil {
		return nil, err
	}
	if err := s.DB.Model(&model.Tournament{}).
		Where("status = ?", model.TStatusFinished).
		Count(&stats.TournamentsHeld).Error; err != nil {
		return nil, err
	}
	return stats, nil
}

package service

// 波 P39：赛事收藏。收藏是「关注」的轻量形态——不建通知、不进消息中心，
// 只解决两件事：① 用户标记想跟的赛事（详情页心形按钮）；② 进 P37 扇出
// 名册——赛事状态变更时收藏者也会收到用户频道的 tournament 事件。
//
// 存储形态：复合主键 (user_id, tournament_id) 即去重，不需要唯一索引
// 兜底；反向查「某赛事的收藏者」走 idx_favorites_tournament。

import (
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm/clause"
)

// SetTournamentFavorite 收藏 / 取消收藏（幂等）。
//
// upsert 走 ON CONFLICT DO UPDATE：重复收藏刷新 created_at（最近收藏
// 排序用），取消走 DELETE 不存在的行也是 0 行错误——都不炸。
func (s *Service) SetTournamentFavorite(userID, tournamentID string, favorited bool) error {
	var count int64
	if err := s.DB.Model(&model.Tournament{}).Where("id = ?", tournamentID).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return NotFound("赛事不存在")
	}
	if !favorited {
		return s.DB.Where("user_id = ? AND tournament_id = ?", userID, tournamentID).
			Delete(&model.TournamentFavorite{}).Error
	}
	fav := model.TournamentFavorite{UserID: userID, TournamentID: tournamentID}
	return s.DB.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}, {Name: "tournament_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"created_at"}),
	}).Create(&fav).Error
}

// TournamentFavorited 某用户对某赛事的收藏态（详情页视图装配用）。
func (s *Service) TournamentFavorited(userID, tournamentID string) bool {
	if userID == "" {
		return false
	}
	var count int64
	s.DB.Model(&model.TournamentFavorite{}).
		Where("user_id = ? AND tournament_id = ?", userID, tournamentID).
		Count(&count)
	return count > 0
}

// TournamentFavoriteCount 收藏数（公开口径，进详情页视图）。
func (s *Service) TournamentFavoriteCount(tournamentID string) int {
	var count int64
	s.DB.Model(&model.TournamentFavorite{}).
		Where("tournament_id = ?", tournamentID).
		Count(&count)
	return int(count)
}

// favoriteUserIDs 某赛事的全部收藏者（P37 扇出第三路）。
//
// 与 tournamentParticipantIDs 同形态：去重语义由上层 seen map 保证，
// 这里只负责取数。收藏者可能同时是队员——上层去重兜住。
func (s *Service) favoriteUserIDs(tournamentID string) []string {
	var ids []string
	s.DB.Model(&model.TournamentFavorite{}).
		Where("tournament_id = ?", tournamentID).
		Limit(500).
		Pluck("user_id", &ids)
	return ids
}

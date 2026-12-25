package service

// 波 P39：赛事收藏。收藏是「关注」的轻量形态——不建通知、不进消息中心，
// 只解决两件事：① 用户标记想跟的赛事（详情页心形按钮）；② 进 P37 扇出
// 名册——赛事状态变更时收藏者也会收到用户频道的 tournament 事件。
//
// 存储形态：复合主键 (user_id, tournament_id) 即去重，不需要唯一索引
// 兜底；反向查「某赛事的收藏者」走 idx_favorites_tournament。

import (
	"time"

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

// ---------------------------------------------------------------------------
// 波 P40：收藏闭环——「我的收藏」列表 + 后台收藏榜。
// ---------------------------------------------------------------------------

// FavoriteTournamentView 收藏列表行：赛事快照 + 收藏时间。
// 快照字段与列表卡片同口径，前端不用二次拉详情。
type FavoriteTournamentView struct {
	TournamentID  string    `json:"tournamentId"`
	Slug          string    `json:"slug"`
	Title         string    `json:"title"`
	Status        string    `json:"status"`
	Kind          string    `json:"kind"`
	CoverURL      string    `json:"coverUrl"`
	StartsAt      time.Time `json:"startsAt"`
	FavoriteCount int       `json:"favoriteCount"`
	FavoritedAt   time.Time `json:"favoritedAt"`
}

// ListMyFavorites 某用户的收藏列表（收藏时间倒序，封顶 100）。
//
// 赛事已删的行跳过（内连接天然跳过）；count 用窗口函数一次带出，
// 避免逐行 COUNT 的 N+1。
func (s *Service) ListMyFavorites(userID string, limit int) ([]FavoriteTournamentView, error) {
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	type row struct {
		TournamentID  string
		Slug          string
		Title         string
		Status        string
		Kind          string
		CoverURL      string
		StartsAt      time.Time
		FavoriteCount int64
		FavoritedAt   time.Time
	}
	var rows []row
	err := s.DB.Table("tournament_favorites AS f").
		Select(`t.id AS tournament_id, t.slug, t.title, t.status, t.kind,
			t.cover_url, t.starts_at,
			(SELECT count(*) FROM tournament_favorites f2 WHERE f2.tournament_id = t.id) AS favorite_count,
			f.created_at AS favorited_at`).
		Joins("JOIN tournaments AS t ON t.id = f.tournament_id").
		Where("f.user_id = ?", userID).
		Order("f.created_at DESC").
		Limit(limit).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]FavoriteTournamentView, 0, len(rows))
	for _, r := range rows {
		out = append(out, FavoriteTournamentView{
			TournamentID: r.TournamentID, Slug: r.Slug, Title: r.Title,
			Status: r.Status, Kind: r.Kind, CoverURL: r.CoverURL,
			StartsAt: r.StartsAt, FavoriteCount: int(r.FavoriteCount),
			FavoritedAt: r.FavoritedAt,
		})
	}
	return out, nil
}

// FavoriteRankRow 后台收藏榜一行。
type FavoriteRankRow struct {
	TournamentID string `json:"tournamentId"`
	Slug         string `json:"slug"`
	Title        string `json:"title"`
	Status       string `json:"status"`
	Count        int64  `json:"count"`
}

// TopFavoriteTournaments 收藏榜（收藏数倒序，并列按最新收藏时间）。
func (s *Service) TopFavoriteTournaments(limit int) ([]FavoriteRankRow, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	// 波 P100：make 而不是 var——收藏榜空表时 nil slice 序列化成 JSON null，
	// 前端 `data?.items.length` 直接 null.length 炸掉整个后台壳
	// （生产 evo.apexcup.xyz /admin 无限 RENDER/ERROR 实锤）。
	rows := make([]FavoriteRankRow, 0)
	err := s.DB.Table("tournament_favorites AS f").
		Select(`t.id AS tournament_id, t.slug, t.title, t.status, count(*) AS count,
			max(f.created_at) AS last_fav`).
		Joins("JOIN tournaments AS t ON t.id = f.tournament_id").
		// t.id 必须进 GROUP BY：SELECT 用的是 t.id，PG 不认它与
		// f.tournament_id 是同一列（JOIN 条件不推导函数依赖）。
		Group("f.tournament_id, t.id, t.slug, t.title, t.status").
		Order("count DESC, last_fav DESC").
		Limit(limit).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// favoriteCountsFor 一批赛事的收藏数（波 P41 列表卡片）。
//
// 一次 GROUP BY 带全页，避免逐卡片 COUNT 的 N+1。公开口径——
// 进 tlist 共享缓存无妨。
func (s *Service) favoriteCountsFor(ids []string) map[string]int {
	out := make(map[string]int, len(ids))
	if len(ids) == 0 {
		return out
	}
	type row struct {
		TournamentID string
		Count        int64
	}
	var rows []row
	s.DB.Model(&model.TournamentFavorite{}).
		Select("tournament_id, count(*) AS count").
		Where("tournament_id IN ?", ids).
		Group("tournament_id").
		Scan(&rows)
	for _, r := range rows {
		out[r.TournamentID] = int(r.Count)
	}
	return out
}

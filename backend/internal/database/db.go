package database

import (
	"fmt"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Open 建立 PostgreSQL 连接池。
func Open(url string) (*gorm.DB, error) {
	db, err := gorm.Open(postgres.Open(url), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
		NowFunc: func() time.Time {
			return time.Now().UTC()
		},
	})
	if err != nil {
		return nil, fmt.Errorf("connect postgres: %w", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("unwrap sql.DB: %w", err)
	}
	sqlDB.SetMaxOpenConns(24)
	sqlDB.SetMaxIdleConns(8)
	sqlDB.SetConnMaxLifetime(time.Hour)
	return db, nil
}

// Migrate 执行 AutoMigrate；生产环境可替换为独立迁移工具。
func Migrate(db *gorm.DB) error {
	if err := db.AutoMigrate(
		&model.User{},
		&model.Team{},
		&model.TeamMember{},
		&model.LFTPost{},
		&model.TeamInvite{},
		&model.Tournament{},
		&model.NewsPost{},
		&model.Registration{},
		&model.Match{},
		&model.MatchResult{},
		&model.Notification{},
		&model.AuditLog{},
		&model.HallPost{},
		&model.HallLike{},
		&model.HallComment{},
		&model.Feedback{},
		&model.DropPick{},
		&model.AnalyticsEvent{},
		&model.TournamentApplication{},
		&model.SpectatorApplication{},
	); err != nil {
		return err
	}
	// 赛事列表默认查询是「status NOT IN (draft, cancelled) ORDER BY starts_at LIMIT n」，
	// 走 (status, starts_at) 复合索引会退化成全表扫 + top-N 排序；部分索引才是它的正解。
	// GORM 的 index 标签表达不了 WHERE 谓词，所以在这里补一条幂等 DDL。
	// 200k 行实测：无该索引 22.5ms → 有 0.035ms（见 docs/PERFORMANCE.md v8）。
	if err := db.Exec(
		`CREATE INDEX IF NOT EXISTS idx_tournaments_active_starts_at
		 ON tournaments (starts_at) WHERE status NOT IN ('draft', 'cancelled')`,
	).Error; err != nil {
		return err
	}
	return nil
}

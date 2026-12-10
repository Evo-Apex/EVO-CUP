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
	return db.AutoMigrate(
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
	)
}

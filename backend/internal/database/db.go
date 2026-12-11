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

	// 一人一队：team_members 的唯一索引原本只有 (team_id, user_id)，
	// 等于「同一支队不能重复加人」，却允许同一个人同时出现在多支队里。
	// 这会让报名归属、观战互斥、队长判定全部含糊（见 docs/PERMISSIONS.md BUG-03），
	// 所以在数据库层补一条 user_id 单列唯一。
	// 先清历史重复（保留最早加入的那条），否则老库上建索引会直接失败。
	if err := db.Exec(
		`DELETE FROM team_members a
		 USING team_members b
		 WHERE a.user_id = b.user_id
		   AND (a.joined_at > b.joined_at
		        OR (a.joined_at = b.joined_at AND a.id > b.id))`,
	).Error; err != nil {
		return err
	}
	if err := db.Exec(
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_user_unique
		 ON team_members (user_id)`,
	).Error; err != nil {
		return err
	}
	return nil
}

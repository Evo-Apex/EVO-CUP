package database

import (
	"fmt"
	"log"
	"strings"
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
	// 波 P37：24→48 / 8→16。单 api 实例 + PG 默认 max_connections=100：
	// 48 给足突发并发（赛事列表压测 c50 时 24 偶有排队），余量留给
	// superuser / Updater exec / 迁移会话。SSE 不占 PG 连接（订阅在
	// 内存 Hub），扇出查询复用池内连接。
	sqlDB.SetMaxOpenConns(48)
	sqlDB.SetMaxIdleConns(16)
	sqlDB.SetConnMaxLifetime(time.Hour)
	return db, nil
}

// backfillCaptainRoles 启动自愈（波 P14a 补）：service.syncCaptainRole 只在
// 「队长身份变化」那一刻触发，部署前就当上队长的人没有事件可挂——角色列永远
// 停在玩家（后台授权键靠 applyCaptainGrants 热补看着像队长，角色却还是玩家）。
// 每次 api 启动把全量对齐一遍，与 syncCaptainRole 同一套规则、批量版：
//
//	升：role=player 且（team_members 里有 captain 行 或 teams.captain_id 指他）
//	降：role=captain 且两条都不满足
//
// admin / maintainer / organizer 是别的角色值，天然不在升降范围里。幂等，
// 重复启动 no-op；有动作才打日志，docker compose logs api 一眼看见。
func backfillCaptainRoles(db *gorm.DB) error {
	realCaptain := `(
		SELECT user_id FROM team_members WHERE role = 'captain'
		UNION
		SELECT captain_id FROM teams WHERE captain_id IS NOT NULL
	)`
	resUp := db.Exec(`UPDATE users SET role = 'captain' WHERE role = 'player' AND id IN ` + realCaptain)
	if resUp.Error != nil {
		return resUp.Error
	}
	resDown := db.Exec(`UPDATE users SET role = 'player' WHERE role = 'captain' AND id NOT IN ` + realCaptain)
	if resDown.Error != nil {
		return resDown.Error
	}
	if resUp.RowsAffected > 0 || resDown.RowsAffected > 0 {
		log.Printf("captain backfill: 升 %d 人 / 降 %d 人（队长身份对齐）", resUp.RowsAffected, resDown.RowsAffected)
	}
	return nil
}

// Migrate 执行 AutoMigrate；生产环境可替换为独立迁移工具。
func Migrate(db *gorm.DB) error {
	hadEloSwitch := db.Migrator().HasTable(&model.Tournament{}) && db.Migrator().HasColumn(&model.Tournament{}, "elo_enabled")
	hadRosterPublished := db.Migrator().HasTable(&model.Tournament{}) && db.Migrator().HasColumn(&model.Tournament{}, "roster_published_at")
	if err := db.AutoMigrate(
		&model.User{},
		&model.Team{},
		&model.TeamMember{},
		&model.LFTPost{},
		&model.TeamInvite{},
		&model.Tournament{},
		&model.NewsPost{},
		&model.Announcement{},
		// 开黑时间投票（波 P8）：玩家投哪天哪段打娱乐赛，后台按热度开赛。
		&model.CasualVote{},
		&model.TournamentTeamInvite{},
		&model.Registration{},
		&model.TeamRosterDraft{},
		&model.Match{},
		&model.MatchResult{},
		// 每局每人用的传奇（录分时选填）：紧跟成绩表，两张表同生同灭。
		&model.MatchLegendPick{},
		&model.LaurelOverride{},
		&model.MetalMedal{},
		&model.CommunityMedal{},
		&model.PostReview{},
		// 跳点板选点（drop_picks）：0023 留下的表，老库才有；下面那条裸 DDL
		// idx_drop_picks_tournament 无条件往上建索引，新库 relation 不存在会让
		// Migrate 直接崩（api 容器起不来，CI 新卷每次必踩）——模型归队 AutoMigrate，
		// 表跟库同生，索引才有落点。
		&model.DropPick{},
		// 赛事报名申请（赛事页队长提交入口）：表名 tournament_applications，
		// 跟 team_applications（入队 / 转会申请）一字之差，之前只靠老库里的表活着。
		&model.TournamentApplication{},
		// 保留历史聊天数据的表结构，删除用户时仍需清理相关外键。
		&model.ChatMessage{},
		&model.ChatMute{},
		&model.ChatModerationEvent{},
		&model.ChatBlocklist{},
		&model.ChatReport{},
		&model.Notification{},
		&model.TournamentFavorite{}, // 波 P39：赛事收藏
		&model.AuditLog{},
		&model.HallPost{},
		&model.HallLike{},
		&model.HallComment{},
		&model.Feedback{},
		&model.LandingPick{},
		&model.LandingProgress{},
		&model.AnalyticsEvent{},
		&model.SpectatorApplication{},
		&model.Penalty{},
		&model.TeamApplication{},
		&model.TransferOffer{},
		&model.Transfer{},
		&model.MercenaryLoan{},
		&model.MercenaryContract{},
		&model.Appeal{},
		&model.EloHistory{},
		&model.OverstatImport{},
		&model.OverstatPlayer{},
		&model.OverstatClaim{},
		&model.EloAdjustment{},
		&model.RolePermission{},
		&model.Setting{},
		&model.RoleDefinition{},
		&model.FeedbackReply{},
		// 个人权限覆盖（按管理员个人的开 / 关格）：紧跟 RolePermission ——
		// 两张表是同一套「只存覆盖格」的形状，放一起读起来才是「角色一层、个人一层」。
		&model.UserPermission{},
	); err != nil {
		return err
	}
	if err := db.AutoMigrate(model.EPModels()...); err != nil {
		return err
	}
	if err := model.ProtectEPLedger(db); err != nil {
		return err
	}
	if err := db.AutoMigrate(model.ShopModels()...); err != nil {
		return err
	}
	// 手动改分、网站上没有的比赛没有赛事。旧库的这一列是 NOT NULL，AutoMigrate 不会去掉，
	// 不去掉的话这两种记录都写不进去。
	if err := db.Exec(`ALTER TABLE elo_histories ALTER COLUMN tournament_id DROP NOT NULL`).Error; err != nil {
		return err
	}
	// 赛事不再分品牌主题，程序不读写 brand 列，新库也不会建。旧库留着它，更新失败退回旧版时
	// 还能用；默认值改成 evo-cup，这样新版建的赛事在旧版里仍是 EVO CUP。
	if db.Migrator().HasColumn(&model.Tournament{}, "brand") {
		if err := db.Exec(`ALTER TABLE tournaments ALTER COLUMN brand SET DEFAULT 'evo-cup'`).Error; err != nil {
			return err
		}
	}
	// 第一次加上「计入 ELO」时，已有的官方大逃杀默认算；以后由管理员自己勾，不再动。
	if !hadEloSwitch {
		if err := db.Exec(`UPDATE tournaments SET elo_enabled = true WHERE kind = 'official' AND mode = 'battle_royale'`).Error; err != nil {
			return err
		}
	}
	// 波 P23：第一次加上「名单公布」列时，存量赛事一律视为已公布（保留老行为——
	// 名单一直是公开的）；新建赛事默认未公布，管理员圈完名单与候补再按「公布名单」。
	// 只在加列那一次跑，之后 hadRosterPublished 为真不再动，新建赛事的 nil 不会被误填。
	if !hadRosterPublished {
		if err := db.Exec(`UPDATE tournaments SET roster_published_at = created_at WHERE roster_published_at IS NULL`).Error; err != nil {
			return err
		}
	}
	// 赛事列表默认查询是「status NOT IN (draft, cancelled) ORDER BY starts_at LIMIT n」，
	// 走 (status, starts_at) 复合索引会退化成全表扫 + top-N 排序；部分索引才是它的正解。
	// GORM 的 index 标签表达不了 WHERE 谓词，所以在这里补一条幂等 DDL。
	// 200k 行实测：无该索引 22.5ms → 有 0.035ms。
	if err := db.Exec(
		`CREATE INDEX IF NOT EXISTS idx_tournaments_active_starts_at
		 ON tournaments (starts_at) WHERE status NOT IN ('draft', 'cancelled')`,
	).Error; err != nil {
		return err
	}
	// 队长角色启动自愈（波 P14a 补）：部署前就当上队长的人靠这个对齐。
	if err := backfillCaptainRoles(db); err != nil {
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

	// 波 P24 单人报名：一个玩家只有一支单人队（队名取昵称、tag=SOLO、无成员行，
	// CaptainID 即本人）。部分唯一索引只约束非空归属，普通队不受影响。
	// AutoMigrate 建不了部分索引，这里补；重复归属由 ensureSoloTeam 的重试兜底。
	if err := db.Exec(
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_solo_owner
		 ON teams (solo_owner_id) WHERE solo_owner_id <> ''`,
	).Error; err != nil {
		return err
	}

	// 波 P25 报名形态：三态 EntryMode + 混合总人数（同 migrations/0029_entry_mode.sql，
	// 幂等）。AutoMigrate 先建列，这里补存量回填：solo_enabled 的按 mixed 迁。
	if err := db.Exec(
		`UPDATE tournaments SET entry_mode = CASE WHEN solo_enabled THEN 'mixed' ELSE 'teams' END
		 WHERE entry_mode = ''`,
	).Error; err != nil {
		return err
	}
	if err := db.Exec(
		`UPDATE tournaments SET total_slots = max_teams * 3 + CASE WHEN solo_cap < 1 THEN 60 ELSE solo_cap END
		 WHERE entry_mode = 'mixed' AND total_slots = 0`,
	).Error; err != nil {
		return err
	}

	// 波 P26 名额公开时机：reveal_lead_hours（同 migrations/0030_reveal_lead_hours.sql）。
	// AutoMigrate 建列（默认 0 —— 列默认 24 会被 GORM 的零值省略吃掉显式 0）。
	// 带截止日回填一次：P26 上线（2026-12-26）前建的赛事一律 24 小时公开；
	// 上线后管理员显式设的 0 不受影响。
	if err := db.Exec(
		`UPDATE tournaments SET reveal_lead_hours = 24
		 WHERE reveal_lead_hours = 0 AND created_at < '2026-12-26T00:00:00Z'`,
	).Error; err != nil {
		return err
	}

	// 选手卡片按队伍聚合成绩：loadPlayerMatchRows 的谓词是 `mr.team_id IN (...)`
	// （见 service/player.go）。match_results 现有索引都以 match_id / tournament_id
	// 打头，(match_id, team_id) 唯一索引的第二列用不上 —— 查一个选手的历史战绩
	// 只能全表扫。补 team_id 单列索引后按队伍直接走 index scan。
	if err := db.Exec(
		`CREATE INDEX IF NOT EXISTS idx_match_results_team ON match_results (team_id)`,
	).Error; err != nil {
		return err
	}

	// 跳点板整场重置与「清理残留选点」都是 `WHERE tournament_id = ?` 的批量删/全量读
	// （见 service/drop.go resetDrop / loadDropState）。唯一索引 idx_drop_pick_team
	// 虽然以 tournament_id 打头，但它服务于「一队一赛事一点」的约束，planner 对它做
	// 单列前缀过滤的代价估算不稳；补独立单列索引让 tournament_id 条件稳定命中。
	if err := db.Exec(
		`CREATE INDEX IF NOT EXISTS idx_drop_picks_tournament ON drop_picks (tournament_id)`,
	).Error; err != nil {
		return err
	}

	// 后台审计流水按时间倒序取最近 N 条（service.AuditLogs：ORDER BY created_at DESC
	// LIMIT 200）。audit_logs 没有时间索引，行数涨上来后每次都要全表排序；
	// DESC 索引让「倒序 + top-N」变成一次索引扫描。
	if err := db.Exec(
		`CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC)`,
	).Error; err != nil {
		return err
	}
	// 战队标签唯一：应用层按 UPPER(tag) 判重，并发下用表达式唯一索引兜底。
	// 但老库里可能已经有重复标签（历史测试数据），此时建索引会直接失败、
	// 把整个启动流程卡死（表现就是 api 容器反复退出、前端 502）。
	// 这里改成「有重复就跳过并告警」：应用层校验仍然生效，不值得为一条辅助索引拒绝启动。
	var dupTags int64
	if err := db.Raw(
		`SELECT COUNT(*) FROM (SELECT UPPER(tag) FROM teams GROUP BY 1 HAVING COUNT(*) > 1) AS dup`,
	).Scan(&dupTags).Error; err != nil {
		log.Printf("migrate: 检查重复战队标签失败（跳过唯一索引）：%v", err)
	} else if dupTags > 0 {
		log.Printf("migrate: 发现 %d 组重复战队标签，跳过 idx_teams_tag_unique（应用层仍会拦截）", dupTags)
	} else if err := db.Exec(
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_tag_unique ON teams (UPPER(tag))`,
	).Error; err != nil {
		log.Printf("migrate: 创建战队标签唯一索引失败（跳过）：%v", err)
	}

	// v14：段位枚举化 + 移除 RP。
	//
	// 顺序很重要：先归一化文本再删列 —— 老库里 rank_tier 存的是 "Master" / "Apex Predator"
	// 这类自由文本，不归一化的话新枚举校验会把所有老用户判成非法。
	if err := db.Exec(
		`UPDATE users SET rank_tier = CASE
			WHEN LOWER(rank_tier) LIKE '%predator%' THEN 'predator'
			WHEN LOWER(rank_tier) LIKE '%master%' THEN 'master'
			WHEN LOWER(rank_tier) LIKE '%diamond%' THEN 'diamond'
			WHEN LOWER(rank_tier) LIKE '%platinum%' THEN 'platinum'
			WHEN LOWER(rank_tier) LIKE '%gold%' THEN 'gold'
			WHEN LOWER(rank_tier) LIKE '%silver%' THEN 'silver'
			WHEN LOWER(rank_tier) LIKE '%bronze%' THEN 'bronze'
			WHEN LOWER(rank_tier) LIKE '%rookie%' OR rank_tier LIKE '%菜鸟%' THEN 'rookie'
			ELSE ''
		END
		WHERE rank_tier IS NOT NULL AND rank_tier <> ''`,
	).Error; err != nil {
		return err
	}
	if err := db.Exec(
		`UPDATE lft_posts SET rank_tier = CASE
			WHEN LOWER(rank_tier) LIKE '%predator%' THEN 'predator'
			WHEN LOWER(rank_tier) LIKE '%master%' THEN 'master'
			WHEN LOWER(rank_tier) LIKE '%diamond%' THEN 'diamond'
			WHEN LOWER(rank_tier) LIKE '%platinum%' THEN 'platinum'
			WHEN LOWER(rank_tier) LIKE '%gold%' THEN 'gold'
			WHEN LOWER(rank_tier) LIKE '%silver%' THEN 'silver'
			WHEN LOWER(rank_tier) LIKE '%bronze%' THEN 'bronze'
			WHEN LOWER(rank_tier) LIKE '%rookie%' OR rank_tier LIKE '%菜鸟%' THEN 'rookie'
			ELSE ''
		END
		WHERE rank_tier IS NOT NULL AND rank_tier <> ''`,
	).Error; err != nil {
		return err
	}
	if err := db.Exec(`ALTER TABLE users DROP COLUMN IF EXISTS rank_rp`).Error; err != nil {
		return err
	}
	if err := cleanupLegacyPositions(db); err != nil {
		return err
	}
	if err := cleanupLegacySubs(db); err != nil {
		return err
	}
	return dropTournamentDivision(db)
}

// dropTournamentDivision 删掉 tournaments.division（连同它的索引）。
//
// 2026-12-16 起赛事不分组别，改用参赛门槛 min_average_elo（维护者定的，同意直接从数据库删）。
// 列已经不在时什么也不做，重复执行没有影响。
// 不跑 AutoMigrate 的生产环境用 migrations/0021_min_average_elo.sql 手工执行同样的改动。
func dropTournamentDivision(db *gorm.DB) error {
	return db.Exec(`ALTER TABLE tournaments DROP COLUMN IF EXISTS division`).Error
}

// cleanupLegacySubs 把旧数据里的替补（role = sub）改成普通队员。
//
// 2026-12-15 起战队不限人数、不分主力替补：替补这个角色没有了，页面上也不再能切换。
// 只动还是 sub 的行，重复执行不会改到别的数据。
// 不跑 AutoMigrate 的生产环境用 migrations/0018_no_subs.sql 手工执行同样的清理。
func cleanupLegacySubs(db *gorm.DB) error {
	return db.Exec(`UPDATE team_members SET role = 'member' WHERE role = 'sub'`).Error
}

// cleanupLegacyPositions 清掉老的「传奇定位」值（assault / skirmisher / recon / controller / support）。
//
// 2026-12-14 常用定位改成一号位、二号位、三号位，旧值和新位置对不上，没法换算，
// 只能去掉让玩家重选。只动还含旧值的行，重复执行不会改到已经干净的数据。
// 不跑 AutoMigrate 的生产环境用 migrations/0016_positions_slots.sql 手工执行同样的清理。
func cleanupLegacyPositions(db *gorm.DB) error {
	targets := []struct{ table, column string }{
		{"users", "preferred_roles"},
		{"lft_posts", "preferred_roles"},
		{"hall_posts", "positions"},
	}
	valid := make([]string, 0, len(model.Positions()))
	for _, pos := range model.Positions() {
		valid = append(valid, "'"+string(pos)+"'")
	}
	list := strings.Join(valid, ", ")
	for _, target := range targets {
		sql := fmt.Sprintf(
			`UPDATE %[1]s SET %[2]s = COALESCE(
				(SELECT jsonb_agg(v) FROM jsonb_array_elements_text(%[2]s) AS v WHERE v IN (%[3]s)),
				'[]'::jsonb)
			WHERE jsonb_typeof(%[2]s) = 'array'
			  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(%[2]s) AS v WHERE v NOT IN (%[3]s))`,
			target.table, target.column, list)
		if err := db.Exec(sql).Error; err != nil {
			return err
		}
	}
	return nil
}

package service

import (
	"context"
	"log"
	"time"
)

/* -------------------------------------------------------------------------- */
/* 埋点 90 天保留任务（v33 · C12）                                              */
/*                                                                            */
/* 两步走：过期行先把 ip_raw 置空（PII 收缩——原始 IP 只活在最近 90 天），       */
/* 再分批 DELETE。脱敏段与聚合数跟着行一起走，榜单只承诺 90 天窗口。             */
/* 分批是为了不给 autovacuum / 锁添堵：一次 5000 行，最多 40 轮。                */
/* -------------------------------------------------------------------------- */

const (
	analyticsRetentionDays   = 90
	analyticsPurgeBatchSize  = 5000
	analyticsPurgeMaxRounds  = 40
	analyticsPurgeBatchDelay = 200 * time.Millisecond
)

// AnalyticsPurgeResult 是一次保留任务的执行结果（回日志与 /healthz 级别的可见性）。
type AnalyticsPurgeResult struct {
	Cutoff    time.Time `json:"cutoff"`
	Shrunk    int64     `json:"shrunk"`
	Deleted   int64     `json:"deleted"`
	Rounds    int       `json:"rounds"`
	DurationMS int64    `json:"durationMs"`
}

// AnalyticsRetentionPurge 收缩过期行的原始 IP 并分批删除过期事件。
//
// 顺序必须是「先收缩、后删除」：直接 DELETE 的话，被清掉的行里
// 「哪些 IP 来过」就彻底没了；先置空 ip_raw 再删，90 天前的痕迹
// 仍以聚合数形式活在（被清行之外更早的）窗口里——虽然窗口本身也是
// 90 天，但收缩保证了「同一批行如果因删除失败残留下来，也不带 PII」。
func (s *Service) AnalyticsRetentionPurge(ctx context.Context) (AnalyticsPurgeResult, error) {
	started := time.Now()
	result := AnalyticsPurgeResult{Cutoff: started.AddDate(0, 0, -analyticsRetentionDays)}

	// 第一步：PII 收缩。ip_raw 置空后 analyticsTopGroups("ip_raw") 与
	// UV 口径自动只数最近 90 天——空串被 <> '' 与 NULLIF 双重排除。
	for round := 0; round < analyticsPurgeMaxRounds; round++ {
		res := s.DB.Exec(`
			UPDATE analytics_events SET ip_raw = ''
			WHERE id IN (
				SELECT id FROM analytics_events
				WHERE created_at < ? AND ip_raw <> ''
				LIMIT ?
			)`, result.Cutoff, analyticsPurgeBatchSize)
		if res.Error != nil {
			return result, ErrFromDB(res.Error, "埋点 PII 收缩失败")
		}
		result.Shrunk += res.RowsAffected
		if res.RowsAffected < analyticsPurgeBatchSize {
			break
		}
		select {
		case <-ctx.Done():
			return result, ctx.Err()
		case <-time.After(analyticsPurgeBatchDelay):
		}
	}

	// 第二步：分批删除过期事件。
	for round := 0; round < analyticsPurgeMaxRounds; round++ {
		res := s.DB.Exec(`
			DELETE FROM analytics_events
			WHERE id IN (
				SELECT id FROM analytics_events
				WHERE created_at < ?
				LIMIT ?
			)`, result.Cutoff, analyticsPurgeBatchSize)
		if res.Error != nil {
			return result, ErrFromDB(res.Error, "埋点过期清理失败")
		}
		result.Deleted += res.RowsAffected
		result.Rounds = round + 1
		if res.RowsAffected < analyticsPurgeBatchSize {
			break
		}
		select {
		case <-ctx.Done():
			return result, ctx.Err()
		case <-time.After(analyticsPurgeBatchDelay):
		}
	}

	result.DurationMS = time.Since(started).Milliseconds()
	return result, nil
}

// AnalyticsRetentionPurgeTick 是 main.go 挂的定时入口：跑一轮、失败只日志。
func (s *Service) AnalyticsRetentionPurgeTick(ctx context.Context) {
	result, err := s.AnalyticsRetentionPurge(ctx)
	if err != nil {
		log.Printf("jobs: 埋点保留任务失败: %v", err)
		return
	}
	if result.Shrunk > 0 || result.Deleted > 0 {
		log.Printf("jobs: 埋点保留任务: 收缩 %d 行 · 删除 %d 行 · %dms",
			result.Shrunk, result.Deleted, result.DurationMS)
	}
}
package service

import (
	"context"
	"log"
	"time"
)

/* -------------------------------------------------------------------------- */
/* 埋点 90 天保留任务（v33 · C12）                                              */
/*                                                                            */
/* 分批 DELETE 过期事件。分批是为了不给 autovacuum / 锁添堵：                    */
/* 一次 5000 行，最多 40 轮。埋点表是匿名浏览流水，没有按行回看的价值，          */
/* 聚合口径（地区 / 设备 / 来源 / UV）都是实时算的，删了就是删了。               */
/* -------------------------------------------------------------------------- */

const (
	analyticsRetentionDays   = 90
	analyticsPurgeBatchSize  = 5000
	analyticsPurgeMaxRounds  = 40
	analyticsPurgeBatchDelay = 200 * time.Millisecond
)

// AnalyticsPurgeResult 是一次保留任务的执行结果（回日志与 /healthz 级别的可见性）。
type AnalyticsPurgeResult struct {
	Cutoff     time.Time `json:"cutoff"`
	Deleted    int64     `json:"deleted"`
	Rounds     int       `json:"rounds"`
	DurationMS int64     `json:"durationMs"`
}

// AnalyticsRetentionPurge 分批删除 90 天前的过期埋点事件。
func (s *Service) AnalyticsRetentionPurge(ctx context.Context) (AnalyticsPurgeResult, error) {
	started := time.Now()
	result := AnalyticsPurgeResult{Cutoff: started.AddDate(0, 0, -analyticsRetentionDays)}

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
	if result.Deleted > 0 {
		log.Printf("jobs: 埋点保留任务: 删除 %d 行 · %dms", result.Deleted, result.DurationMS)
	}
}

-- 0041 · 波 P35 性能索引：热路径覆盖
-- 依据：pg_stat_user_tables 热表 + 服务层查询形态逐条 EXPLAIN。

-- ① 未读数：每登录用户 30s 轮询（notifications 只有 user_id 单列索引，
--    is_read + type 过滤全靠回表）。部分索引只盖未读行——已读行占绝对多数，
--    索引体积缩到几百分之一，count 走纯索引。
CREATE INDEX IF NOT EXISTS idx_notifications_unread
    ON notifications (user_id, created_at DESC)
    WHERE is_read = false AND type <> 'team_application';

-- ② 通知列表主查询（user_id + type 过滤 + created_at 排序）同形态覆盖。
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
    ON notifications (user_id, created_at DESC);

-- ③ 报名名单：赛事详情页按 tournament_id 过滤 + created_at 排序，
--    现有两个单列索引（review_status / tournament_status）都不完全匹配。
CREATE INDEX IF NOT EXISTS idx_registrations_tournament_created
    ON registrations (tournament_id, created_at DESC);

-- ④ 审计日志按操作者过滤 + 时间排序（后台审计页组合过滤）。
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
    ON audit_logs (actor_id, created_at DESC);

-- ⑤ 赛事列表「live + 时间」已在 idx_tournaments_status_starts_at ✅ 不重复。

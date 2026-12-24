-- 0043 波 P43：N+1 审计配套索引
--
-- 组织者工作台按 created_by 查自己的赛事、按 starts_at 倒序——之前
-- created_by 上没有任何索引，每刷一次工作台就是全表扫 + 排序。
-- 复合索引把过滤和排序一次吃掉（DESC 与查询的 ORDER BY 方向一致）。
CREATE INDEX IF NOT EXISTS idx_tournaments_created_by_starts
    ON tournaments (created_by, starts_at DESC);
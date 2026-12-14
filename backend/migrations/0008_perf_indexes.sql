-- v8 热点只读接口索引（2026-12-11）
--
-- 说明：
--   1) 服务启动时 gorm.AutoMigrate 会按 internal/model 里的 index 标签自动建这些索引；
--      本文件只是给"不跑 AutoMigrate"的生产环境手工执行用，内容与标签一一对应。
--   2) 全部是 CREATE INDEX IF NOT EXISTS，可重复执行。
--   3) 任务书里的 standings(tournament_id, total_points) 在本仓库没有对应的物化表：
--      积分榜是 match_results + matches 实时算出来的（service.ComputeStandings），
--      所以对应的索引落在 match_results(tournament_id, match_id) 上，没有 standings 表可加索引。
--   4) 原始迁移里 registrations 已有 (tournament_id, team_id) 唯一索引 idx_tournament_team，
--      但它对 "WHERE tournament_id = ? GROUP BY status" 只能命中前缀，排序/分组仍要回表，
--      因此额外补 (tournament_id, status) 覆盖索引。

-- 赛事列表：status 过滤 + starts_at 排序
CREATE INDEX IF NOT EXISTS idx_tournaments_status_starts_at ON tournaments (status, starts_at);

-- 赛事列表默认查询（status NOT IN ('draft','cancelled') ORDER BY starts_at LIMIT n）：
-- 复合索引对这个谓词没用（会退化成全表扫 + top-N 排序），部分索引才是正解。
-- 实测 200k 行：无该索引 22.5 ms → 有 0.035 ms。
CREATE INDEX IF NOT EXISTS idx_tournaments_active_starts_at
  ON tournaments (starts_at) WHERE status NOT IN ('draft', 'cancelled');

-- 报名人数统计 / 报名列表：tournament_id + status
CREATE INDEX IF NOT EXISTS idx_registrations_tournament_status ON registrations (tournament_id, status);

-- 积分榜：按赛事取全部单局成绩，并按 match_id 去重算 rounds
CREATE INDEX IF NOT EXISTS idx_match_results_tournament_match ON match_results (tournament_id, match_id);

-- 单局列表 / 赛事详情：按赛事 + 创建时间
CREATE INDEX IF NOT EXISTS idx_matches_tournament_created ON matches (tournament_id, created_at);

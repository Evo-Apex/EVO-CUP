-- 0017 · 每局每人用的传奇：match_legend_picks（2026-12-14）
--
-- 说明：
--   1) 裁判录分时选填「这局谁用了哪个传奇」，选手卡片据此统计比赛常用传奇。
--   2) 本表由 gorm.AutoMigrate 按 model.MatchLegendPick 标签自动创建；
--      本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。
--   3) (match_id, user_id) 唯一：一局里一个人只记一个传奇。
--   4) legend 存编号（wraith、octane …），名单见 backend/internal/model/legends.go。

CREATE TABLE IF NOT EXISTS match_legend_picks (
  id            uuid        PRIMARY KEY,
  match_id      uuid        NOT NULL,
  tournament_id uuid        NOT NULL,
  team_id       uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  legend        varchar(32) NOT NULL,
  created_at    timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_match_legend_user ON match_legend_picks (match_id, user_id);
CREATE INDEX IF NOT EXISTS idx_match_legend_picks_tournament_id ON match_legend_picks (tournament_id);
CREATE INDEX IF NOT EXISTS idx_match_legend_picks_team_id ON match_legend_picks (team_id);
CREATE INDEX IF NOT EXISTS idx_match_legend_picks_user_id ON match_legend_picks (user_id);

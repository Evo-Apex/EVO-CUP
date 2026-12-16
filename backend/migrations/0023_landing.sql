-- 0023 · 落点方式：跳伞 / 随机跳点 / 选点（2026-12-16），代替原来的跳点板
--
-- 说明：
--   1) tournaments 加五列落点设置，已有的赛事按跳伞。
--   2) landing_picks 存每支队在每张图上的落点，landing_progress 存选点进行到哪了。
--   3) 原来跳点板的 tournaments.drop_map / drop_mode / drop_order 和 drop_picks 表不再使用，先留着不删。
--   4) 跑 AutoMigrate 的环境自动做；本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。

ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS landing_mode varchar(16) NOT NULL DEFAULT 'ship';
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS landing_maps jsonb;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS landing_order varchar(16) NOT NULL DEFAULT 'snake';
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS landing_lead bigint NOT NULL DEFAULT 60;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS landing_seconds bigint NOT NULL DEFAULT 60;

CREATE TABLE IF NOT EXISTS landing_picks (
  id            uuid        PRIMARY KEY,
  tournament_id uuid        NOT NULL,
  map           varchar(32) NOT NULL,
  team_id       uuid        NOT NULL,
  spot          varchar(32) NOT NULL,
  random        boolean     NOT NULL,
  picked_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_landing_pick_team ON landing_picks (tournament_id, map, team_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_landing_pick_spot ON landing_picks (tournament_id, map, spot);
CREATE INDEX IF NOT EXISTS idx_landing_picks_team_id ON landing_picks (team_id);

CREATE TABLE IF NOT EXISTS landing_progress (
  tournament_id uuid        PRIMARY KEY,
  state         jsonb,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz
);

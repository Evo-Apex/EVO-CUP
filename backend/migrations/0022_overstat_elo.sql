-- 0022 · ELO 改从 Overstat 的 CSV 算（2026-12-16）
--
-- 说明：
--   1) overstat_imports 存导入的整份数据，overstat_players 存选手编号和绑定的账号，elo_adjustments 存手动改分，
--      overstat_claims 存选手自己填的、等管理员确认的 Overstat 账号。
--      选手分数（users.elo_*）和 elo_histories 都是从这三张表重算出来的，不要手改。
--   2) tournaments.elo_enabled / elo_weight：计不计入 ELO、系数。已有的官方大逃杀默认计入。
--   3) 以前按局结算的 elo_histories（kind 为空）会在服务启动时清掉，选手回到 2400 再按导入的比赛重算。
--   4) 跑 AutoMigrate 的环境自动做；本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tournaments' AND column_name = 'elo_enabled') THEN
    ALTER TABLE tournaments ADD COLUMN elo_enabled boolean NOT NULL DEFAULT false;
    UPDATE tournaments SET elo_enabled = true WHERE kind = 'official' AND mode = 'battle_royale';
  END IF;
END $$;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS elo_weight numeric NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS overstat_imports (
  id            uuid         PRIMARY KEY,
  tournament_id uuid,
  title         varchar(120) NOT NULL,
  played_at     timestamptz,
  elo_enabled   boolean      NOT NULL,
  elo_weight    numeric      NOT NULL DEFAULT 1,
  final         boolean      NOT NULL,
  fingerprint   varchar(64),
  data          jsonb,
  teams         jsonb,
  created_by    uuid,
  created_at    timestamptz,
  updated_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_overstat_imports_tournament_id ON overstat_imports (tournament_id);
CREATE INDEX IF NOT EXISTS idx_overstat_imports_played_at ON overstat_imports (played_at);
CREATE INDEX IF NOT EXISTS idx_overstat_imports_fingerprint ON overstat_imports (fingerprint);

CREATE TABLE IF NOT EXISTS overstat_players (
  overstat_id varchar(32) PRIMARY KEY,
  name        varchar(64),
  team        varchar(80),
  user_id     uuid,
  rating      numeric NOT NULL DEFAULT 2400,
  games       bigint  NOT NULL DEFAULT 0,
  best        numeric NOT NULL DEFAULT 2400,
  bound_by    uuid,
  updated_at  timestamptz
);
CREATE INDEX IF NOT EXISTS idx_overstat_players_user_id ON overstat_players (user_id);

CREATE TABLE IF NOT EXISTS overstat_claims (
  id          uuid        PRIMARY KEY,
  overstat_id varchar(32) NOT NULL,
  user_id     uuid        NOT NULL,
  name        varchar(64),
  status      varchar(16) NOT NULL,
  note        varchar(200),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_overstat_claim_user ON overstat_claims (overstat_id, user_id);
CREATE INDEX IF NOT EXISTS idx_overstat_claims_user_id ON overstat_claims (user_id);
CREATE INDEX IF NOT EXISTS idx_overstat_claims_status ON overstat_claims (status);

CREATE TABLE IF NOT EXISTS elo_adjustments (
  id          uuid         PRIMARY KEY,
  user_id     uuid,
  overstat_id varchar(32),
  delta       numeric      NOT NULL,
  reason      varchar(200) NOT NULL,
  created_by  uuid,
  created_at  timestamptz
);
CREATE INDEX IF NOT EXISTS idx_elo_adjustments_user_id ON elo_adjustments (user_id);
CREATE INDEX IF NOT EXISTS idx_elo_adjustments_overstat_id ON elo_adjustments (overstat_id);
CREATE INDEX IF NOT EXISTS idx_elo_adjustments_created_at ON elo_adjustments (created_at);

ALTER TABLE elo_histories ADD COLUMN IF NOT EXISTS kind varchar(16) NOT NULL DEFAULT '';
ALTER TABLE elo_histories ADD COLUMN IF NOT EXISTS import_id uuid;
ALTER TABLE elo_histories ADD COLUMN IF NOT EXISTS title varchar(240);
ALTER TABLE elo_histories ALTER COLUMN tournament_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_elo_histories_import_id ON elo_histories (import_id);

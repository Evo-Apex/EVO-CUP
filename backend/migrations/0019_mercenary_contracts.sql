-- 0019 · 雇佣兵关系：mercenary_contracts（2026-12-15）
--
-- 说明：
--   1) 一名选手最多给 3 支战队当雇佣兵：队长邀请、选手同意后生效（status = active），
--      队长和选手都能单方面解除；在还没结束的比赛阵容里时不能解除。
--   2) status：pending（等选手回复）/ active / declined / cancelled（队长撤回）/ ended（已解除）。
--   3) 本表由 gorm.AutoMigrate 按 model.MercenaryContract 标签自动创建；
--      本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。
--   4) ended_by 存解除人的用户 id，没解除时是空字符串，所以用 varchar 不用 uuid。

CREATE TABLE IF NOT EXISTS mercenary_contracts (
  id           uuid         PRIMARY KEY,
  team_id      uuid         NOT NULL,
  user_id      uuid         NOT NULL,
  status       varchar(16)  NOT NULL,
  message      varchar(200),
  invited_by   uuid,
  ended_by     varchar(36),
  created_at   timestamptz,
  responded_at timestamptz,
  ended_at     timestamptz
);

CREATE INDEX IF NOT EXISTS idx_mercenary_contracts_team_id ON mercenary_contracts (team_id);
CREATE INDEX IF NOT EXISTS idx_mercenary_contracts_user_id ON mercenary_contracts (user_id);
CREATE INDEX IF NOT EXISTS idx_mercenary_contracts_status ON mercenary_contracts (status);

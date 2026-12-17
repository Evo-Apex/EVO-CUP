-- 0020 · 赛事奖励：tournaments.reward_type / rewards（2026-12-16）
--
-- 说明：
--   1) reward_type：none（无）/ evo_points（EVO 积分，不写明细）/ custom（奖品或现金）。
--   2) rewards 是明细数组，只有 custom 才有内容：第几名到第几名或 MVP，发奖品（名称、数量）还是现金（元）。
--      名次奖励按每支战队算，MVP 按个人算。
--   3) 两列由 gorm.AutoMigrate 按 model.Tournament 标签自动添加；
--      本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。

ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS reward_type varchar(16) NOT NULL DEFAULT 'none';
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS rewards jsonb;

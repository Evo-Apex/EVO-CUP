-- 0021 · 赛事不分组别，改用参赛门槛（2026-12-16）
--
-- 说明：
--   1) min_average_elo：报名时上场名单的平均 ELO 至少多少，0 = 无限制。
--   2) division（精英组 / 挑战者组 / 新人组 / 自定义）整列删掉，删了不能恢复；索引会一起删掉。
--   3) 跑 AutoMigrate 的环境启动时会自动做（database.dropTournamentDivision）；
--      本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。

ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS min_average_elo bigint NOT NULL DEFAULT 0;
ALTER TABLE tournaments DROP COLUMN IF EXISTS division;

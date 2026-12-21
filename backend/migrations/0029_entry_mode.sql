-- 波 P25 报名形态：三态 EntryMode（teams / solo / mixed）+ 混合总人数 TotalSlots。
-- 存量回填：solo_enabled=true 的按 mixed 迁（P24 时代它就是队+单双通道），
-- 总人数折算 = max_teams*3 + solo_cap（单人通道 P24 起已按人算）。
-- 同段 SQL 在 database/db.go 启动时 Exec 一遍（幂等），生产 / 本地各迁各的。

ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS entry_mode VARCHAR(16) NOT NULL DEFAULT '';
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS total_slots INTEGER NOT NULL DEFAULT 0;

UPDATE tournaments
SET entry_mode = CASE WHEN solo_enabled THEN 'mixed' ELSE 'teams' END
WHERE entry_mode = '';

UPDATE tournaments
SET total_slots = max_teams * 3 + CASE WHEN solo_cap < 1 THEN 60 ELSE solo_cap END
WHERE entry_mode = 'mixed' AND total_slots = 0;
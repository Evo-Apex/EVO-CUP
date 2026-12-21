-- 每场赛事单独设置队长群，历史赛事默认不显示。
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS captain_qq_group varchar(12) NOT NULL DEFAULT '';

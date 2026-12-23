-- 已有记录没有可靠的来源信息。人工解绑的编号保留 unbound，避免再次按名字匹配。
ALTER TABLE overstat_players ADD COLUMN IF NOT EXISTS binding_source varchar(16) NOT NULL DEFAULT 'unknown';

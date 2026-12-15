-- 2026-12-15 战队不限人数、不分主力替补：旧数据里的替补改成普通队员。
-- 跑 AutoMigrate 的环境启动时会自动做（database.cleanupLegacySubs），这里给手工迁移用。
-- 只动还是 sub 的行，重复执行没有影响。
UPDATE team_members SET role = 'member' WHERE role = 'sub';

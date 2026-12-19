-- 0025_registration_slot.sql
-- 报名表加赛位类型：main 正赛（占名额）/ substitute 替补（不占名额，等晋升）。
-- 不跑 AutoMigrate 的环境手工执行；跑 AutoMigrate 的环境由 Migrate() 加列。

ALTER TABLE registrations ADD COLUMN IF NOT EXISTS slot varchar(16) NOT NULL DEFAULT 'main';
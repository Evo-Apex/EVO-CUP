-- 0026_announcement_audience.sql
-- 公告人群定向：all 全站 / pending 资料待审核 / approved 资料已通过。
-- 不跑 AutoMigrate 的环境手工执行；跑 AutoMigrate 的环境由 Migrate() 加列。

ALTER TABLE announcements ADD COLUMN IF NOT EXISTS audience varchar(16) NOT NULL DEFAULT 'all';
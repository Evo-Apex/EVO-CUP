-- 0047_post_review_metal.sql
--
-- 赛后复核可以批量颁发金属杯勋章。原有的 results / settled_at 等列记录绿玩的结算，
-- 金属杯单独记一份，两种勋章每场各结算一次。程序启动时 AutoMigrate 也会补这几列。幂等。

ALTER TABLE post_reviews ADD COLUMN IF NOT EXISTS metal_missing bigint NOT NULL DEFAULT 0;
ALTER TABLE post_reviews ADD COLUMN IF NOT EXISTS metal_results jsonb;
ALTER TABLE post_reviews ADD COLUMN IF NOT EXISTS metal_settled_at timestamptz;
ALTER TABLE post_reviews ADD COLUMN IF NOT EXISTS metal_settled_by varchar(64);

-- 0030 名额公开时机（波 P26）：
-- tournaments.reveal_lead_hours —— 开赛前 N 小时才公开已确认数据
-- （卡片/详情的分子、剩余、候补数），之前公开侧只露总名额。
-- 0 = 全程公开；缺省 24（由建赛逻辑给默认，列默认 0 —— GORM 对带默认值的列
-- 省略零值 INSERT，列默认 24 会把显式的 0 吃成 24）。
-- 本地/生产都是 AutoMigrate 建列，这个文件给不跑 AutoMigrate 的环境手工执行。

ALTER TABLE tournaments
  ADD COLUMN IF NOT EXISTS reveal_lead_hours integer NOT NULL DEFAULT 0;

ALTER TABLE tournaments
  ALTER COLUMN reveal_lead_hours SET DEFAULT 0;

-- 存量回填（首次执行时跑一次即可）：P26 上线前的赛事一律 24 小时公开。
-- 之后管理员显式设的 0 不受影响（created_at 在上线之后）。
UPDATE tournaments SET reveal_lead_hours = 24
  WHERE reveal_lead_hours = 0 AND created_at < '2026-12-26T00:00:00Z';
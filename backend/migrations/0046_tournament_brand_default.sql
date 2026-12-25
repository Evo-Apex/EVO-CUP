-- 0046_tournament_brand_default.sql
--
-- 赛事不再分品牌主题，程序不读写 tournaments.brand（0020 加的列）。
-- 列先留着，更新失败退回旧版时还能用；默认值改成 evo-cup，这样新版建的赛事在旧版里仍是 EVO CUP。
-- 程序启动时也会执行同一句（internal/database/db.go）。幂等。

ALTER TABLE tournaments ALTER COLUMN brand SET DEFAULT 'evo-cup';

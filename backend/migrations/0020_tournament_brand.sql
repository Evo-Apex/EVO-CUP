-- 0020_tournament_brand.sql
--
-- 赛事品牌主题（Tournament.Brand）：
--   apexnexus = 站点默认（我们自己的品牌，前端 BRANDS 注册表的默认档案）
--   evo-cup   = EVO CUP 专门主题（只有挂了它的赛事页面用 EVO CUP 的名称/logo/文案）
--
-- 不跑 AutoMigrate 的生产环境手工执行本文件；程序里由 AutoMigrate +
-- normalizeTournamentBrand（空值落 apexnexus）双轨兜底。幂等。

ALTER TABLE tournaments
  ADD COLUMN IF NOT EXISTS brand varchar(32) NOT NULL DEFAULT 'apexnexus';

CREATE INDEX IF NOT EXISTS idx_tournaments_brand ON tournaments (brand);

-- 既有数据回填：标题以 EVO CUP 开头的赛事挂专门主题。
UPDATE tournaments SET brand = 'evo-cup' WHERE title LIKE 'EVO CUP%';
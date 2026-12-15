-- 0016 · 常用定位改成一号位、二号位、三号位
--
-- 说明：
--   1) 2026-12-14 起「常用定位」从五类传奇定位（assault / skirmisher / recon /
--      controller / support）改成三个位置（slot1 / slot2 / slot3）。
--   2) 旧值和新位置对不上，没法换算，只能清掉让玩家重选。
--   3) 后端启动时 database.Migrate 会自动做同样的清理；本文件给不跑
--      AutoMigrate 的生产环境手工执行，幂等可重复。

UPDATE users SET preferred_roles = COALESCE(
    (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(preferred_roles) AS v WHERE v IN ('slot1', 'slot2', 'slot3')),
    '[]'::jsonb)
WHERE jsonb_typeof(preferred_roles) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(preferred_roles) AS v WHERE v NOT IN ('slot1', 'slot2', 'slot3'));

UPDATE lft_posts SET preferred_roles = COALESCE(
    (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(preferred_roles) AS v WHERE v IN ('slot1', 'slot2', 'slot3')),
    '[]'::jsonb)
WHERE jsonb_typeof(preferred_roles) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(preferred_roles) AS v WHERE v NOT IN ('slot1', 'slot2', 'slot3'));

UPDATE hall_posts SET positions = COALESCE(
    (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(positions) AS v WHERE v IN ('slot1', 'slot2', 'slot3')),
    '[]'::jsonb)
WHERE jsonb_typeof(positions) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(positions) AS v WHERE v NOT IN ('slot1', 'slot2', 'slot3'));

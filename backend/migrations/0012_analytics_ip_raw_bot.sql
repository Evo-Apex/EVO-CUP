-- 0012 · v33 · C10：埋点原始 IP、爬虫标记两列 + 索引
-- ip_raw  原始客户端 IP（XFF 第一跳、去端口、校验后原样存）：
--         只有超管的看板能看；90 天保留任务把过期行置空（PII 收缩）。
--         45 字符 = IPv6 全写 + 富余。
-- bot     爬虫/脚本标记（UA 特征判定）：报表默认 WHERE bot = false 挤水分，
--         被滤掉的量走 botCount 角标。
-- 索引：ip_raw 供 UV 与超管 IP 榜分组；bot 单列基数低，跟 created_at 联合没意义，
-- 单独 B-tree 足够覆盖报表的时间过滤组合。

ALTER TABLE analytics_events
  ADD COLUMN IF NOT EXISTS ip_raw VARCHAR(45) NOT NULL DEFAULT '';

ALTER TABLE analytics_events
  ADD COLUMN IF NOT EXISTS bot BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_analytics_events_ip_raw ON analytics_events (ip_raw);
CREATE INDEX IF NOT EXISTS idx_analytics_events_bot ON analytics_events (bot);
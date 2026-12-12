-- 0009 · analytics_events 来源五分类回填（v33 · C4，2026-12-13）
--
-- 说明：
--   1) 列本身由 gorm.AutoMigrate 按 model.AnalyticsEvent 的 SourceType 标签
--      自动创建（size:16 + index）；本文件负责两件事：
--        a. 给不跑 AutoMigrate 的生产环境手工补列（与标签一一对应，可重复执行）；
--        b. 回填历史事件的 source_type —— 新事件由 classifySource 在写入时判定，
--           老事件没有这一列的值，来源五桶看板会把它们全归进 direct。
--   2) 全部语句带 WHERE source_type = '' 之类的空值条件，幂等可重跑。
--   3) 回填口径与 service/analytics.go 的 classifySource 对齐：
--        referrer_host 为空（含前端旧字面量 "direct"——它没有点号，host 解析为空）→ direct
--        命中搜索域表 → search；命中社媒域表 → social；其余有 host 的 → referral
--   4) 已知误差：历史行分不出 internal（回填时不知道本站域名集合），
--      本站互链的老数据会落在 referral 桶里；只影响回填前的历史段，
--      新事件由写入时的 Host 比对正确归类。
--   5) 域表用正则一次性判完：(^|.)(域)$ 匹配整域与子域。

-- a. 手工补列（AutoMigrate 已建时这条是 no-op 级别的开销）。
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS source_type varchar(16) NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_analytics_events_source_type ON analytics_events (source_type);

-- b. 回填：无 host（含 "direct" 字面量）→ direct。
UPDATE analytics_events
SET source_type = 'direct'
WHERE source_type = ''
  AND (referrer_host = '' OR referrer = 'direct');

-- c. 回填：搜索域。
UPDATE analytics_events
SET source_type = 'search'
WHERE source_type = ''
  AND referrer_host ~* '(^|\.)(google\.com|google\.com\.hk|google\.com\.tw|bing\.com|cn\.bing\.com|baidu\.com|so\.com|sogou\.com|sm\.cn|duckduckgo\.com|search\.yahoo\.com|yandex\.ru|yandex\.com)$';

-- d. 回填：社媒域。
UPDATE analytics_events
SET source_type = 'social'
WHERE source_type = ''
  AND referrer_host ~* '(^|\.)(bilibili\.com|douyin\.com|iesdouyin\.com|weibo\.com|weibo\.cn|zhihu\.com|xiaohongshu\.com|t\.co|twitter\.com|x\.com|facebook\.com|instagram\.com|reddit\.com|youtube\.com|discord\.com|t\.me|linkedin\.com|qq\.com|v2ex\.com)$';

-- e. 回填：其余有 host 的 → referral（站内互链的老数据也落这里，见说明 4）。
UPDATE analytics_events
SET source_type = 'referral'
WHERE source_type = ''
  AND referrer_host <> '';

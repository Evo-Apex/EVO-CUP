-- 波 P63：组织者端触达历史。
-- notifications 表加 tournament_id：收藏三档触达（发布/改期/取消）挂赛事 id，
-- 组织者工作台按此列查「这场赛事触达了谁」。可空列——其余通知不挂赛事。
-- 部分索引只覆盖有赛事 id 的行（触达历史是少数派，主索引不动）。
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS tournament_id UUID;

CREATE INDEX IF NOT EXISTS idx_notifications_tournament
    ON notifications (tournament_id, created_at DESC)
    WHERE tournament_id IS NOT NULL;
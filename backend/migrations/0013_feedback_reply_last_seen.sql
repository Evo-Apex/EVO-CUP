-- 0013 · v33 · E-2：反馈回复的「已读」水位
-- last_seen_at 提交人读过这条运营回复的时间（v33 · E-2）：
--   用户在反馈页点「标记已读」时，把名下反馈的全部 staff 回复刷成当前时间；
--   未读数 = staff 回复里 last_seen_at IS NULL 或 last_seen_at < created_at 的条数。
-- 可空：历史回复与之后的新回复默认 NULL（= 未读），标记动作只写不删。
-- 只对 author_type = 'staff' 的回复有意义，用户自己的补充不参与未读统计。
-- AutoMigrate 也会加这一列（model.FeedbackReply 在 db.Migrate 清单里）；
-- 这条 SQL 给生产手工迁移用，与 0008-0012 同一套口径。

ALTER TABLE feedback_replies
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
-- 现有赛事默认关闭。保留自动通过来源和人工退回复核标记。
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS metal_exemption_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS metal_auto_approved boolean NOT NULL DEFAULT false;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS manual_review_required boolean NOT NULL DEFAULT false;

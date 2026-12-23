-- 仅对管理员明确启用的 EVO 常规系列赛放行，复制赛事不继承开关。
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS green_exemption_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS green_auto_approved boolean NOT NULL DEFAULT false;

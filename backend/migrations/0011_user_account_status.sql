-- 0011 · 账号状态三件套（v33 · C9，2026-12-13）
--
-- 说明：
--   1) 三列由 gorm.AutoMigrate 按 model.User 标签自动创建；本文件给不跑
--      AutoMigrate 的生产环境手工执行，幂等可重复。
--   2) status 默认 'active'：既有账号全部视为正常，不需要回填。
--   3) suspended 的账号在 Authenticate（每请求读库）里被 403 account_suspended
--      拦下；恢复走 POST /api/admin/users/:id/resume 清 suspended_at。

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);

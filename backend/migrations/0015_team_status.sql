-- 0015 · 战队状态两件套（停用 / 恢复）
--
-- 说明：
--   1) 两列由 gorm.AutoMigrate 按 model.Team 标签自动创建；本文件给不跑
--      AutoMigrate 的生产环境手工执行，幂等可重复。
--   2) status 默认 'active'：既有战队全部视为正常，不需要回填。
--   3) 停用冻结的是「对外动作」：入队申请 / 邀请码入队 / 邀请 / 审批通过
--      一律 409「战队已停用」；后台管理（代建 / 改资料 / 删队 / 停用恢复）
--      不受限。恢复走 POST /api/admin/teams/:id/resume 清 suspended_at。

ALTER TABLE teams ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'active';
ALTER TABLE teams ADD COLUMN IF NOT EXISTS suspended_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_teams_status ON teams (status);
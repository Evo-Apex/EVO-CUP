-- 0014 · 管理员个人权限覆盖：user_permissions（2026-12-13）
--
-- 说明：
--   1) 本表由 gorm.AutoMigrate 按 model.UserPermission 标签自动创建
--      （UserPermission 已进 db.Migrate 清单）；本文件给不跑 AutoMigrate
--      的生产环境手工执行，幂等可重复，与 0008-0013 同一套口径。
--   2) 复合主键 (user_id, permission) = 一人一键一行：某人在角色生效列
--      之上单独开 / 关几格就写几行，只存「被个人改过的格」，
--      与 role_permissions 只存覆盖格是同一个取舍。
--   3) ON DELETE CASCADE：删用户时个人覆盖随行消失 —— 留着孤儿行的话，
--      将来重建同 id 账号时旧覆盖会悄悄复活（角色覆盖随角色一起删同理）。
--      这条外键是 AutoMigrate 建不出来的，只有本文件给到。
--   4) allowed 默认 false：「显式关掉」也是一种覆盖（角色列是 true、
--      这个人被单独关成 false），差集语义见 service.userPermissionDiff。

CREATE TABLE IF NOT EXISTS user_permissions (
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission varchar(64) NOT NULL,
  allowed    boolean     NOT NULL DEFAULT false,
  updated_at timestamptz,
  PRIMARY KEY (user_id, permission)
);
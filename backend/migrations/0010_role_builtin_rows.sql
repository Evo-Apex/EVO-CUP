-- 0010 · 角色后台化：roles 墓碑列 + 内置五角色种子（v33 · C6，2026-12-13）
--
-- 说明：
--   1) deleted_at 列由 gorm.AutoMigrate 按 RoleDefinition.DeletedAt 标签自动创建；
--      本文件给不跑 AutoMigrate 的生产环境手工执行，幂等可重复。
--   2) 种子与 service.EnsureBuiltinRoleRows 同语义：ON CONFLICT (key) DO NOTHING ——
--      活行已存在（后台改过名称/继承/说明）或墓碑行存在（运营刻意归档）都不覆盖。
--   3) 墓碑语义：内置角色被 DELETE 时写 deleted_at 而不是物理删，
--      否则下一次启动补种会把行填回来；自建角色仍是物理删（key 可复用）。
--   4) label/base/description 与 model.Role.Label()、builtinRoleDescriptions 一致。

ALTER TABLE roles ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

INSERT INTO roles (key, label, base, description, builtin, created_at) VALUES
  ('admin', '超级管理员', 'admin',
   '内置超级管理员：全站全部能力，可改用户角色、删用户与恢复备份。', true, NOW()),
  ('maintainer', '管理维护员', 'maintainer',
   '内置管理维护员：维护赛事、报名、资讯、战队与用户资料，不能改权限 / 备份 / 站点设置。', true, NOW()),
  ('organizer', '主播/爱好者', 'organizer',
   '内置主播 / 爱好者：创建与维护自己提交的赛事，并查看站点分析。', true, NOW()),
  ('captain', '战队队长', 'captain',
   '内置战队队长：身份标记，队伍实权仍由 team.captain_id 决定。', true, NOW()),
  ('player', '普通玩家', 'player',
   '内置普通玩家：站内公共读写，没有任何后台能力。', true, NOW())
ON CONFLICT (key) DO NOTHING;

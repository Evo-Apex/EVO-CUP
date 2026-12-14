package model

import "time"

// UserPermission 是「按管理员个人」的权限覆盖：在角色生效列之上，
// 给某个人单独开 / 关几格（v33 个人覆盖）。
//
// 为什么需要它（而不是继续只有角色矩阵）：权限的设置入口从「按角色」
// 细化到「按人」—— 维护员有 users.manage 就能进 admins 页，但「能打开
// 某个人的权限抽屉改几格」也应该是 permissions.manage 说了算。
// 角色列给基线，个人覆盖行做微调，两者叠出 effective（见
// service/user_permissions.go 的 PermissionsForUser）。
//
// 形状与 RolePermission 同构：复合主键 (user_id, permission) = 一人一键一行，
// 只存「被个人改过的格」，不存全矩阵 —— 与 role_permissions 只存覆盖格
// 是同一个取舍（升级新增权限键时不会出现「旧库缺一行」）。
//
// 表级删除策略：user_id REFERENCES users(id) ON DELETE CASCADE ——
// 删用户时个人覆盖随行消失，否则将来重建同 id 账号时旧覆盖会悄悄复活
// （与角色覆盖随角色一起删同理）。这条外键写在 migration / AutoMigrate 的
// 表级 DDL 上（见 migrations/0014_user_permissions.sql），GORM 标签只声明
// 主键与列宽：复合主键里的 user_id 不适合再挂关联字段 + constraint 标签。
type UserPermission struct {
	UserID     string    `gorm:"type:uuid;primaryKey" json:"userId"`
	Permission string    `gorm:"size:64;primaryKey" json:"permission"`
	Allowed    bool      `gorm:"not null;default:false" json:"allowed"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// 表名固定为 user_permissions：GORM 复数命名本来就是它，显式写出来
// 与 0014 migration 的 CREATE TABLE 对得上（models.go 末尾的 TableName 区
// 只收「默认复数会漂移」的表，这张不漂移，就近放在模型旁边）。

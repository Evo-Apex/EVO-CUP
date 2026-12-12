package service

import "testing"

// TestNavPermissionKeysExistInCatalog 是 v33 · C1 的结构级回归：
// 后台导航（frontend/src/admin/AdminApp.tsx 的 NAV_GROUPS）改成按细粒度权限键
// 逐项判定后，每一个键都必须是后端 permissionCatalog 里的真键 ——
// 前端拼错一个字母，效果不是报错，而是那一格对所有人**静默消失**
// （「撤销 applications.review 后办赛申请页还在」这一类 bug 的镜像形态：
// 键写错的页谁看得见都说不出为什么）。
//
// 下面的清单与 AdminApp.tsx 的 perms/perm 数组一一对应；
// 前端新增导航键时在这里同步补一行，让「键是否存在」在 CI 就拦住。
func TestNavPermissionKeysExistInCatalog(t *testing.T) {
	navKeys := []string{
		// 数组键（/admin 导航逐项判定）
		"tournaments.create",
		"tournaments.update",
		"tournaments.delete",
		"registrations.manage",
		"tournaments.manage",
		"applications.review",
		"news.publish",
		"news.manage",
		"teams.members",
		"teams.manage",
		"chat.delete",
		"chat.manage",
		"users.manage",
		"users.password",
		"feedback.read",
		"feedback.manage",
		"appeals.read",
		"appeals.review",
		"appeals.manage",
		// 单键（站点治理区）
		"analytics.read",
		"audit.read",
		"backup.read",
		"permissions.manage",
		"settings.manage",
	}
	for _, key := range navKeys {
		if _, ok := permissionIndex[key]; !ok {
			t.Fatalf("导航键 %q 不在 permissionCatalog：前端会对所有人静默隐藏该入口", key)
		}
	}

	// 反向守卫：每个别名的旧键与它展开的细分键都必须在目录里。
	// 别名展开只在目录里有目录项时才有意义 —— 缺一项，矩阵页就画不出这一格。
	for _, alias := range permissionAliases {
		if _, ok := permissionIndex[alias.Legacy]; !ok {
			t.Fatalf("别名旧键 %q 缺目录项", alias.Legacy)
		}
		for _, granular := range alias.Granular {
			if _, ok := permissionIndex[granular]; !ok {
				t.Fatalf("别名 %q 的细分键 %q 缺目录项", alias.Legacy, granular)
			}
		}
	}
}

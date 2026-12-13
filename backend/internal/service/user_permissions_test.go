package service

import (
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这一组测试与 permission_test.go 同款：只吃「默认矩阵 + 纯函数 + &Service{}」，
// 不接 Postgres —— 个人覆盖的判定逻辑（差集、短路、闸门文案）与数据库无关；
// 真接一个库只会把毫秒级回归变成分钟级集成测试。
// 覆盖行落库 / 删除的正确性由 userPermissionDiff 的差集语义钉住，
// 写路径本身（事务 / upsert）与 role_admin_test 的角色覆盖同款结构。

func userPermTestUser(role model.Role) *model.User {
	return &model.User{ID: "u-" + string(role), Username: string(role), Role: role}
}

// TestUserPermissionDiff 钉住差集的四象限 + 两条忽略规则。
// 基准是角色生效列（rolePerms），不是内置默认 —— 这是与 rolePermissionDiff
// 唯一的语义差别，测试里用「角色列已经改过的格」来钉死这一点。
func TestUserPermissionDiff(t *testing.T) {
	rolePerms := defaultPermissionsForRole(string(model.RoleMaintainer))
	// 角色列被人动过：users.password 在维护员默认里是 true，
	// 这里改成 false，用它验证「基准是角色生效列而不是内置默认」。
	rolePerms[PermUsersPassword] = false
	rolePerms[PermAnalyticsRead] = true
	// news.manage 在维护员默认里是 true，压成 false 造一个「两边都 false」的相等格。
	rolePerms[PermNewsManage] = false

	target := map[string]bool{
		PermUsersPassword: true,  // 角色列 false、目标 true → upsert true（个人开一格）
		PermTeamsMembers:  true,  // 角色列 true、目标 true → 相等 → deletes（回跟随）
		PermFeedbackRead:  false, // 角色列 true、目标 false → upsert false（个人关一格）
		PermNewsManage:    false, // 角色列 false、目标 false → 相等 → deletes
		"legacy.dead":     true,  // 目录外键 → 忽略（两边都不进）
		PermUsersManage:   true,  // 目标里给了但值相等……见下：true==true → deletes
	}
	rolePerms[PermUsersManage] = true

	upserts, deletes := userPermissionDiff(rolePerms, target)

	// 开 / 关各一格：进 upserts，值就是目标布尔。
	if allowed, ok := upserts[PermUsersPassword]; !ok || !allowed {
		t.Fatalf("角色列 false → 目标 true 应 upsert true，got ok=%v allowed=%v", ok, allowed)
	}
	if allowed, ok := upserts[PermFeedbackRead]; !ok || allowed {
		t.Fatalf("角色列 true → 目标 false 应 upsert false，got ok=%v allowed=%v", ok, allowed)
	}
	if len(upserts) != 2 {
		t.Fatalf("upserts 应恰好 2 格（开 1 关 1），got %d：%v", len(upserts), upserts)
	}

	// 相等的格进 deletes（有覆盖行就删、没有就命中 0 行 —— 幂等靠这条）。
	deleted := make(map[string]bool, len(deletes))
	for _, key := range deletes {
		deleted[key] = true
	}
	for _, key := range []string{PermTeamsMembers, PermNewsManage, PermUsersManage} {
		if !deleted[key] {
			t.Fatalf("目标 == 角色列的 %s 应进 deletes", key)
		}
		if upserts[key] {
			t.Fatalf("相等的 %s 不该同时出现在 upserts", key)
		}
	}

	// 目录外键：不进 upserts、也不进 deletes（永远清不掉 / 永远查不到的脏行）。
	if deleted["legacy.dead"] {
		t.Fatal("目录外键不该进 deletes")
	}
	if _, ok := upserts["legacy.dead"]; ok {
		t.Fatal("目录外键不该进 upserts")
	}

	// 目标里没给的键不碰（「这次没动它」≠「回到角色列」）。
	// 用独立变量：下面幂等断言还要拿第一轮的 deletes 对长度。
	emptyUpserts, emptyDeletes := userPermissionDiff(rolePerms, map[string]bool{})
	if len(emptyUpserts) != 0 || len(emptyDeletes) != 0 {
		t.Fatalf("空目标不该产生任何写删，got upserts=%v deletes=%v", emptyUpserts, emptyDeletes)
	}

	// 幂等：同一份目标跑两次，结果一致（第二次的 deletes 与第一次相同）。
	_, deletes2 := userPermissionDiff(rolePerms, target)
	if len(deletes2) != len(deletes) {
		t.Fatalf("幂等失败：两次 deletes 长度 %d vs %d", len(deletes), len(deletes2))
	}
}

// TestPermissionsForUser 验证不接数据库时的读取路径：
// nil 用户、超管短路、非超管只回角色列（s.DB==nil 跳过覆盖查询）。
func TestPermissionsForUser(t *testing.T) {
	svc := &Service{}

	// nil 用户 → 按空角色查：完整形状（目录 + 页面键）+ 权限全 false，不炸。
	anonymous := svc.PermissionsForUser(nil)
	if len(anonymous) != len(permissionCatalog)+len(pageAccessDefs) {
		t.Fatalf("nil 用户也应是完整矩阵，got %d 格", len(anonymous))
	}
	for key, allowed := range anonymous {
		if allowed && !isPageAccessKey(key) {
			t.Fatalf("nil 用户不该有任何权限，got %s", key)
		}
	}

	// 超管：全 true（不查库 —— 没有库也不炸，就是短路的证明）。
	admin := svc.PermissionsForUser(userPermTestUser(model.RoleAdmin))
	if !admin[PermBackupRestore] || !admin[PermPermissionsManage] {
		t.Fatal("admin 应拥有全部权限（含备份恢复 / 权限管理）")
	}

	// 维护员：没有库 → 只回角色生效列（跳过覆盖查询的纯逻辑路径）。
	maintainer := svc.PermissionsForUser(userPermTestUser(model.RoleMaintainer))
	if !maintainer[PermUsersManage] || maintainer[PermBackupRead] {
		t.Fatal("maintainer 无覆盖时应等于角色列：有 users.manage、无 backup.read")
	}

	// 返回的 map 被原地改不能污染下一次判定：PermissionsForRole 给的是
	// 缓存副本 / 新默认矩阵，这里钉住「叠覆盖前拿到的就是副本」。
	maintainer[PermBackupRead] = true
	if svc.PermissionsForUser(userPermTestUser(model.RoleMaintainer))[PermBackupRead] {
		t.Fatal("PermissionsForUser 的返回被写脏了角色层缓存")
	}
}

// TestPermissionKeysForUser 钉住 GET /api/me/permissions 的数据形状。
func TestPermissionKeysForUser(t *testing.T) {
	svc := &Service{}

	// 普通玩家回空数组（不是 nil）：JSON 里必须是 []。
	// 页面键只对有权限键的人发——玩家拿到 page.* 是噪声，还会被
	// AdminApp 的「权限非空」staffGate 误当成 staff。
	if keys := svc.PermissionKeysForUser(nil); keys == nil || len(keys) != 0 {
		t.Fatalf("nil 用户应回空数组，got %#v", keys)
	}
	if keys := svc.PermissionKeysForUser(userPermTestUser(model.RolePlayer)); keys == nil || len(keys) != 0 {
		t.Fatalf("player 应回空数组，got %#v", keys)
	}

	// 超管拥有全部键 + 全部页面键，顺序跟着目录、页面键垫底。
	admin := svc.PermissionKeysForUser(userPermTestUser(model.RoleAdmin))
	if len(admin) != len(permissionCatalog)+len(pageAccessDefs) {
		t.Fatalf("admin 应拥有全部 %d+%d 个键，got %d", len(permissionCatalog), len(pageAccessDefs), len(admin))
	}
	for i, info := range permissionCatalog {
		if admin[i] != info.Key {
			t.Fatalf("第 %d 个键应为 %s，got %s", i, info.Key, admin[i])
		}
	}
	for i, def := range pageAccessDefs {
		if admin[len(permissionCatalog)+i] != def.Key {
			t.Fatalf("页面键第 %d 个应为 %s，got %s", i, def.Key, admin[len(permissionCatalog)+i])
		}
	}
}

// TestRequirePermissionForUser 钉住 user 感知闸门的对外口径：
// 与 RequirePermission 完全对齐 —— nil 401、超管短路、其余 403「没有该操作权限」。
func TestRequirePermissionForUser(t *testing.T) {
	svc := &Service{}

	// nil 用户 → 401（与 RequirePermission 的空角色口径一致）。
	err := svc.RequirePermissionForUser(nil, PermBackupRead)
	if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("nil 用户应回 401，got %d：%s", appErr.Status, appErr.Message)
	}

	// 超管短路：不接库也不炸（短路发生在任何数据库访问之前）。
	if err := svc.RequirePermissionForUser(userPermTestUser(model.RoleAdmin), PermBackupRestore); err != nil {
		t.Fatalf("admin 应放行备份恢复：%v", err)
	}

	// 维护员：角色列有的放行、没有的 403，文案与 RequirePermission 对齐。
	maintainer := userPermTestUser(model.RoleMaintainer)
	if err := svc.RequirePermissionForUser(maintainer, PermUsersManage); err != nil {
		t.Fatalf("maintainer 应放行 users.manage：%v", err)
	}
	err = svc.RequirePermissionForUser(maintainer, PermBackupRead)
	appErr := mustAppError(t, err)
	if appErr.Status != http.StatusForbidden {
		t.Fatalf("maintainer 下载备份应回 403，got %d", appErr.Status)
	}
	if appErr.Message != "没有该操作权限" {
		t.Fatalf("403 文案应与 RequirePermission 一致，got %q", appErr.Message)
	}

	// 空键：403 而不是「不限制」。
	if err := svc.RequirePermissionForUser(maintainer, "  "); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
			t.Fatalf("空白权限键应回 403，got %d", appErr.Status)
		}
	} else {
		t.Fatal("空白权限键不该通过")
	}
}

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

package service

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这一组测试只吃「默认矩阵 + 纯函数」，不接 Postgres：
// 权限矩阵的正确性（哪一格是 true、覆盖怎么合并、非法输入怎么拒绝）
// 与数据库无关；真接一个库只会把一条毫秒级回归变成分钟级集成测试。

// permissionTestService 造一个不接数据库的 Service：
// 默认矩阵、闸门、参数校验都在「碰数据库之前」完成，正好可以这样测。
func permissionTestService() *Service { return &Service{} }

// mustAppError 断言 err 是带中文 message 的业务错误，并返回它。
func mustAppError(t *testing.T, err error) *AppError {
	t.Helper()
	if err == nil {
		t.Fatal("expected a business error, got nil")
	}
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError, got %T: %v", err, err)
	}
	if appErr.Message == "" {
		t.Fatalf("业务错误必须带人话 message：%+v", appErr)
	}
	return appErr
}

// TestPermissionCatalogShape 钉住目录本身的形状：
// 键唯一、非空、带中文名与分组，且顺序就是后台权限页的展示顺序。
func TestPermissionCatalogShape(t *testing.T) {
	catalog := PermissionCatalog()
	if len(catalog) == 0 {
		t.Fatal("权限目录不能为空")
	}
	seen := make(map[string]bool, len(catalog))
	for _, info := range catalog {
		if info.Key == "" || info.Label == "" || info.Group == "" {
			t.Fatalf("目录项缺少 key / label / group：%+v", info)
		}
		if seen[info.Key] {
			t.Fatalf("权限键重复：%s", info.Key)
		}
		seen[info.Key] = true
		// 键一律是 "资源.动作" 的小写扁平串：前端按 key 查表、审计按 key 筛选。
		if info.Key != strings.ToLower(info.Key) || !strings.Contains(info.Key, ".") {
			t.Fatalf("权限键必须是小写「资源.动作」：%q", info.Key)
		}
	}

	// 15 个常量必须一个不少地登记在目录里：漏一个 → 前端权限页少一行、闸门永远 403。
	keys := []string{
		PermBackupRead, PermBackupRestore, PermAuditRead, PermAuditExport,
		PermFeedbackManage, PermAppealsManage, PermUsersManage, PermTeamsManage,
		PermTournamentsManage, PermNewsManage, PermChatManage, PermAnalyticsRead,
		PermThemeManage, PermSettingsManage, PermPermissionsManage,
	}
	for _, key := range keys {
		if !seen[key] {
			t.Fatalf("权限键 %s 没登记进目录", key)
		}
	}
	if len(seen) != len(keys) {
		t.Fatalf("目录里有未登记进常量的键：%d vs %d", len(seen), len(keys))
	}

	// theme.manage 的中文名与分组是前端权限页的展示契约，不能写错。
	theme, ok := permissionIndex[PermThemeManage]
	if !ok {
		t.Fatal("theme.manage 没登记进目录")
	}
	if theme.Label != "域名与主题" || theme.Group != permissionGroupSite {
		t.Fatalf("theme.manage 的 label / group 不对：%+v", theme)
	}

	// 返回的是副本：调用方改目录不能污染下一次读（handler 会把它序列化出去）。
	catalog[0].Label = "被改了"
	if PermissionCatalog()[0].Label == "被改了" {
		t.Fatal("PermissionCatalog 必须返回副本")
	}
}

// TestDefaultRolePermissions 钉住产品口径的默认矩阵。
func TestDefaultRolePermissions(t *testing.T) {
	defaults := DefaultRolePermissions()
	if len(defaults) != len(model.Roles()) {
		t.Fatalf("默认矩阵应覆盖 5 个角色，got %d", len(defaults))
	}

	allCatalogKeys := make([]string, 0, len(permissionCatalog))
	for _, info := range permissionCatalog {
		allCatalogKeys = append(allCatalogKeys, info.Key)
	}

	cases := []struct {
		role  string
		trueK []string
	}{
		{role: string(model.RoleAdmin), trueK: allCatalogKeys},
		{role: string(model.RoleMaintainer), trueK: []string{
			PermUsersManage, PermTeamsManage, PermTournamentsManage, PermNewsManage,
			PermChatManage, PermAnalyticsRead, PermFeedbackManage, PermAppealsManage,
			PermAuditRead,
		}},
		{role: string(model.RoleOrganizer), trueK: []string{PermTournamentsManage, PermAnalyticsRead}},
		{role: string(model.RoleCaptain)},
		{role: string(model.RolePlayer)},
	}
	for _, tc := range cases {
		want := make(map[string]bool, len(tc.trueK))
		for _, key := range tc.trueK {
			want[key] = true
		}
		cells, ok := defaults[tc.role]
		if !ok {
			t.Fatalf("默认矩阵缺少角色 %s", tc.role)
		}
		// 完整矩阵：每个 catalog 键都有一格（哪怕是 false）。
		if len(cells) != len(permissionCatalog) {
			t.Fatalf("角色 %s 的矩阵应有 %d 格，got %d", tc.role, len(permissionCatalog), len(cells))
		}
		for _, info := range permissionCatalog {
			if cells[info.Key] != want[info.Key] {
				t.Fatalf("角色 %s 的 %s：want %v, got %v",
					tc.role, info.Key, want[info.Key], cells[info.Key])
			}
		}
	}

	// 四条最容易写错的边界，单独再钉一次。
	maintainer := defaults[string(model.RoleMaintainer)]
	if maintainer[PermBackupRead] || maintainer[PermBackupRestore] {
		t.Fatal("maintainer 默认不该有备份下载 / 恢复")
	}
	if maintainer[PermAuditExport] {
		t.Fatal("maintainer 默认不该能导出审计")
	}
	if maintainer[PermSettingsManage] || maintainer[PermPermissionsManage] {
		t.Fatal("maintainer 默认不该能改站点设置 / 权限矩阵")
	}
	// 域名与皮肤是外观权限：maintainer 默认没有，admin 必须有。
	if maintainer[PermThemeManage] {
		t.Fatal("maintainer 默认不该能改域名与主题")
	}
	if !maintainer[PermAuditRead] {
		t.Fatal("maintainer 默认要能看审计")
	}
	if defaults[string(model.RoleOrganizer)][PermUsersManage] {
		t.Fatal("organizer 不该拿到用户管理")
	}
	if defaults[string(model.RoleOrganizer)][PermThemeManage] {
		t.Fatal("organizer 不该拿到域名与主题")
	}

	// 默认仅 admin：theme.manage 不在任何非 admin 的默认矩阵里。
	for _, role := range []string{
		string(model.RoleMaintainer), string(model.RoleOrganizer),
		string(model.RoleCaptain), string(model.RolePlayer),
	} {
		if defaults[role][PermThemeManage] {
			t.Fatalf("角色 %s 默认不该有 theme.manage", role)
		}
	}

	// 未知角色不在默认矩阵里：调用方按角色查表时应该自己回落到「全部 false」。
	if _, ok := defaults["root"]; ok {
		t.Fatal("默认矩阵不该包含非法角色")
	}
}

// TestPermissionsForRoleWithoutDB 验证不接数据库时的读取路径：
// 角色归一、完整矩阵形状、返回副本、未知角色全部 false。
func TestPermissionsForRoleWithoutDB(t *testing.T) {
	svc := permissionTestService()

	player := svc.PermissionsForRole("player")
	if len(player) != len(permissionCatalog) {
		t.Fatalf("player 的矩阵应有 %d 格，got %d", len(permissionCatalog), len(player))
	}
	for key, allowed := range player {
		if allowed {
			t.Fatalf("player 不该有任何权限，got %s", key)
		}
	}

	// " Admin " 要能归一：内部脚本 / 手写 curl 传大写不该得到「全部 false」。
	admin := svc.PermissionsForRole(" Admin ")
	if !admin[PermBackupRestore] {
		t.Fatal("admin（大小写 / 空白归一后）应有备份恢复")
	}

	// 返回的是副本：调用方原地改不能污染下一次判定（缓存 / 默认值都必须是干净的）。
	admin[PermBackupRestore] = false
	if !svc.HasPermission("admin", PermBackupRestore) {
		t.Fatal("PermissionsForRole 返回的 map 被调用方改掉了默认矩阵")
	}

	// 未知角色：完整形状 + 全部 false，HasPermission 自然查不到任何 true。
	unknown := svc.PermissionsForRole("root")
	if len(unknown) != len(permissionCatalog) {
		t.Fatalf("未知角色也应是完整矩阵，got %d 格", len(unknown))
	}
	if unknown[PermBackupRead] {
		t.Fatal("未知角色不该有任何权限")
	}

	// 空角色（未登录）与空键一律拒绝，绝不能把「没传参数」当成「不限制」。
	if svc.HasPermission("", PermBackupRead) {
		t.Fatal("未登录（空角色）不该有权限")
	}
	if svc.HasPermission("admin", "") {
		t.Fatal("空权限键必须判 false")
	}
	if svc.HasPermission("admin", "  ") {
		t.Fatal("空白权限键必须判 false")
	}
}

// TestApplyRoleOverrides 验证「默认 + 覆盖」的合并规则。
func TestApplyRoleOverrides(t *testing.T) {
	base := defaultPermissionsForRole(string(model.RolePlayer))
	applyRoleOverrides(base, []model.RolePermission{
		{Role: "player", Permission: PermUsersManage, Allowed: true},
		{Role: "player", Permission: "legacy.dead", Allowed: true},
		{Role: "player", Permission: " " + PermNewsManage + " ", Allowed: true},
	})
	if !base[PermUsersManage] {
		t.Fatal("覆盖 true 应该给 player 打开用户管理")
	}
	if _, ok := base["legacy.dead"]; ok {
		t.Fatal("目录外的键不该被合并进矩阵（否则脏 key 会永远留在 map 里）")
	}
	if !base[PermNewsManage] {
		t.Fatal("覆盖的键应先去空白再匹配目录")
	}

	// 覆盖可以「收掉」默认的 true：矩阵是默认 + 覆盖，不是只加不减。
	admin := defaultPermissionsForRole(string(model.RoleAdmin))
	applyRoleOverrides(admin, []model.RolePermission{
		{Role: "admin", Permission: PermBackupRestore, Allowed: false},
	})
	if admin[PermBackupRestore] {
		t.Fatal("覆盖 false 应该收掉 admin 的备份恢复")
	}
	// 其余格子不能受影响：改一格不等于清空整行。
	if !admin[PermBackupRead] {
		t.Fatal("覆盖一格不该影响同一角色的其它权限")
	}
}

// TestSetRolePermissionValidation 钉住「权限闸门 → 参数校验 → 数据库」的顺序。
func TestSetRolePermissionValidation(t *testing.T) {
	svc := permissionTestService()

	// 普通玩家没有 permissions.manage：先回 403，连参数都不必看。
	err := svc.SetRolePermission(
		&model.User{ID: "u1", Role: model.RolePlayer}, "player", PermUsersManage, true)
	if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("player 改权限应回 403，got %d：%s", appErr.Status, appErr.Message)
	}

	admin := &model.User{ID: "u2", Role: model.RoleAdmin}

	// 角色不合法：400，而不是写进一行永远不生效的 role=root。
	if err := svc.SetRolePermission(admin, "root", PermUsersManage, true); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("非法角色应回 400，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("非法角色不该通过")
	}

	// 键不在目录：400（写进库只会是一条永远不生效的脏行）。
	if err := svc.SetRolePermission(admin, "maintainer", "backup.readd", true); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("非法权限键应回 400，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("非法权限键不该通过")
	}

	// 空键：400。
	if err := svc.SetRolePermission(admin, "maintainer", "  ", true); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("空权限键应回 400，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("空权限键不该通过")
	}

	// 合法参数 + 没接数据库：503（而不是 nil pointer panic）。
	err = svc.SetRolePermission(admin, " MAINTAINER ", PermBackupRead, true)
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
	}

	// 未登录：401。
	if err := svc.SetRolePermission(nil, "maintainer", PermBackupRead, true); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
			t.Fatalf("未登录应回 401，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("未登录不该通过")
	}
}

// TestRequirePermission 钉住闸门的对外口径：403「没有该操作权限」。
func TestRequirePermission(t *testing.T) {
	svc := permissionTestService()

	if err := svc.RequirePermission("admin", PermBackupRestore); err != nil {
		t.Fatalf("admin 应放行备份恢复：%v", err)
	}
	if err := svc.RequirePermission("maintainer", PermAuditRead); err != nil {
		t.Fatalf("maintainer 应放行审计查看：%v", err)
	}

	err := svc.RequirePermission("player", PermBackupRead)
	appErr := mustAppError(t, err)
	if appErr.Status != http.StatusForbidden {
		t.Fatalf("player 下载备份应回 403，got %d", appErr.Status)
	}
	if appErr.Message != "没有该操作权限" {
		t.Fatalf("403 文案应固定为「没有该操作权限」，got %q", appErr.Message)
	}

	err = svc.RequirePermission("", PermBackupRead)
	if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("空角色应回 401，got %d", appErr.Status)
	}
}

// TestPermissionKeysForRole 钉住 GET /api/me/permissions 的数据形状。
func TestPermissionKeysForRole(t *testing.T) {
	svc := permissionTestService()

	// 普通玩家回空数组（不是 nil）：JSON 里必须是 []，前端才能直接遍历。
	if keys := svc.PermissionKeysForRole("player"); keys == nil || len(keys) != 0 {
		t.Fatalf("player 应回空数组，got %#v", keys)
	}
	if keys := svc.PermissionKeysForRole("root"); keys == nil || len(keys) != 0 {
		t.Fatalf("未知角色应回空数组，got %#v", keys)
	}

	admin := svc.PermissionKeysForRole("admin")
	if len(admin) != len(permissionCatalog) {
		t.Fatalf("admin 应拥有全部 %d 个键，got %d", len(permissionCatalog), len(admin))
	}
	// 顺序跟着目录：前端按能力表渲染，顺序一致才能对齐。
	for i, info := range permissionCatalog {
		if admin[i] != info.Key {
			t.Fatalf("第 %d 个键应为 %s，got %s", i, info.Key, admin[i])
		}
	}

	organizer := svc.PermissionKeysForRole("organizer")
	if len(organizer) != 2 {
		t.Fatalf("organizer 应只有 2 个键，got %v", organizer)
	}
	if organizer[0] != PermTournamentsManage {
		t.Fatalf("organizer 的第一个键应为 %s，got %s", PermTournamentsManage, organizer[0])
	}
}

// TestPermissionMatrixShape 验证矩阵页的 5×14 完整形状与一致性。
func TestPermissionMatrixShape(t *testing.T) {
	svc := permissionTestService()
	matrix := svc.PermissionMatrix()

	if len(matrix) != len(model.Roles()) {
		t.Fatalf("矩阵应覆盖 %d 个角色，got %d", len(model.Roles()), len(matrix))
	}
	for _, role := range model.Roles() {
		cells, ok := matrix[string(role)]
		if !ok {
			t.Fatalf("矩阵缺少角色 %s", role)
		}
		if len(cells) != len(permissionCatalog) {
			t.Fatalf("角色 %s 应有 %d 格，got %d", role, len(permissionCatalog), len(cells))
		}
	}

	// 矩阵与单角色读取必须一致：一边 true、一边 false 就是两条路径各读一套默认值。
	if !matrix["admin"][PermSettingsManage] || !matrix["admin"][PermThemeManage] {
		t.Fatal("admin 在矩阵里应有站点设置与域名主题")
	}
	if matrix["maintainer"][PermSettingsManage] || matrix["maintainer"][PermThemeManage] {
		t.Fatal("maintainer 在矩阵里不该有站点设置 / 域名主题")
	}
	if matrix["player"][PermUsersManage] {
		t.Fatal("player 在矩阵里不该有用户管理")
	}
}

// TestBulkManagePermission 钉住「批量删除资源 → 权限键」的映射。
func TestBulkManagePermission(t *testing.T) {
	cases := []struct {
		resource string
		want     string
		ok       bool
	}{
		{"users", PermUsersManage, true},
		{"user", PermUsersManage, true},
		{"用户", PermUsersManage, true},
		{"teams", PermTeamsManage, true},
		{"战队", PermTeamsManage, true},
		{"tournaments", PermTournamentsManage, true},
		{"registrations", PermTournamentsManage, true},
		{"news", PermNewsManage, true},
		{"资讯", PermNewsManage, true},
		{"feedback", PermFeedbackManage, true},
		// 判罚是「撤销」而不是「批量删除」，不该落进删除映射。
		{"penalties", "", false},
		{"", "", false},
		{"roles", "", false},
	}
	for _, tc := range cases {
		got, ok := BulkManagePermission(tc.resource)
		if ok != tc.ok || got != tc.want {
			t.Fatalf("BulkManagePermission(%q) = %q, %v；want %q, %v",
				tc.resource, got, ok, tc.want, tc.ok)
		}
	}
}

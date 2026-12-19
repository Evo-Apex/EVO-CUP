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
// 自建角色需要 roles 表，本文件只覆盖「没库时退回内置角色」这条分支，
// 角色 CRUD 的纯校验在 role_admin_test.go。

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

// catalogPermissionKeys 是目录里的全部权限键（顺序即权限页展示顺序）。
func catalogPermissionKeys() []string {
	keys := make([]string, 0, len(permissionCatalog))
	for _, info := range permissionCatalog {
		keys = append(keys, info.Key)
	}
	return keys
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

	// 33 个常量必须一个不少地登记在目录里：漏一个 → 前端权限页少一行、闸门永远 403。
	keys := []string{
		PermRegistrationsManage, PermUsersPassword,
		PermTournamentsCreate, PermTournamentsUpdate, PermTournamentsDelete,
		PermTeamsMembers, PermNewsPublish, PermFeedbackRead,
		PermAppealsRead, PermAppealsReview, PermRolesManage,
		PermBackupRead, PermBackupRestore, PermAuditRead, PermAuditExport,
		PermSettingsManage, PermPermissionsManage, PermThemeManage,
		PermAnalyticsRead, PermUsersManage, PermTeamsManage, PermTournamentsManage, PermEloManage,
		PermNewsManage, PermChatDelete, PermChatManage, PermFeedbackManage, PermAppealsManage,
		PermApplicationsReview, PermAnnouncementsManage,
		PermCaptainTournamentsCreate, PermCaptainTournamentsManage, PermCasualVotesManage,
	}
	for _, key := range keys {
		if !seen[key] {
			t.Fatalf("权限键 %s 没登记进目录", key)
		}
	}
	if len(seen) != len(keys) {
		t.Fatalf("目录里有未登记进常量的键：%d vs %d", len(seen), len(keys))
	}

	// 别名两端的键都必须在目录里：漏掉旧键会让线上覆盖变成「目录外的脏行」，
	// 漏掉新键会让展开写进一个查询不到的格子。
	for _, alias := range permissionAliases {
		if !seen[alias.Legacy] {
			t.Fatalf("别名旧键 %s 不在目录里", alias.Legacy)
		}
		for _, key := range alias.Granular {
			if !seen[key] {
				t.Fatalf("别名细分键 %s 不在目录里", key)
			}
		}
	}

	// settings.manage 的中文名与分组是前端权限页的展示契约，不能写错。
	settings, ok := permissionIndex[PermSettingsManage]
	if !ok {
		t.Fatal("settings.manage 没登记进目录")
	}
	if settings.Label != "站点设置" || settings.Group != permissionGroupSite {
		t.Fatalf("settings.manage 的 label / group 不对：%+v", settings)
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

	allCatalogKeys := catalogPermissionKeys()

	cases := []struct {
		role  string
		trueK []string
	}{
		{role: string(model.RoleAdmin), trueK: allCatalogKeys},
		{role: string(model.RoleMaintainer), trueK: []string{
			PermAuditRead, PermAnalyticsRead,
			PermFeedbackRead, PermFeedbackManage, PermAppealsRead, PermAppealsReview, PermAppealsManage,
			PermUsersPassword, PermUsersManage,
			PermTeamsMembers, PermTeamsManage,
			PermTournamentsCreate, PermTournamentsUpdate, PermTournamentsDelete, PermTournamentsManage,
			PermRegistrationsManage, PermEloManage, PermNewsPublish, PermNewsManage,
			PermAnnouncementsManage,
			PermChatDelete, PermChatManage, PermApplicationsReview,
			PermCasualVotesManage,
		}},
		{role: string(model.RoleOrganizer), trueK: []string{
			PermAnalyticsRead, PermTournamentsCreate, PermTournamentsUpdate, PermCasualVotesManage,
		}},
		{role: string(model.RoleCaptain), trueK: []string{
			PermCaptainTournamentsCreate, PermCaptainTournamentsManage, PermCasualVotesManage,
		}},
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

	// 最容易写错的边界，单独再钉一次：
	// maintainer 无备份 / 审计导出 / 设置 / 权限矩阵 / 角色管理。
	maintainer := defaults[string(model.RoleMaintainer)]
	for _, key := range []string{
		PermBackupRead, PermBackupRestore, PermAuditExport,
		PermSettingsManage, PermPermissionsManage, PermRolesManage,
	} {
		if maintainer[key] {
			t.Fatalf("maintainer 默认不该有 %s", key)
		}
	}
	if !maintainer[PermAuditRead] {
		t.Fatal("maintainer 默认要能看审计")
	}
	// 旧键是别名：维护员仍然要能批量删用户 / 删赛事（历史批量接口的闸门）。
	if !maintainer[PermUsersManage] || !maintainer[PermTournamentsManage] {
		t.Fatal("maintainer 默认应保留旧版粗粒度键（批量接口仍按它们判定）")
	}
	if defaults[string(model.RoleOrganizer)][PermTournamentsManage] {
		t.Fatal("organizer 不该拿到旧版 tournaments.manage（只给 create/update）")
	}
	if defaults[string(model.RoleOrganizer)][PermUsersManage] {
		t.Fatal("organizer 不该拿到用户管理")
	}
	if defaults[string(model.RoleOrganizer)][PermTournamentsDelete] {
		t.Fatal("organizer 不该拿到删除赛事")
	}
	if !defaults[string(model.RoleAdmin)][PermRolesManage] {
		t.Fatal("admin 默认要能建角色")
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
	if len(player) != len(permissionCatalog)+len(pageAccessDefs) {
		t.Fatalf("player 的矩阵应有 %d 格（目录 %d + 页面 %d），got %d",
			len(permissionCatalog)+len(pageAccessDefs), len(permissionCatalog), len(pageAccessDefs), len(player))
	}
	for key, allowed := range player {
		if allowed && !isPageAccessKey(key) {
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

	// 未知角色：完整形状（目录 + 页面键）+ 权限全 false，HasPermission 自然查不到任何 true。
	unknown := svc.PermissionsForRole("root")
	if len(unknown) != len(permissionCatalog)+len(pageAccessDefs) {
		t.Fatalf("未知角色也应是完整矩阵，got %d 格", len(unknown))
	}
	if unknown[PermBackupRead] {
		t.Fatal("未知角色不该有任何权限")
	}

	// 没有 roles 表时，自建角色的 key 也只回落全 false：
	// 不能把任意字符串当成「内置角色」而给出默认能力。
	custom := svc.PermissionsForRole("partner")
	if len(custom) != len(permissionCatalog)+len(pageAccessDefs) {
		t.Fatalf("未登记角色也应是完整矩阵，got %d 格", len(custom))
	}
	for key, allowed := range custom {
		if allowed && !isPageAccessKey(key) {
			t.Fatalf("未登记角色不该有任何权限，got %s", key)
		}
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

// TestPermissionAliases 钉住「旧键 → 细分键」的展开口径。
func TestPermissionAliases(t *testing.T) {
	// 旧键 = true 等于整族细分键打开：线上旧的 tournaments.manage 覆盖
	// 不能在升级后变成「目录里查不到、能力也没了」。
	legacy := defaultPermissionsForRole(string(model.RolePlayer))
	legacy[PermTournamentsManage] = true
	resolvePermissionAliases(legacy, nil)
	for _, key := range []string{
		PermTournamentsCreate, PermTournamentsUpdate, PermTournamentsDelete, PermRegistrationsManage,
	} {
		if !legacy[key] {
			t.Fatalf("旧键 tournaments.manage 应展开 %s", key)
		}
	}

	// 只读能力不能反向翻译成写权限：feedback.read 不展开成 feedback.manage。
	readOnly := defaultPermissionsForRole(string(model.RolePlayer))
	readOnly[PermFeedbackRead] = true
	resolvePermissionAliases(readOnly, nil)
	if readOnly[PermFeedbackManage] {
		t.Fatal("feedback.read 不该反向展开成 feedback.manage")
	}

	// 处置类旧键要同时给「看」与「复核」。
	appeals := defaultPermissionsForRole(string(model.RolePlayer))
	appeals[PermAppealsManage] = true
	resolvePermissionAliases(appeals, nil)
	if !appeals[PermAppealsRead] || !appeals[PermAppealsReview] {
		t.Fatal("appeals.manage 应同时展开查看与复核")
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
	// 旧键是别名：打开它也要把对应的细分键打开，否则升级后覆盖「看起来还在」但能力没了。
	if !base[PermUsersPassword] {
		t.Fatal("旧键 users.manage 应展开 users.password")
	}
	if !base[PermNewsPublish] {
		t.Fatal("旧键 news.manage 应展开 news.publish")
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
		t.Fatal("覆盖 false 应收掉 admin 的备份恢复")
	}
	// 其余格子不能受影响：改一格不等于清空整行。
	if !admin[PermBackupRead] {
		t.Fatal("覆盖一格不该影响同一角色的其它权限")
	}

	// 关旧键只关旧闸门，不回收已经给出的细分能力：
	// 要收能力请逐格关新键（否则「关掉别名」会变成一次隐式提权的反操作）。
	legacyOff := defaultPermissionsForRole(string(model.RoleAdmin))
	applyRoleOverrides(legacyOff, []model.RolePermission{
		{Role: "admin", Permission: PermTournamentsManage, Allowed: false},
	})
	if legacyOff[PermTournamentsManage] {
		t.Fatal("旧键显式 false 应保留 false")
	}
	if !legacyOff[PermTournamentsCreate] {
		t.Fatal("关旧键不该回收已经打开的细分能力")
	}

	// 自建角色把某一族细分键关掉后，旧闸门也要跟着关（这里是显式关新键）。
	partner := defaultPermissionsForRole(string(model.RoleMaintainer))
	applyRoleOverrides(partner, []model.RolePermission{
		{Role: "partner", Permission: PermTournamentsDelete, Allowed: false},
	})
	if partner[PermTournamentsDelete] {
		t.Fatal("覆盖 false 应关掉 tournaments.delete")
	}
	// 旧键是显式默认 true，不会因为关了一个细分键就自动变 false：
	// 旧闸门与细分键是两套口径，运营要关旧闸门需显式关旧键。
	if !partner[PermTournamentsManage] {
		t.Fatal("显式默认的旧键应保持 true")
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

	// 旧键（别名）也是合法 key：它仍然可以被写入，展开在读取时做。
	err = svc.SetRolePermission(admin, "maintainer", PermTournamentsManage, true)
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("旧键应通过校验后回 503，got %d：%s", appErr.Status, appErr.Message)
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
	if err := svc.RequirePermission("organizer", PermTournamentsCreate); err != nil {
		t.Fatalf("organizer 应放行创建赛事：%v", err)
	}
	// 细分的意义就在这里：organizer 能建/改，但不能删。
	if err := svc.RequirePermission("organizer", PermTournamentsDelete); err == nil {
		t.Fatal("organizer 不该放行删除赛事")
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

	// organizer 只有四个新键（按目录顺序：建赛 → 改赛 → 娱乐赛投票 → 分析）；
	// 旧版 tournaments.manage 不再自动派生 —— 细分后它只代表「整族全开」。
	organizer := svc.PermissionKeysForRole("organizer")
	wantOrganizer := []string{PermTournamentsCreate, PermTournamentsUpdate, PermCasualVotesManage, PermAnalyticsRead}
	if len(organizer) != len(wantOrganizer) {
		t.Fatalf("organizer 应只有 %d 个键，got %v", len(wantOrganizer), organizer)
	}
	for i := range wantOrganizer {
		if organizer[i] != wantOrganizer[i] {
			t.Fatalf("organizer 第 %d 个键应为 %s，got %s", i, wantOrganizer[i], organizer[i])
		}
	}

	// maintainer 有新细分键，也保留旧版批量接口的粗粒度键。
	maintainer := svc.PermissionKeysForRole("maintainer")
	set := make(map[string]bool, len(maintainer))
	for _, key := range maintainer {
		set[key] = true
	}
	if !set[PermUsersPassword] {
		t.Fatal("maintainer 应有 users.password")
	}
	if !set[PermUsersManage] {
		t.Fatal("maintainer 应保留 users.manage（批量删用户）")
	}
	if set[PermBackupRead] || set[PermRolesManage] {
		t.Fatal("maintainer 不该有备份 / 主题 / 角色管理")
	}
}

// TestPermissionMatrixShape 验证矩阵页的完整形状与一致性。
func TestPermissionMatrixShape(t *testing.T) {
	svc := permissionTestService()
	matrix := svc.PermissionMatrix()

	// 没有 roles 表时退回内置五角色：权限页宁可少几列，也不该 500。
	if len(matrix) != len(model.Roles()) {
		t.Fatalf("矩阵应覆盖 %d 个角色，got %d", len(model.Roles()), len(matrix))
	}
	for _, role := range model.Roles() {
		cells, ok := matrix[string(role)]
		if !ok {
			t.Fatalf("矩阵缺少角色 %s", role)
		}
		if len(cells) != len(permissionCatalog)+len(pageAccessDefs) {
			t.Fatalf("角色 %s 应有 %d 格（目录 %d + 页面 %d），got %d",
				role, len(permissionCatalog)+len(pageAccessDefs), len(permissionCatalog), len(pageAccessDefs), len(cells))
		}
	}

	// 矩阵与单角色读取必须一致：一边 true、一边 false 就是两条路径各读一套默认值。
	if !matrix["admin"][PermSettingsManage] {
		t.Fatal("admin 在矩阵里应有站点设置与域名主题")
	}
	if !matrix["admin"][PermRolesManage] {
		t.Fatal("admin 在矩阵里应有角色管理")
	}
	if matrix["maintainer"][PermSettingsManage] {
		t.Fatal("maintainer 在矩阵里不该有站点设置 / 域名主题")
	}
	if matrix["maintainer"][PermRolesManage] || matrix["maintainer"][PermPermissionsManage] {
		t.Fatal("maintainer 在矩阵里不该有角色 / 权限管理")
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

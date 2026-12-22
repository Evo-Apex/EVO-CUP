package service

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 自定义角色的纯逻辑测试：key / base / label 的校验、内置角色定义、
// 后台与组织者准入、以及「没接数据库时」的错误顺序。
//
// 为什么不起 Postgres：这些规则（能建什么 key、谁能进后台、内置角色不可删）
// 都在碰数据库之前判定；真正的 CRUD 落在 roles / users 两张表上，
// 用一条集成测试覆盖，比给每条规则都起一个库划算得多。

// roleTestAdmin 造一个拥有全部能力的超管。
func roleTestAdmin() *model.User {
	return &model.User{ID: "admin-1", Username: "root", Role: model.RoleAdmin}
}

func TestBuiltinRoleDefinitions(t *testing.T) {
	definitions := builtinRoleDefinitions()
	if len(definitions) != len(model.Roles()) {
		t.Fatalf("应有 %d 个内置角色，got %d", len(model.Roles()), len(definitions))
	}
	for i, role := range model.Roles() {
		definition := definitions[i]
		if definition.Key != string(role) {
			t.Fatalf("第 %d 个内置角色应为 %s，got %s", i, role, definition.Key)
		}
		if !definition.Builtin {
			t.Fatalf("内置角色 %s 的 Builtin 应为 true", role)
		}
		// 内置角色的 base 就是它自己：它们不继承别人。
		if definition.Base != string(role) {
			t.Fatalf("内置角色 %s 的 base 应为 %s，got %s", role, role, definition.Base)
		}
		if definition.Label != role.Label() {
			t.Fatalf("内置角色 %s 的中文名应为 %q，got %q", role, role.Label(), definition.Label)
		}
		if strings.TrimSpace(definition.Description) == "" {
			t.Fatalf("内置角色 %s 缺少说明", role)
		}
	}

	// 未知角色不合成定义：不能把任意字符串当成「内置角色」。
	if _, ok := builtinRoleDefinition("root"); ok {
		t.Fatal("未知角色不该被当成内置角色")
	}
}

func TestRoleDefinitionAndExistenceWithoutDB(t *testing.T) {
	svc := permissionTestService()

	// 大小写 / 空白归一后命中内置角色。
	definition, ok := svc.roleDefinition(" ADMIN ")
	if !ok || definition.Key != "admin" || !definition.Builtin {
		t.Fatalf("admin 应命中内置定义，got %+v %v", definition, ok)
	}

	// 没有 roles 表：自建角色的 key 一律「不存在」。
	if svc.RoleExists("partner") {
		t.Fatal("没接数据库时自建角色不该被当成存在")
	}
	if !svc.RoleExists("player") {
		t.Fatal("内置 player 应始终存在")
	}

	// 分配校验：内置可分配；空值与未登记角色回 400。
	if key, err := svc.ValidateRoleAssignment(" ORGANIZER "); err != nil || key != "organizer" {
		t.Fatalf("内置角色应可分配，got %q %v", key, err)
	}
	if _, err := svc.ValidateRoleAssignment("  "); err == nil {
		t.Fatal("空角色应回 400")
	}
	if _, err := svc.ValidateRoleAssignment("partner"); err == nil {
		t.Fatal("没库时自建角色不该被分配")
	}
}

func TestRoleAccessRules(t *testing.T) {
	svc := permissionTestService()

	// 内置 staff 才可进 /api/admin；organizer / player 一律不行。
	if !svc.AdminAccess("admin") || !svc.AdminAccess(" MAINTAINER ") {
		t.Fatal("内置 admin / maintainer 应可进后台")
	}
	if svc.AdminAccess("organizer") || svc.AdminAccess("player") || svc.AdminAccess("") {
		t.Fatal("内置 organizer / player / 空角色不该进后台")
	}
	if !svc.OrganizerAccess("organizer") {
		t.Fatal("内置 organizer 应可进组织者路由")
	}
	if svc.OrganizerAccess("admin") || svc.OrganizerAccess("player") || svc.OrganizerAccess("") {
		t.Fatal("非 organizer 角色不该进组织者路由")
	}

	// 自建角色按 base 判：base=admin/maintainer 才进后台，base=organizer 进组织者路由。
	cases := []struct {
		def           *model.RoleDefinition
		wantAdmin     bool
		wantOrganizer bool
	}{
		{&model.RoleDefinition{Key: "partner", Base: "admin"}, true, false},
		{&model.RoleDefinition{Key: "partner", Base: "maintainer"}, true, false},
		{&model.RoleDefinition{Key: "partner", Base: "organizer"}, false, true},
		{&model.RoleDefinition{Key: "partner", Base: "player"}, false, false},
		{&model.RoleDefinition{Key: "partner", Base: "captain"}, false, false},
		{nil, false, false},
	}
	for _, tc := range cases {
		if got := adminAccessForDefinition(tc.def); got != tc.wantAdmin {
			t.Fatalf("base=%v 的 adminAccess 应为 %v，got %v", tc.def.Base, tc.wantAdmin, got)
		}
		if got := organizerAccessForDefinition(tc.def); got != tc.wantOrganizer {
			t.Fatalf("base=%v 的 organizerAccess 应为 %v，got %v", tc.def.Base, tc.wantOrganizer, got)
		}
	}
}

func TestListRolesWithoutDB(t *testing.T) {
	svc := permissionTestService()
	roles, err := svc.ListRoles()
	if err != nil {
		t.Fatalf("没接数据库时 ListRoles 应退回内置角色：%v", err)
	}
	if len(roles) != len(model.Roles()) {
		t.Fatalf("应列出 %d 个内置角色，got %d", len(model.Roles()), len(roles))
	}
	for i, role := range model.Roles() {
		view := roles[i]
		if view.Key != string(role) || view.Value != view.Key {
			t.Fatalf("第 %d 行应为 %s，got key=%s value=%s", i, role, view.Key, view.Value)
		}
		if !view.Builtin {
			t.Fatalf("内置角色 %s 的 builtin 应为 true", role)
		}
		if view.Label != role.Label() || view.Base != string(role) || view.BaseLabel == "" {
			t.Fatalf("内置角色 %s 的展示字段不对：%+v", role, view)
		}
		if view.UserCount != 0 {
			t.Fatalf("没接数据库时用户数应为 0，got %d", view.UserCount)
		}
	}

}

func TestRoleViewJSONContract(t *testing.T) {
	// 后台角色页 / 权限页按这几个字段读：改名会让整页变成「未命名角色」。
	view := roleViewFromDefinition(&model.RoleDefinition{
		Key:         "partner",
		Label:       "合作方",
		Base:        "organizer",
		Description: "外部合作方",
		Builtin:     false,
	}, 3, 2)
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, field := range []string{
		`"key":"partner"`, `"value":"partner"`, `"label":"合作方"`,
		`"base":"organizer"`, `"baseLabel":"主播/爱好者"`,
		`"builtin":false`, `"userCount":3`,
		// v33 · C5：等级分与覆盖行数进 JSON 契约 —— 角色抽屉按它们标徽章。
		`"rank":30`, `"overrideCount":2`,
	} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("角色 JSON 缺少 %s：%s", field, raw)
		}
	}
}

// TestRoleTemplates 锁死三套只读预设：key / 中文名 / 说明 / 完整权限矩阵。
//
// 这三套是「新建角色」的起点，不是库里的角色：
//   - key 必须能通过自建角色的格式校验（2-32 位小写），且不能是内置角色；
//   - permissions 必须是完整矩阵（目录里每个键都在），前端按目录渲染复选框；
//   - 只开预设的那几格（外加别名展开），不多给一格 —— 模板多开一格
//     就等于「按一下预设顺手提权」。
func TestRoleTemplates(t *testing.T) {
	templates := RoleTemplates()
	if len(templates) != 3 {
		t.Fatalf("应有 3 套预设，got %d", len(templates))
	}
	wantLabels := map[string]string{
		"partner": "合作方",
		"caster":  "主播",
		"referee": "裁判",
	}
	wantGrants := map[string][]string{
		"partner": {PermAnalyticsRead},
		"caster":  {PermTournamentsCreate, PermTournamentsUpdate, PermAnalyticsRead},
		"referee": {PermTournamentsCreate, PermTournamentsUpdate, PermFeedbackManage},
	}
	seen := make(map[string]bool, len(templates))
	for _, template := range templates {
		grants, ok := wantGrants[template.Key]
		if !ok {
			t.Fatalf("多出一套未知预设：%q", template.Key)
		}
		if seen[template.Key] {
			t.Fatalf("预设 key 重复：%q", template.Key)
		}
		seen[template.Key] = true
		if err := validateRoleKeyFormat(template.Key); err != nil {
			t.Fatalf("预设 key 必须能建出来：%v", err)
		}
		// 预设 key 不能是内置角色：否则套用它等于「新建一个同名内置角色」。
		if _, builtin := builtinRoleDefinition(template.Key); builtin {
			t.Fatalf("预设 key %q 不该占用内置角色", template.Key)
		}
		if template.Label != wantLabels[template.Key] {
			t.Fatalf("预设 %s 的中文名应为 %q，got %q", template.Key, wantLabels[template.Key], template.Label)
		}
		if length := len([]rune(template.Label)); length < 2 || length > 32 {
			t.Fatalf("预设 %s 的名称长度应落 2-32：%d", template.Key, length)
		}
		if description := strings.TrimSpace(template.Description); description == "" ||
			len([]rune(description)) > 160 {
			t.Fatalf("预设 %s 的说明应非空且不超过 160 字：%q", template.Key, template.Description)
		}
		if len(template.Permissions) != len(permissionCatalog) {
			t.Fatalf("预设 %s 应返回完整矩阵：%d vs %d",
				template.Key, len(template.Permissions), len(permissionCatalog))
		}
		// 期望矩阵 = 全 false + 预设那几格 + 别名展开（manage 含 read）。
		want := make(map[string]bool, len(permissionCatalog))
		for _, info := range permissionCatalog {
			want[info.Key] = false
		}
		for _, key := range grants {
			if _, exists := permissionIndex[key]; !exists {
				t.Fatalf("预设 %s 给了目录里没有的权限：%q", template.Key, key)
			}
			want[key] = true
		}
		resolvePermissionAliases(want, nil)
		for key, allowed := range template.Permissions {
			if want[key] != allowed {
				t.Fatalf("预设 %s 的 %s 应为 %v，got %v", template.Key, key, want[key], allowed)
			}
		}
	}

	// 三套都要在：少一套时前端下拉会少一项，而运营根本不知道少的是哪个。
	for key := range wantGrants {
		if !seen[key] {
			t.Fatalf("缺少预设 %q", key)
		}
	}

	// 只读：返回的是新 map / 新切片，改一份不能污染下一次请求。
	first := RoleTemplates()
	first[0].Permissions[PermBackupRestore] = true
	first[0].Label = "被改过的名字"
	again := RoleTemplates()
	if again[0].Permissions[PermBackupRestore] {
		t.Fatal("预设的权限 map 不该是全局共享的")
	}
	if again[0].Label == "被改过的名字" {
		t.Fatal("预设的切片 / 字段不该是全局共享的")
	}
}

// TestRoleTemplateJSONContract 锁死预设回包的字段名。
func TestRoleTemplateJSONContract(t *testing.T) {
	raw, err := json.Marshal(RoleTemplates()[0])
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, field := range []string{
		`"key":"partner"`, `"label":"合作方"`, `"description":"`,
		`"permissions":{`, `"analytics.read":true`, `"backup.restore":false`,
	} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("预设 JSON 缺少 %s：%s", field, raw)
		}
	}
}

// TestRolePermissionDiff 钉死批量保存的差集语义（v33 · C5）：
// 与默认相同的格进「回收」组（DELETE 覆盖行），不同的格进「写入」组（UPSERT）。
// 这条规则同时保证 BulkSet 幂等 —— 同一份矩阵提交多少次，覆盖表都收敛到同一状态。
func TestRolePermissionDiff(t *testing.T) {
	defaults := map[string]bool{
		PermTournamentsCreate: true,
		PermTournamentsDelete: false,
		PermFeedbackRead:      false,
	}
	now := time.Now().UTC()
	upserts, resetKeys := rolePermissionDiff("partner", defaults, map[string]bool{
		PermTournamentsCreate: true, // 与默认同 → 回收组
		PermTournamentsDelete: true, // 与默认异 → 写入 true
		PermFeedbackRead:      true, // 与默认异 → 写入 true
		"bogus.key":           true, // 不在目录 → 忽略
	}, "actor-1", now)

	gotUpserts := map[string]bool{}
	for _, row := range upserts {
		if row.Role != "partner" || row.UpdatedBy != "actor-1" || !row.UpdatedAt.Equal(now) {
			t.Fatalf("写入行字段不对：%+v", row)
		}
		gotUpserts[row.Permission] = row.Allowed
	}
	if len(upserts) != 2 || !gotUpserts[PermTournamentsDelete] || !gotUpserts[PermFeedbackRead] {
		t.Fatalf("写入组应为 delete=true + feedback.read=true，got %v", gotUpserts)
	}
	if _, ok := gotUpserts[PermTournamentsCreate]; ok {
		t.Fatal("与默认相同的格不该进写入组")
	}
	if len(resetKeys) != 1 || resetKeys[0] != PermTournamentsCreate {
		t.Fatalf("回收组应为 [tournaments.create]，got %v", resetKeys)
	}

	// 反向：目标全回默认 → 全部回收、零写入。
	upserts2, resetKeys2 := rolePermissionDiff("partner", defaults, map[string]bool{
		PermTournamentsCreate: true,
		PermTournamentsDelete: false,
		PermFeedbackRead:      false,
	}, "actor-1", now)
	if len(upserts2) != 0 || len(resetKeys2) != 3 {
		t.Fatalf("默认矩阵提交应为 0 写 3 回收，got %d/%d", len(upserts2), len(resetKeys2))
	}

	// 稀疏矩阵：没传的键既不进写入组也不进回收组（抽屉只提交改动键的场景）。
	upserts3, resetKeys3 := rolePermissionDiff("partner", defaults, map[string]bool{
		PermFeedbackRead: true,
	}, "actor-1", now)
	if len(upserts3) != 1 || len(resetKeys3) != 0 {
		t.Fatalf("稀疏提交应为 1 写 0 回收，got %d/%d", len(upserts3), len(resetKeys3))
	}
}

// TestRoleRankForDefinition 钉死等级分的定义版：内置直查、自建按 base 折算、
// 垃圾 base 落最低档。与 RoleRank 用同一张表，页显与闸门不许分叉。
func TestRoleRankForDefinition(t *testing.T) {
	cases := []struct {
		definition *model.RoleDefinition
		want       int
	}{
		{&model.RoleDefinition{Key: "admin", Base: "admin", Builtin: true}, 50},
		{&model.RoleDefinition{Key: "maintainer", Base: "maintainer", Builtin: true}, 40},
		{&model.RoleDefinition{Key: "partner", Base: "organizer"}, 30},
		{&model.RoleDefinition{Key: "partner", Base: "player"}, 10},
		{&model.RoleDefinition{Key: "junk", Base: "no_such_role"}, 10},
		{nil, 10},
	}
	for _, tc := range cases {
		if got := roleRankForDefinition(tc.definition); got != tc.want {
			t.Fatalf("roleRankForDefinition(%+v) = %d，want %d", tc.definition, got, tc.want)
		}
	}
}

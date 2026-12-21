package service

import (
	"encoding/json"
	"strings"
	"testing"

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

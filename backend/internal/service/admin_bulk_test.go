package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 后台的批量删除与代建账号同样只测纯逻辑：
// 参数归一化、逐条结果聚合、代建账号的校验矩阵都不需要数据库，
// 这样「哪些参数会 400、哪些条目会失败」可以几毫秒跑完，
// 也不需要在 CI 里为这两条后台入口单独起一个 Postgres。

func TestNormalizeBulkResource(t *testing.T) {
	valid := map[string]string{
		"users":       BulkResourceUsers,
		" Users ":     BulkResourceUsers,
		"user":        BulkResourceUsers,
		"用户":          BulkResourceUsers,
		"teams":       BulkResourceTeams,
		"team":        BulkResourceTeams,
		"战队":          BulkResourceTeams,
		"tournaments": BulkResourceTournaments,
		"tournament":  BulkResourceTournaments,
		"赛事":          BulkResourceTournaments,
	}
	for raw, want := range valid {
		got, err := normalizeBulkResource(raw)
		if err != nil {
			t.Fatalf("normalizeBulkResource(%q) 不该报错：%v", raw, err)
		}
		if got != want {
			t.Fatalf("normalizeBulkResource(%q) = %q，want %q", raw, got, want)
		}
	}

	for _, raw := range []string{"", "  ", "player", "matches", "registrations"} {
		if _, err := normalizeBulkResource(raw); err == nil {
			t.Fatalf("normalizeBulkResource(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

func TestNormalizeBulkIDs(t *testing.T) {
	// 去空 + 去重 + 保持顺序：运营勾选时重复很常见，不能因为重复就判超限。
	got, err := normalizeBulkIDs([]string{" a ", "", "a", "b", "  b  ", "c"})
	if err != nil {
		t.Fatalf("正常 id 列表不该报错：%v", err)
	}
	want := []string{"a", "b", "c"}
	if len(got) != len(want) {
		t.Fatalf("去重后应有 %d 条，got %v", len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("第 %d 条应为 %q，got %q（顺序必须保持）", i, want[i], got[i])
		}
	}

	if _, err := normalizeBulkIDs(nil); err == nil {
		t.Fatal("空列表应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}

	// 上限 100：恰好 100 条放行，101 条拒绝。
	full := make([]string, 0, bulkDeleteMax)
	for i := 0; i < bulkDeleteMax; i++ {
		full = append(full, fmt.Sprintf("id-%03d", i))
	}
	if ids, err := normalizeBulkIDs(full); err != nil || len(ids) != bulkDeleteMax {
		t.Fatalf("%d 条应放行，got %d 条 err=%v", bulkDeleteMax, len(ids), err)
	}
	over := append(append([]string{}, full...), "id-extra")
	if _, err := normalizeBulkIDs(over); err == nil {
		t.Fatalf("%d 条应该 400", len(over))
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestRunBulkDelete 锁死「成功 + 失败混合」的聚合语义：
// 单条失败不中断整批、结果顺序与输入一致、失败原因翻成人话。
func TestRunBulkDelete(t *testing.T) {
	ids := []string{"u1", "u2", "u3", "u4"}
	results := runBulkDelete(ids, func(id string) error {
		switch id {
		case "u2":
			return Conflict("该用户是战队队长")
		case "u4":
			// 非 AppError（数据库/驱动层的原始报错）不能直接透给运营。
			return errors.New("pq: foreign key constraint violated")
		default:
			return nil
		}
	})

	if len(results) != len(ids) {
		t.Fatalf("结果条数应与 ids 一致，got %d", len(results))
	}
	for i, id := range ids {
		if results[i].ID != id {
			t.Fatalf("第 %d 条 id 应为 %q，got %q（顺序必须与请求一致）", i, id, results[i].ID)
		}
	}
	if !results[0].OK || results[0].Error != "" {
		t.Fatalf("u1 应成功且无错误文案，got %+v", results[0])
	}
	if results[1].OK {
		t.Fatal("u2 应失败")
	}
	if results[1].Error != "该用户是战队队长" {
		t.Fatalf("失败原因应原样回传 AppError 文案，got %q", results[1].Error)
	}
	if !results[2].OK {
		t.Fatal("u3 应成功（前面的失败不能中断整批）")
	}
	if results[3].OK || results[3].Error != "处理失败，请稍后重试" {
		t.Fatalf("非业务错误应换成通用文案，got %+v", results[3])
	}

	// 空列表不乱造结果行。
	if got := runBulkDelete(nil, func(string) error { return nil }); len(got) != 0 {
		t.Fatalf("空输入应返回空结果，got %v", got)
	}
}

// TestBulkResultJSON 锁死回包字段：成功行不带 error，失败行带中文原因。
func TestBulkResultJSON(t *testing.T) {
	raw, err := json.Marshal([]BulkResult{
		{ID: "u1", OK: true},
		{ID: "u2", OK: false, Error: "用户不存在"},
	})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(raw)
	if strings.Contains(body, `"id":"u1","ok":true,"error"`) {
		t.Fatalf("成功行不该带 error：%s", body)
	}
	if !strings.Contains(body, `"ok":false,"error":"用户不存在"`) {
		t.Fatalf("失败行必须带中文原因：%s", body)
	}
}

// TestBulkDeleteGuards 锁死整批级的拒绝路径（这些都不碰数据库）。
func TestBulkDeleteGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	super := &model.User{ID: "root-1", Role: model.RoleAdmin}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	cases := []struct {
		name     string
		actor    *model.User
		resource string
		ids      []string
		status   int
	}{
		{"未登录", nil, BulkResourceTeams, []string{"t1"}, http.StatusUnauthorized},
		{"普通玩家", player, BulkResourceTeams, []string{"t1"}, http.StatusForbidden},
		{"非法资源", staff, "matches", []string{"m1"}, http.StatusBadRequest},
		{"空 id 列表", staff, BulkResourceTeams, nil, http.StatusBadRequest},
		{"维护员不能批量删用户", staff, BulkResourceUsers, []string{"u1"}, http.StatusForbidden},
	}
	for _, tc := range cases {
		_, err := svc.BulkDelete(tc.actor, tc.resource, tc.ids)
		if err == nil {
			t.Fatalf("%s：应该被拒绝", tc.name)
		}
		assertAppErrorStatus(t, err, tc.status)
	}

	// 超管 + 合法参数会走到真正的删除路径（需要数据库），这里只验前面的闸门不误伤。
	if _, err := svc.BulkDelete(super, "user", []string{""}); err == nil {
		t.Fatal("空 id 列表在超管下也应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// validAdminCreateInput 是一份能通代建校验的基准入参。
func validAdminCreateInput() AdminCreateUserInput {
	return AdminCreateUserInput{
		Username:     "ace_pro",
		Email:        "Ace@Example.com",
		Password:     "12345678",
		Role:         "Maintainer",
		EAID:         "EA-123456",
		Nickname:     "王牌",
		VerifyStatus: "",
	}
}

// TestNormalizeAdminCreateUserDefaults 锁死默认值：
// 角色缺省 player、审核状态缺省 approved、昵称缺省用户名、邮箱转小写。
func TestNormalizeAdminCreateUserDefaults(t *testing.T) {
	in := validAdminCreateInput()
	in.Role = ""
	in.Nickname = "  "
	plan, err := normalizeAdminCreateUser(in)
	if err != nil {
		t.Fatalf("基准入参不该报错：%v", err)
	}
	if plan.Role != model.RolePlayer {
		t.Fatalf("角色缺省应为 player，got %q", plan.Role)
	}
	if plan.VerifyStatus != model.VerifyApproved {
		t.Fatalf("审核状态缺省应为 approved（代建账号不该卡审核），got %q", plan.VerifyStatus)
	}
	if plan.Nickname != "ace_pro" {
		t.Fatalf("昵称留空应回落到用户名，got %q", plan.Nickname)
	}
	if plan.Email != "ace@example.com" {
		t.Fatalf("邮箱应转小写，got %q", plan.Email)
	}
	if plan.Password != in.Password {
		t.Fatal("密码不能被 trim 或改写，否则运营填的密码会登不上")
	}

	// 角色与审核状态的大小写/空白都要能容错，值本身统一成枚举。
	in = validAdminCreateInput()
	in.Role = " ADMIN "
	in.VerifyStatus = " Pending "
	plan, err = normalizeAdminCreateUser(in)
	if err != nil {
		t.Fatalf("大小写与空白不该报错：%v", err)
	}
	if plan.Role != model.RoleAdmin || plan.VerifyStatus != model.VerifyPending {
		t.Fatalf("归一化结果不对：role=%q status=%q", plan.Role, plan.VerifyStatus)
	}
}

// TestNormalizeAdminCreateUserErrors 是代建的校验矩阵，逐条对齐注册规则。
func TestNormalizeAdminCreateUserErrors(t *testing.T) {
	withUsername := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.Username = v
		return in
	}
	withEmail := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.Email = v
		return in
	}
	withPassword := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.Password = v
		return in
	}
	withRole := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.Role = v
		return in
	}
	withEAID := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.EAID = v
		return in
	}
	withNickname := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.Nickname = v
		return in
	}
	withStatus := func(v string) AdminCreateUserInput {
		in := validAdminCreateInput()
		in.VerifyStatus = v
		return in
	}

	cases := []struct {
		name string
		in   AdminCreateUserInput
	}{
		{"用户名为空", withUsername("")},
		{"用户名两位", withUsername("ab")},
		{"用户名 21 位", withUsername(strings.Repeat("a", 21))},
		{"用户名带空格", withUsername("ace pro")},
		{"用户名带中文", withUsername("王牌选手")},
		{"邮箱没有 @", withEmail("ace.example.com")},
		{"邮箱为空", withEmail("")},
		{"邮箱超长", withEmail(strings.Repeat("a", 160) + "@b.com")},
		{"密码 7 位", withPassword("1234567")},
		{"密码为空", withPassword("")},
		{"未知角色", withRole("root")},
		{"EA ID 65 字符", withEAID(strings.Repeat("影", adminCreateEAIDMax+1))},
		{"昵称 1 个字符", withNickname("影")},
		{"昵称 25 个字符", withNickname(strings.Repeat("影", playerNicknameMaxRunes+1))},
		{"未知审核状态", withStatus("frozen")},
	}
	for _, tc := range cases {
		if _, err := normalizeAdminCreateUser(tc.in); err == nil {
			t.Fatalf("%s：应该 400", tc.name)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}

	// 边界值必须放行：40 位 EA ID、24 个汉字昵称、20 位用户名、恰好 8 位密码。
	ok := validAdminCreateInput()
	ok.Username = strings.Repeat("a", 20)
	ok.Password = "12345678"
	ok.EAID = strings.Repeat("E", adminCreateEAIDMax)
	ok.Nickname = strings.Repeat("影", playerNicknameMaxRunes)
	if _, err := normalizeAdminCreateUser(ok); err != nil {
		t.Fatalf("边界值应放行：%v", err)
	}
}

// TestCreateUserByAdminGuards 锁死代建账号的权限闸门（不碰数据库）。
func TestCreateUserByAdminGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	if _, err := svc.CreateUserByAdmin(nil, validAdminCreateInput()); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.CreateUserByAdmin(player, validAdminCreateInput()); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}

	// 维护员不能代建超管：这和「维护员不能改别人角色」是同一条权限口径。
	in := validAdminCreateInput()
	in.Role = string(model.RoleAdmin)
	if _, err := svc.CreateUserByAdmin(staff, in); err == nil {
		t.Fatal("维护员代建超管应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}

	// 校验失败要在权限闸门之后、数据库之前就返回：这里用非法用户名验证不会撞库。
	in = validAdminCreateInput()
	in.Username = "a"
	if _, err := svc.CreateUserByAdmin(staff, in); err == nil {
		t.Fatal("非法用户名应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

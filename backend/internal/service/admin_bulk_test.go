package service

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 后台的批量删除与代建账号同样只测纯逻辑：
// 参数归一化、逐条结果聚合、代建账号的校验矩阵都不需要数据库，
// 这样「哪些参数会 400、哪些条目会失败」可以几毫秒跑完，
// 也不需要在 CI 里为这两条后台入口单独起一个 Postgres。

func TestNormalizeBulkResource(t *testing.T) {
	valid := map[string]string{
		"users":         BulkResourceUsers,
		" Users ":       BulkResourceUsers,
		"user":          BulkResourceUsers,
		"用户":            BulkResourceUsers,
		"teams":         BulkResourceTeams,
		"team":          BulkResourceTeams,
		"战队":            BulkResourceTeams,
		"tournaments":   BulkResourceTournaments,
		"tournament":    BulkResourceTournaments,
		"赛事":            BulkResourceTournaments,
		"registrations": BulkResourceRegistrations,
		" Registration": BulkResourceRegistrations,
		"报名":            BulkResourceRegistrations,
		"报名记录":          BulkResourceRegistrations,
		"news":          BulkResourceNews,
		"news_posts":    BulkResourceNews,
		"资讯":            BulkResourceNews,
		" 公告 ":          BulkResourceNews,
		"feedback":      BulkResourceFeedback,
		"feedbackS":     BulkResourceFeedback,
		"反馈":            BulkResourceFeedback,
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

	// 报名 / 资讯 / 反馈是这次新加的三类：它们不该再落进「未知资源」，
	// 而 matches / player 这类真正越界的取值仍然必须 400。
	for _, raw := range []string{"", "  ", "player", "matches", "newsroom", "tournament_applications"} {
		if _, err := normalizeBulkResource(raw); err == nil {
			t.Fatalf("normalizeBulkResource(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// TestBulkResourceLabelAndName 锁死审计口径：targetType 必须是归一后的资源名，
// 中文名必须与资源一一对应。
//
// 为什么单独测：审计按 targetType 筛选，存 "user" 与 "users" 会被拆成两个维度，
// 运营在「批量删了 37 条报名」这条记录上永远筛不出来；而中文名一错，
// 失败提示会变成「批量删除记录：成功 0 条」这种没人看得懂的话。
func TestBulkResourceLabelAndName(t *testing.T) {
	cases := []struct {
		raw   string
		name  string
		label string
	}{
		{"users", BulkResourceUsers, "用户"},
		{"user", BulkResourceUsers, "用户"},
		{" 用户 ", BulkResourceUsers, "用户"},
		{"team", BulkResourceTeams, "战队"},
		{"赛事", BulkResourceTournaments, "赛事"},
		{"registration", BulkResourceRegistrations, "报名"},
		{" 报名 ", BulkResourceRegistrations, "报名"},
		{"报名记录", BulkResourceRegistrations, "报名"},
		{"news", BulkResourceNews, "资讯"},
		{"公告", BulkResourceNews, "资讯"},
		{"feedbacks", BulkResourceFeedback, "反馈"},
		{"反馈", BulkResourceFeedback, "反馈"},
	}
	for _, tc := range cases {
		if got := BulkResourceName(tc.raw); got != tc.name {
			t.Fatalf("BulkResourceName(%q) = %q，want %q", tc.raw, got, tc.name)
		}
		if got := BulkResourceLabel(tc.raw); got != tc.label {
			t.Fatalf("BulkResourceLabel(%q) = %q，want %q", tc.raw, got, tc.label)
		}
	}

	// 非法值：targetType 原样返回（去空白后），中文名回落到「记录」，
	// 至少能看出运营传了什么，而不是把非法值错标成某个真实资源。
	if got := BulkResourceName("  matches  "); got != "matches" {
		t.Fatalf("非法资源名应原样返回去空白后的值，got %q", got)
	}
	if got := BulkResourceLabel("matches"); got != "记录" {
		t.Fatalf("非法资源的中文名应为「记录」，got %q", got)
	}
}

// TestRegistrationDeleteBlocked 锁死「报名能不能硬删」的两条规则（纯函数，不碰数据库）。
//
// 这条判错的两个线上后果：把打过局的报名删了 → 积分榜算出幽灵队；
// 在报名截止之后删了 → 房间码、跳点板与名单各说各话，而且没有任何行能解释。
func TestRegistrationDeleteBlocked(t *testing.T) {
	// 可删：草稿 / 报名中，且该队没有任何单局成绩。
	for _, status := range []model.TournamentStatus{model.TStatusDraft, model.TStatusRegistering} {
		if err := registrationDeleteBlocked(status, 0); err != nil {
			t.Fatalf("状态 %q 且无成绩时应放行，got %v", status, err)
		}
	}

	// 已有单局成绩时一律拒绝 —— 哪怕赛事状态被手工回滚成了报名中。
	err := registrationDeleteBlocked(model.TStatusRegistering, 2)
	if err == nil {
		t.Fatal("已有单局成绩时应拒绝硬删")
	}
	assertAppErrorStatus(t, err, http.StatusConflict)
	if !strings.Contains(err.Error(), "2") {
		t.Fatalf("拒绝文案要带上成绩条数，方便运营判断：%q", err.Error())
	}
	if !strings.Contains(err.Error(), "移出报名") {
		t.Fatalf("拒绝文案要指出去用「移出报名」：%q", err.Error())
	}

	// 报名截止之后只能「移出报名」：文案必须带中文阶段名，运营照着它去改动作。
	for _, status := range []model.TournamentStatus{
		model.TStatusCheckin, model.TStatusOngoing,
		model.TStatusFinished, model.TStatusCancelled,
	} {
		err := registrationDeleteBlocked(status, 0)
		if err == nil {
			t.Fatalf("状态 %q 应拒绝硬删", status)
		}
		assertAppErrorStatus(t, err, http.StatusConflict)
		label := bulkTournamentStatusLabel(status)
		if label == string(status) {
			t.Fatalf("状态 %q 缺少中文名（拒绝文案里会出现英文枚举）", status)
		}
		if !strings.Contains(err.Error(), label) {
			t.Fatalf("状态 %q 的拒绝文案应带中文阶段名 %q，got %q", status, label, err.Error())
		}
	}

	// 新资源也要参与「失败聚合」：单条的业务拒绝不能中断整批，
	// 且拒绝原因要原样出现在失败行里（bulkFailureMessage 只对 AppError 透传文案）。
	results := runBulkDelete([]string{"r1", "r2"}, func(id string) error {
		if id == "r1" {
			return registrationDeleteBlocked(model.TStatusOngoing, 0)
		}
		return nil
	})
	if len(results) != 2 || results[0].OK || !results[1].OK {
		t.Fatalf("失败不应中断整批：%+v", results)
	}
	if !strings.Contains(results[0].Error, "移出报名") {
		t.Fatalf("失败行要原样透出业务原因，got %q", results[0].Error)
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
		// 新加的三类只要求维护员：资源名与权限闸门都过了，只被「空 id 列表」拦下。
		// 这条同时锁死「报名 / 资讯 / 反馈 不会被误判成非法资源」——
		// 否则前端把 resource 换成 registrations 时只会拿到一句「resource 只能是 …」。
		{"报名：空 id 列表", staff, BulkResourceRegistrations, []string{"  "}, http.StatusBadRequest},
		{"资讯：空 id 列表", staff, BulkResourceNews, nil, http.StatusBadRequest},
		{"反馈：空 id 列表", staff, " 反馈 ", []string{""}, http.StatusBadRequest},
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
		{"未知角色（形状非法）", withRole("Root Role!")},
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

// ---------------------------------------------------------------------------
// 批量撤销判罚 / 审计汇总：同样只测纯逻辑（归一化、合并、CSV 编码）
// ---------------------------------------------------------------------------

// TestNormalizeBulkRevokeResource 锁死「批量撤销只认判罚」这条闸门。
//
// 这条判错的两个线上后果：把 users 当成可撤销资源 → 运营以为在撤判罚，
// 实际会走进「删除用户」的路径；而把 penalties 判成非法 → 判罚页的批量撤销
// 永远回 400，运营只能一条一条点。
func TestNormalizeBulkRevokeResource(t *testing.T) {
	for _, raw := range []string{"penalties", " Penalty ", "判罚", "处罚"} {
		got, err := normalizeBulkRevokeResource(raw)
		if err != nil {
			t.Fatalf("normalizeBulkRevokeResource(%q) 不该报错：%v", raw, err)
		}
		if got != BulkRevokeResourcePenalties {
			t.Fatalf("normalizeBulkRevokeResource(%q) = %q，want %q", raw, got, BulkRevokeResourcePenalties)
		}
	}
	// 删除类资源与真正的非法值都必须 400：撤销 != 删除，不能互相顶替。
	for _, raw := range []string{"", "  ", "users", "teams", "tournaments", "matches", "feedback"} {
		if _, err := normalizeBulkRevokeResource(raw); err == nil {
			t.Fatalf("normalizeBulkRevokeResource(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}

	// 审计口径：中文名必须是「判罚」，非法值回落成「记录」；
	// 这两个函数被审计文案与前端提示共用，错一个字运营就会以为撤的是别的东西。
	if got := BulkRevokeResourceLabel(" 判罚 "); got != "判罚" {
		t.Fatalf("BulkRevokeResourceLabel 应为「判罚」，got %q", got)
	}
	if got := BulkRevokeResourceLabel("penalty"); got != "判罚" {
		t.Fatalf("BulkRevokeResourceLabel 应为「判罚」，got %q", got)
	}
	if got := BulkRevokeResourceLabel("users"); got != "记录" {
		t.Fatalf("非法资源的中文名应为「记录」，got %q", got)
	}
}

// TestBulkRevokeGuards 锁死批量撤销的整批级拒绝路径（这些都不碰数据库）。
func TestBulkRevokeGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	cases := []struct {
		name     string
		actor    *model.User
		resource string
		ids      []string
		status   int
	}{
		{"未登录", nil, BulkRevokeResourcePenalties, []string{"p1"}, http.StatusUnauthorized},
		{"普通玩家", player, BulkRevokeResourcePenalties, []string{"p1"}, http.StatusForbidden},
		// 撤销只能用于判罚：传 users 必须 400，而不是走进删除路径。
		{"删除类资源", staff, BulkResourceUsers, []string{"p1"}, http.StatusBadRequest},
		{"空 id 列表", staff, BulkRevokeResourcePenalties, []string{"  ", ""}, http.StatusBadRequest},
	}
	for _, tc := range cases {
		_, err := svc.BulkRevokePenalties(tc.actor, tc.resource, tc.ids)
		if err == nil {
			t.Fatalf("%s：应该被拒绝", tc.name)
		}
		assertAppErrorStatus(t, err, tc.status)
	}

	// 101 条（去重后仍超限）：上限与批量删除共用 100。
	over := make([]string, 0, bulkDeleteMax+1)
	for i := 0; i <= bulkDeleteMax; i++ {
		over = append(over, fmt.Sprintf("p-%03d", i))
	}
	if _, err := svc.BulkRevokePenalties(staff, BulkRevokeResourcePenalties, over); err == nil {
		t.Fatalf("超过 %d 条应 400", bulkDeleteMax)
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "撤销") {
			t.Fatalf("超限文案应说「撤销」而不是「删除」：%q", err.Error())
		}
	}
}

// TestRunBulkActionRevoke 锁死「已撤销（409）计失败、且不中断整批」。
//
// 这条是最容易写错的一段：撤销是幂等的只增动作，第二次点必须拿到
// 「该项已撤销」的失败行，而不是让整批停下或者把它算成成功。
func TestRunBulkActionRevoke(t *testing.T) {
	ids := []string{"p1", "p2", "p3"}
	results := runBulkAction(ids, func(id string) error {
		if id == "p2" {
			return Conflict("该判罚已经撤销")
		}
		return nil
	})
	if len(results) != len(ids) {
		t.Fatalf("结果条数应与 ids 一致，got %d", len(results))
	}
	if !results[0].OK || !results[2].OK {
		t.Fatalf("p1/p3 应成功：%+v", results)
	}
	if results[1].OK || results[1].Error != "该判罚已经撤销" {
		t.Fatalf("p2 应失败且透出 409 文案，got %+v", results[1])
	}
	// 顺序必须与请求一致：前端按行展示时不能错位。
	for i, id := range ids {
		if results[i].ID != id {
			t.Fatalf("第 %d 条 id 应为 %q，got %q", i, id, results[i].ID)
		}
	}
}

// TestNormalizeAuditWindows 锁死汇总 / 导出的窗口与 Top N 归一。
//
// 这条是「按 500 请求、实际只回 50 条」的根因：归一必须只在服务层做一次，
// 前端拿回包里的 days / limit 渲标题才不会与真实数据错位。
func TestNormalizeAuditWindows(t *testing.T) {
	if got := normalizeAuditSummaryDays(0); got != auditSummaryDefaultDays {
		t.Fatalf("days=0 应回默认 7，got %d", got)
	}
	if got := normalizeAuditSummaryDays(-3); got != auditSummaryDefaultDays {
		t.Fatalf("days<0 应回默认 7，got %d", got)
	}
	if got := normalizeAuditSummaryDays(auditWindowMaxDays + 1); got != auditWindowMaxDays {
		t.Fatalf("days 超上限应夹到 %d，got %d", auditWindowMaxDays, got)
	}
	if got := normalizeAuditSummaryDays(1); got != 1 {
		t.Fatalf("days=1 应原样保留，got %d", got)
	}

	if got := normalizeAuditSummaryLimit(0); got != auditSummaryDefaultLimit {
		t.Fatalf("limit=0 应回默认 10，got %d", got)
	}
	if got := normalizeAuditSummaryLimit(auditSummaryMaxLimit + 1); got != auditSummaryMaxLimit {
		t.Fatalf("limit 超上限应夹到 %d，got %d", auditSummaryMaxLimit, got)
	}
	if got := normalizeAuditSummaryLimit(3); got != 3 {
		t.Fatalf("limit=3 应原样保留，got %d", got)
	}

	// 导出默认 30 天：比汇总宽，才够覆盖一次月度复盘。
	if got := normalizeAuditExportDays(0); got != auditExportDefaultDays {
		t.Fatalf("导出 days=0 应回默认 30，got %d", got)
	}
	if got := normalizeAuditExportDays(auditWindowMaxDays + 10); got != auditWindowMaxDays {
		t.Fatalf("导出 days 超上限应夹到 %d，got %d", auditWindowMaxDays, got)
	}
}

// TestBuildAuditSummaryActorFallback 锁死「操作人显示名」的三级回落。
//
// 这条是审计可读名的根因：用户改名后旧快照对不上、用户删号后整列空白、
// 脚本写的流水没有主体 —— 三种都必须能在汇总里看出「这是谁 / 这是脚本」。
func TestBuildAuditSummaryActorFallback(t *testing.T) {
	actors := []auditActorRow{
		// 用户已删：username 为空 → actor_id 前 8 位。
		{ActorID: "0b0f3c1a-1111-2222-3333-444455556666", Username: "", Count: 3},
		// 用户还在：用现查用户名，不是 8 位前缀。
		{ActorID: "7e57ab1e-1111-2222-3333-444455556666", Username: "alice", Count: 2},
		// 脚本写的审计：连 actor_id 都没有 → 未知操作人。
		{ActorID: "", Username: "", Count: 1},
	}
	summary := buildAuditSummary(7, 10, actors, nil, nil, 6)
	if len(summary.Actors) != 3 {
		t.Fatalf("应有三行操作人，got %+v", summary.Actors)
	}
	if summary.Actors[0].Username != "0b0f3c1a" {
		t.Fatalf("用户已删时应回落到 actor_id 前 8 位，got %q", summary.Actors[0].Username)
	}
	if summary.Actors[1].Username != "alice" {
		t.Fatalf("用户还在时应使用现查用户名，got %q", summary.Actors[1].Username)
	}
	if summary.Actors[2].Username != auditUnknownActorLabel {
		t.Fatalf("没有 actor_id 时应占位「%s」，got %q",
			auditUnknownActorLabel, summary.Actors[2].Username)
	}

	// 同一个 id 出现两行时，真用户名必须盖掉 ID 前缀占位，而不是反过来。
	merged := buildAuditSummary(7, 10, []auditActorRow{
		{ActorID: "0b0f3c1a-1111", Username: "", Count: 1},
		{ActorID: "0b0f3c1a-1111", Username: "alice", Count: 2},
	}, nil, nil, 3)
	if len(merged.Actors) != 1 || merged.Actors[0].Count != 3 {
		t.Fatalf("同一 id 应合并成一行、计数 3：%+v", merged.Actors)
	}
	if merged.Actors[0].Username != "alice" {
		t.Fatalf("合并时应保留真用户名，got %q", merged.Actors[0].Username)
	}

	// 辅助函数本身的两个边界：空 id 回空串；短 id 原样返回。
	if got := shortActorID("  "); got != "" {
		t.Fatalf("空 id 的短名应为空串，got %q", got)
	}
	if got := shortActorID("abc"); got != "abc" {
		t.Fatalf("短 id 应原样返回，got %q", got)
	}
}

// TestNormalizeBulkApproveResource 锁死「批量通过只认申诉」这条闸门。
//
// 这条判错的两个线上后果：把 users 当成可通过资源 → 运营以为在通过申诉，
// 实际会走进用户相关路径；而把 appeals 判成非法 → 申诉页的批量通过
// 永远回 400，运营只能一条一条点。
func TestNormalizeBulkApproveResource(t *testing.T) {
	for _, raw := range []string{"appeals", " Appeal ", "申诉"} {
		got, err := normalizeBulkApproveResource(raw)
		if err != nil {
			t.Fatalf("normalizeBulkApproveResource(%q) 不该报错：%v", raw, err)
		}
		if got != BulkApproveResourceAppeals {
			t.Fatalf("normalizeBulkApproveResource(%q) = %q，want %q",
				raw, got, BulkApproveResourceAppeals)
		}
	}
	// 删除 / 撤销资源与真正的非法值都必须 400：通过 != 删除 / 撤销。
	for _, raw := range []string{"", "  ", "penalties", "users", "teams", "tournaments", "news"} {
		if _, err := normalizeBulkApproveResource(raw); err == nil {
			t.Fatalf("normalizeBulkApproveResource(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
	if got := BulkApproveResourceLabel(" 申诉 "); got != "申诉" {
		t.Fatalf("BulkApproveResourceLabel 应为「申诉」，got %q", got)
	}
	if got := BulkApproveResourceLabel("penalties"); got != "记录" {
		t.Fatalf("非法资源的中文名应为「记录」，got %q", got)
	}
}

// TestBulkApproveGuards 锁死批量通过的整批级拒绝路径（这些都不碰数据库）。
func TestBulkApproveGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	cases := []struct {
		name     string
		actor    *model.User
		resource string
		ids      []string
		status   int
	}{
		{"未登录", nil, BulkApproveResourceAppeals, []string{"a1"}, http.StatusUnauthorized},
		{"普通玩家", player, BulkApproveResourceAppeals, []string{"a1"}, http.StatusForbidden},
		// 通过只能用于申诉：传 penalties 必须 400，而不是走进批量撤销路径。
		{"撤销类资源", staff, BulkRevokeResourcePenalties, []string{"a1"}, http.StatusBadRequest},
		{"空 id 列表", staff, BulkApproveResourceAppeals, []string{"  ", ""}, http.StatusBadRequest},
	}
	for _, tc := range cases {
		_, err := svc.BulkApprove(tc.actor, tc.resource, tc.ids)
		if err == nil {
			t.Fatalf("%s：应该被拒绝", tc.name)
		}
		assertAppErrorStatus(t, err, tc.status)
	}

	// 101 条（去重后仍超限）：上限与批量删除 / 撤销共用 100。
	over := make([]string, 0, bulkDeleteMax+1)
	for i := 0; i <= bulkDeleteMax; i++ {
		over = append(over, fmt.Sprintf("a-%03d", i))
	}
	if _, err := svc.BulkApprove(staff, BulkApproveResourceAppeals, over); err == nil {
		t.Fatalf("超过 %d 条应 400", bulkDeleteMax)
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "通过") {
			t.Fatalf("超限文案应说「通过」而不是「删除」：%q", err.Error())
		}
	}
}

// TestBuildAuditSummary 锁死汇总的合并与占位规则（纯函数，不碰数据库）。
func TestBuildAuditSummary(t *testing.T) {
	actors := []auditActorRow{
		{ActorID: "a1", Username: "alice", Count: 5},
		// 同一个 id、另一个名字（改过用户名 / 历史大小写混用）：按 id 合并，计数相加。
		{ActorID: "a1", Username: "Alice", Count: 2},
		// 无主体（脚本写的审计）：必须落成「未知操作人」，而不是一列空白。
		{ActorID: "", Username: "", Count: 1},
	}
	actions := []auditKeyRow{
		{Key: "user.update", Count: 4},
		{Key: " user.update ", Count: 1},
		{Key: "", Count: 2},
	}
	targets := []auditKeyRow{
		{Key: "user", Count: 6},
		{Key: "", Count: 1},
	}

	summary := buildAuditSummary(7, 10, actors, actions, targets, 12)
	if summary.Days != 7 || summary.Limit != 10 {
		t.Fatalf("days/limit 应原样回填：%d/%d", summary.Days, summary.Limit)
	}
	if summary.Total != 12 {
		t.Fatalf("total 应原样透传，got %d", summary.Total)
	}

	if len(summary.Actors) != 2 {
		t.Fatalf("a1 应合并成一行、匿名一行，got %+v", summary.Actors)
	}
	if summary.Actors[0].ActorID != "a1" || summary.Actors[0].Username != "alice" ||
		summary.Actors[0].Count != 7 {
		t.Fatalf("a1 应按 id 合并、计数 7、保留先到的用户名：%+v", summary.Actors[0])
	}
	if summary.Actors[1].Username != auditUnknownActorLabel ||
		summary.Actors[1].ActorID != "" || summary.Actors[1].Count != 1 {
		t.Fatalf("匿名记录应占位「%s」：%+v", auditUnknownActorLabel, summary.Actors[1])
	}

	if len(summary.Actions) != 2 {
		t.Fatalf("动作应合并成两行，got %+v", summary.Actions)
	}
	if summary.Actions[0].Action != "user.update" || summary.Actions[0].Count != 5 {
		t.Fatalf("user.update 应去空白合并为 5 次：%+v", summary.Actions[0])
	}
	if summary.Actions[1].Action != auditUnlabeledLabel || summary.Actions[1].Count != 2 {
		t.Fatalf("空动作应占位「%s」：%+v", auditUnlabeledLabel, summary.Actions[1])
	}

	if len(summary.Targets) != 2 || summary.Targets[0].TargetType != "user" ||
		summary.Targets[0].Count != 6 || summary.Targets[1].TargetType != auditUnlabeledLabel {
		t.Fatalf("对象类型汇总不对：%+v", summary.Targets)
	}

	// limit 在合并之后再截：a1 与匿名两行、limit=1 时只留第一行。
	clipped := buildAuditSummary(7, 1, actors, actions, targets, 12)
	if len(clipped.Actors) != 1 || len(clipped.Actions) != 1 || len(clipped.Targets) != 1 {
		t.Fatalf("limit=1 应三个维度都只留一行：%+v %+v %+v",
			clipped.Actors, clipped.Actions, clipped.Targets)
	}

	// 空输入不回 nil 切片：前端直接遍历，null 会渲染成空白而不是「暂无数据」。
	empty := buildAuditSummary(7, 10, nil, nil, nil, 0)
	if empty.Actors == nil || empty.Actions == nil || empty.Targets == nil {
		t.Fatal("空汇总应回空数组而不是 nil")
	}
}

// TestEncodeAuditCSV 锁死导出列与转义：detail 里的逗号/引号/换行不能把行拆坏。
func TestEncodeAuditCSV(t *testing.T) {
	created := time.Date(2026, 12, 12, 12, 30, 0, 0, time.FixedZone("CST", 8*3600))
	rows := []auditExportRow{
		{
			ActorID:    "0b0f3c1a-1111-2222-3333-444455556666",
			Username:   "alice",
			Action:     "user.update",
			TargetType: "user",
			TargetID:   "u-1",
			Detail:     "备注：a, b",
			CreatedAt:  created,
		},
		{
			// 用户已删：用户名是空，CSV 必须回落到 actor_id 前 8 位。
			ActorID:   "0b0f3c1a-1111-2222-3333-444455556666",
			Username:  "",
			Action:    "admin.bulk_delete",
			Detail:    "第一行\n第二行，带\"引号\"",
			CreatedAt: created,
		},
		{
			// 脚本写的审计：没有 actor_id，用同一个「未知操作人」占位。
			ActorID:   "",
			Username:  "",
			Action:    "backup.restore",
			CreatedAt: created,
		},
	}
	text, err := encodeAuditCSV(rows)
	if err != nil {
		t.Fatalf("编码失败：%v", err)
	}

	reader := csv.NewReader(strings.NewReader(text))
	records, err := reader.ReadAll()
	if err != nil {
		t.Fatalf("导出的 CSV 无法被标准解析器读回：%v", err)
	}
	if len(records) != 4 {
		t.Fatalf("应有一行表头 + 三行数据，got %d 行：%q", len(records), text)
	}
	header := records[0]
	wantHeader := []string{
		"createdAt", "actorUsername", "action", "targetType", "targetId", "detail", "sensitive",
	}
	if len(header) != len(wantHeader) {
		t.Fatalf("表头列数不对：%v", header)
	}
	for i := range wantHeader {
		if header[i] != wantHeader[i] {
			t.Fatalf("表头第 %d 列应为 %q，got %q", i, wantHeader[i], header[i])
		}
	}

	// 时间必须归一成 UTC 的 RFC3339：同一份流水在不同时区导出时列值要一致。
	if records[1][0] != "2026-12-12T04:30:00Z" {
		t.Fatalf("createdAt 应转 UTC RFC3339，got %q", records[1][0])
	}
	// actorUsername 取现查用户名；没有用户名时回落到 actor_id 前 8 位。
	if records[1][1] != "alice" {
		t.Fatalf("现查用户名应写入 actorUsername，got %q", records[1][1])
	}
	if records[2][1] != "0b0f3c1a" {
		t.Fatalf("用户已删时应回落到 actor_id 前 8 位，got %q", records[2][1])
	}
	if records[3][1] != auditUnknownActorLabel {
		t.Fatalf("没有 actor_id 时应占位「%s」，got %q", auditUnknownActorLabel, records[3][1])
	}
	// detail 必须原样回来（逗号、引号、换行都在同一个字段里）。
	if records[1][5] != "备注：a, b" {
		t.Fatalf("第一行 detail 被拆坏了：%q", records[1][5])
	}
	if records[2][5] != "第一行\n第二行，带\"引号\"" {
		t.Fatalf("第二行 detail 被拆坏了：%q", records[2][5])
	}
	// sensitive 第 7 列（v33 · E-5）：admin.bulk_delete / backup.restore 里
	// backup.restore 在清单内，admin.bulk_delete 不在。
	if records[1][6] != "false" {
		t.Fatalf("admin.bulk_delete 的 sensitive 应为 false，got %q", records[1][6])
	}
	if records[3][6] != "true" {
		t.Fatalf("backup.restore 的 sensitive 应为 true，got %q", records[3][6])
	}
	// 行尾统一 \n（不是 \r\n），脚本与 git 才干净可比。
	if strings.Contains(text, "\r\n") {
		t.Fatalf("导出的 CSV 不该使用 CRLF 行尾：%q", text)
	}

	// 文件名只由窗口天数与日期拼装，可直接放进 Content-Disposition。
	if name := auditCSVFilename(30, created); name != "audit-30d-20261212.csv" {
		t.Fatalf("导出文件名不对：%q", name)
	}
}

// TestAuditActionSensitive 钉死 E-5 敏感清单：精确集合、前缀族、
// user.update 带角色 detail 的窄口径。前端 admin/components/sensitiveActions.ts
// 抄的就是这份清单——两边漂移时「页面标 N 条、导出 true 是 M 条」。
func TestAuditActionSensitive(t *testing.T) {
	sensitive := []string{
		"user.password",
		"user.delete",
		"user.suspend",
		"user.resume",
		"backup.restore",
		"settings.update",
		"tournaments.delete",
		"registration.bulk_action",
		"chat.mute",
		"role.create",
		"role.update",
		"permission.set",
		"theme.update",
	}
	for _, action := range sensitive {
		if !auditActionSensitive(action, "") {
			t.Fatalf("%q 应在敏感清单内", action)
		}
	}
	plain := []string{
		"user.update", // 不带角色 detail 的普通资料修改
		"news.create",
		"tournament.update",
		"audit.view",
		"backup.export", // 导出是只读，不敏感
		"",
	}
	for _, action := range plain {
		if auditActionSensitive(action, "") {
			t.Fatalf("%q 不该在敏感清单内", action)
		}
	}
	// user.update + detail 含 role → 敏感；大小写不敏感。
	if !auditActionSensitive("user.update", "role: captain → maintainer") {
		t.Fatal("detail 含 role 的 user.update 应判敏感")
	}
	if !auditActionSensitive("USER.SUSPEND", "") {
		t.Fatal("动作应大小写不敏感")
	}
	if !auditActionSensitive(" user.delete ", "") {
		t.Fatal("动作应去首尾空白")
	}
}

// TestAuditSummaryGuards 锁死审计汇总 / 导出的权限闸门（两条都在查库之前返回）。
//
// 审计里是操作人用户名与动作明细：普通玩家拿到它就能看清「哪个管理员
// 在什么时候改了什么」，因此这两个只读接口仍然只对 staff 开放。
func TestAuditSummaryGuards(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	if _, err := svc.AdminAuditSummary(nil, 7, 10); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.AdminAuditSummary(player, 7, 10); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}

	if _, err := svc.AdminAuditExportCSV(nil, 30, false); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.AdminAuditExportCSV(player, 30, false); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
}

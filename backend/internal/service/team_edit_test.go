package service

import (
	"net/http"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 战队资料编辑的全部规则都压在纯函数上（authorizeTeamEdit 与 teamUpdateColumns
// 及其归一化辅助），所以这里不需要 Postgres：几毫秒跑完，
// 改校验口径时不用起整套集成环境。

// teamStr 取地址的语法糖：UpdateTeamInput 全是 *string，字面量里没法直接取址。
func teamStr(s string) *string { return &s }

func TestNormalizeTeamName(t *testing.T) {
	// v22 起队名只允许 3-24 位英文字母（建队与改名同一口径，见 team.go 的
	// teamNamePattern），所以这里的边界样本全部换成英文；中文 / 数字 / 空格
	// 一律应当被拒，而不是像 v16 那样允许 24 个汉字。
	cases := []struct {
		name string
		in   string
		want string
		code int
	}{
		{"恰好 3 字符", "ABC", "ABC", 0},
		{"去首尾空白", "  TeamAlpha  ", "TeamAlpha", 0},
		{"24 个字母（上界）", strings.Repeat("a", 24), strings.Repeat("a", 24), 0},
		{"25 个字母（越界）", strings.Repeat("a", 25), "", http.StatusBadRequest},
		{"2 字符（下界外）", "AB", "", http.StatusBadRequest},
		{"中文队名（v22 起拒绝）", "Apex战队", "", http.StatusBadRequest},
		{"含数字", "Apex1", "", http.StatusBadRequest},
		{"纯空白", "   ", "", http.StatusBadRequest},
		{"空串", "", "", http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := normalizeTeamName(tc.in)
			wantStatus(t, tc.name, err, tc.code)
			if tc.code == 0 && got != tc.want {
				t.Fatalf("%s: 归一化结果不对，got %q want %q", tc.name, got, tc.want)
			}
		})
	}
}

func TestNormalizeTeamTag(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
		code int
	}{
		{"小写转大写", "apx", "APX", 0},
		{"去空白", " a1 ", "A1", 0},
		{"2 位（下界）", "12", "12", 0},
		{"5 位（上界）", "a1b2c", "A1B2C", 0},
		{"1 位（下界外）", "A", "", http.StatusBadRequest},
		{"6 位（越界）", "ABCDEF", "", http.StatusBadRequest},
		{"带连字符", "A-B", "", http.StatusBadRequest},
		{"带空格", "A B", "", http.StatusBadRequest},
		{"空串", "", "", http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := normalizeTeamTag(tc.in)
			wantStatus(t, tc.name, err, tc.code)
			if tc.code == 0 && got != tc.want {
				t.Fatalf("%s: 归一化结果不对，got %q want %q", tc.name, got, tc.want)
			}
		})
	}
}

// 队徽白名单是唯一挡在 <img src> 前面的校验，伪协议必须在这里就被拒。
func TestNormalizeTeamLogoURL(t *testing.T) {
	exactly512 := "/uploads/" + strings.Repeat("a", 512-len("/uploads/"))
	overlong := exactly512 + "a"

	cases := []struct {
		name string
		in   string
		want string
		code int
	}{
		{"空值表示清空", "", "", 0},
		{"站内上传路径", "/uploads/team/a.png", "/uploads/team/a.png", 0},
		{"去空白后是站内路径", "  /uploads/team/a.png  ", "/uploads/team/a.png", 0},
		{"https 绝对地址", "https://cdn.example.com/a.png", "https://cdn.example.com/a.png", 0},
		{"http 绝对地址", "http://example.com/a.png", "http://example.com/a.png", 0},
		{"512 字符（上界）", exactly512, exactly512, 0},
		{"513 字符（越界）", overlong, "", http.StatusBadRequest},
		{"其它站内目录", "/static/a.png", "", http.StatusBadRequest},
		{"相对路径", "a.png", "", http.StatusBadRequest},
		{"上跳段", "/uploads/../etc/passwd", "", http.StatusBadRequest},
		{"伪协议", "javascript:alert(1)", "", http.StatusBadRequest},
		{"协议相对地址", "//evil.com/a.png", "", http.StatusBadRequest},
		{"非 http(s) 协议", "ftp://example.com/a.png", "", http.StatusBadRequest},
		{"缺主机名", "https://", "", http.StatusBadRequest},
		{"内联数据", "data:image/png;base64,AAAA", "", http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := normalizeTeamLogoURL(tc.in)
			wantStatus(t, tc.name, err, tc.code)
			if tc.code == 0 && got != tc.want {
				t.Fatalf("%s: 归一化结果不对，got %q want %q", tc.name, got, tc.want)
			}
		})
	}
}

func TestNormalizeTeamDescription(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
		code int
	}{
		{"空串", "", "", 0},
		{"去首尾空白", "  我们是社区队  ", "我们是社区队", 0},
		{"280 个汉字（上界）", strings.Repeat("字", 280), strings.Repeat("字", 280), 0},
		{"281 个汉字（越界）", strings.Repeat("字", 281), "", http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := normalizeTeamDescription(tc.in)
			wantStatus(t, tc.name, err, tc.code)
			if tc.code == 0 && got != tc.want {
				t.Fatalf("%s: 归一化结果不对，got %q want %q", tc.name, got, tc.want)
			}
		})
	}
}

// 非队长判定：队长身份只认 teams.captain_id，队员/外人都不能改资料。
func TestAuthorizeTeamEdit(t *testing.T) {
	team := &model.Team{
		ID:        "team-1",
		Name:      "Apex",
		Tag:       "APX",
		CaptainID: "user-captain",
		Members: []model.TeamMember{
			{UserID: "user-captain", Role: model.MemberCaptain},
			{UserID: "user-member", Role: model.MemberMember},
		},
	}

	cases := []struct {
		name    string
		team    *model.Team
		actorID string
		want    int
	}{
		{"队长本人", team, "user-captain", 0},
		{"普通队员", team, "user-member", http.StatusForbidden},
		{"路人", team, "user-stranger", http.StatusForbidden},
		{"空 actorID", team, "", http.StatusUnauthorized},
		{"纯空白 actorID", team, "   ", http.StatusUnauthorized},
		{"战队不存在", nil, "user-captain", http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, authorizeTeamEdit(tc.team, tc.actorID), tc.want)
		})
	}
}

// 空 patch：一个字段都没传，不该产生任何写入（UpdateTeam 会直接回当前视图）。
func TestTeamUpdateColumnsEmptyPatch(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", LogoURL: "/uploads/t/a.png", Description: "老简介"}

	columns, err := teamUpdateColumns(team, UpdateTeamInput{})
	if err != nil {
		t.Fatalf("空 patch 不该报错：%v", err)
	}
	if len(columns) != 0 {
		t.Fatalf("空 patch 不该产生写入列：%v", columns)
	}
}

// 提交原值等于没改：既不该写库，也不该被自己的队名判成重名冲突。
func TestTeamUpdateColumnsUnchangedValues(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", LogoURL: "/uploads/t/a.png", Description: "老简介"}

	columns, err := teamUpdateColumns(team, UpdateTeamInput{
		Name:        teamStr("  Apex  "), // 去空白后与现值一致
		Tag:         teamStr("apx"),      // 转大写后与现值一致
		LogoURL:     teamStr("/uploads/t/a.png"),
		Description: teamStr("老简介"),
	})
	if err != nil {
		t.Fatalf("原值提交不该报错：%v", err)
	}
	if len(columns) != 0 {
		t.Fatalf("原值提交不该产生写入列：%v", columns)
	}
}

func TestTeamUpdateColumnsChangedValues(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", LogoURL: "/uploads/t/a.png", Description: "老简介"}

	columns, err := teamUpdateColumns(team, UpdateTeamInput{
		Name:        teamStr("  TeamAlpha "),
		Tag:         teamStr("ax2"),
		Description: teamStr("新简介"),
	})
	if err != nil {
		t.Fatalf("合法改动不该报错：%v", err)
	}
	if got, want := columns["name"], "TeamAlpha"; got != want {
		t.Fatalf("队名列不对：got %v want %v", got, want)
	}
	if got, want := columns["tag"], "AX2"; got != want {
		t.Fatalf("标签列不对：got %v want %v", got, want)
	}
	if got, want := columns["description"], "新简介"; got != want {
		t.Fatalf("简介列不对：got %v want %v", got, want)
	}
	// 没传的字段不该出现在载荷里（否则等于把它重置成零值）。
	if _, ok := columns["logo_url"]; ok {
		t.Fatalf("未传的队徽不该被写入：%v", columns)
	}
}

// 清空队徽 / 清空简介必须真的落库，不能被「零值跳过」吞掉。
func TestTeamUpdateColumnsClearsOptionalFields(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", LogoURL: "/uploads/t/a.png", Description: "老简介"}

	columns, err := teamUpdateColumns(team, UpdateTeamInput{
		LogoURL:     teamStr("   "),
		Description: teamStr(""),
	})
	if err != nil {
		t.Fatalf("清空字段不该报错：%v", err)
	}
	if logo, ok := columns["logo_url"]; !ok || logo != "" {
		t.Fatalf("清空队徽应写入空串：%v", columns)
	}
	if desc, ok := columns["description"]; !ok || desc != "" {
		t.Fatalf("清空简介应写入空串：%v", columns)
	}
}

// 任一字段非法就整包拒绝：不能出现「队名改了、标签没改」的半写状态。
func TestTeamUpdateColumnsRejectsInvalidPatch(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", LogoURL: "/uploads/t/a.png", Description: "老简介"}

	cases := []struct {
		name string
		in   UpdateTeamInput
	}{
		{"队名过短", UpdateTeamInput{Name: teamStr("AB"), Tag: teamStr("AX2")}},
		{"标签含非法字符", UpdateTeamInput{Name: teamStr("新队名"), Tag: teamStr("A-B")}},
		{"队徽伪协议", UpdateTeamInput{LogoURL: teamStr("javascript:alert(1)")}},
		{"简介超长", UpdateTeamInput{Description: teamStr(strings.Repeat("字", 281))}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			columns, err := teamUpdateColumns(team, tc.in)
			if err == nil {
				t.Fatalf("%s: 应报错，实际放行：%v", tc.name, columns)
			}
			if got := AsAppError(err).Status; got != http.StatusBadRequest {
				t.Fatalf("%s: 应为 400，实际 %d（%v）", tc.name, got, err)
			}
			if columns != nil {
				t.Fatalf("%s: 出错时不该返回写入列：%v", tc.name, columns)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// 退出 / 注销资格矩阵
// ---------------------------------------------------------------------------
//
// 两个出口都是不可逆的写操作，所以矩阵逐格钉死：
// 队员不能注销整支队，队长不能丢下队伍走人（先转让 / 或者自己注销），
// 队名不符与「还有未结束的报名」各给一句能照做的 400 / 409。

// teamWithMembers 是退出 / 注销矩阵共用的战队骨架。
func teamWithMembers() *model.Team {
	return &model.Team{
		ID:        "team-1",
		Name:      "Apex",
		Tag:       "APX",
		CaptainID: "user-captain",
		Members: []model.TeamMember{
			{UserID: "user-captain", Role: model.MemberCaptain},
			{UserID: "user-member", Role: model.MemberMember},
			{UserID: "user-sub", Role: model.MemberSub},
		},
	}
}

// 退出：只有本队「非队长」可以。队长必须先转让，提示里要能直接读到
// 「队长请先转让队长」这句 —— 前端与文档都按这句话做引导。
func TestAuthorizeTeamLeave(t *testing.T) {
	team := teamWithMembers()

	cases := []struct {
		name     string
		team     *model.Team
		actorID  string
		want     int
		contains string
	}{
		{"普通队员可以退出", team, "user-member", 0, ""},
		{"替补也可以退出", team, "user-sub", 0, ""},
		{
			"队长必须先转让",
			team,
			"user-captain",
			http.StatusConflict,
			"队长请先转让队长",
		},
		{"非成员不能退出", team, "user-stranger", http.StatusForbidden, ""},
		{"空 actorID 未登录", team, "", http.StatusUnauthorized, ""},
		{"纯空白 actorID 未登录", team, "   ", http.StatusUnauthorized, ""},
		{"战队不存在", nil, "user-member", http.StatusNotFound, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := authorizeTeamLeave(teamLeaveFacts{Team: tc.team, ActorID: tc.actorID})
			wantStatus(t, tc.name, err, tc.want)
			if tc.contains != "" && (err == nil || !strings.Contains(err.Error(), tc.contains)) {
				t.Fatalf("%s: 错误里应包含 %q，实际 %v", tc.name, tc.contains, err)
			}
		})
	}
}

// 注销：只有队长、队名完全一致、且没有未结束的报名。
func TestAuthorizeTeamDissolve(t *testing.T) {
	team := teamWithMembers()

	cases := []struct {
		name     string
		team     *model.Team
		actorID  string
		confirm  string
		openRegs int64
		want     int
	}{
		{"队长 + 队名一致", team, "user-captain", "Apex", 0, 0},
		{"普通队员不能注销", team, "user-member", "Apex", 0, http.StatusForbidden},
		{"替补不能注销", team, "user-sub", "Apex", 0, http.StatusForbidden},
		{"非成员不能注销", team, "user-stranger", "Apex", 0, http.StatusForbidden},
		{"队名不符", team, "user-captain", "Apexx", 0, http.StatusBadRequest},
		{"漏一个字母", team, "user-captain", "Ape", 0, http.StatusBadRequest},
		{"空队名", team, "user-captain", "", 0, http.StatusBadRequest},
		{"还有未结束的报名", team, "user-captain", "Apex", 1, http.StatusConflict},
		{"空 actorID 未登录", team, "", "Apex", 0, http.StatusUnauthorized},
		{"战队不存在", nil, "user-captain", "Apex", 0, http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, authorizeTeamDissolve(teamDissolveFacts{
				Team:              tc.team,
				ActorID:           tc.actorID,
				ConfirmName:       tc.confirm,
				OpenRegistrations: tc.openRegs,
			}), tc.want)
		})
	}
}

// 确认队名：去首尾空白后必须一字不差。大小写不敏感 / 前缀匹配都会
// 把「防误点」重新放开，而注销不可撤销。
func TestTeamNameConfirmed(t *testing.T) {
	cases := []struct {
		name    string
		team    string
		confirm string
		want    bool
	}{
		{"完全一致", "Apex", "Apex", true},
		{"粘贴时带首尾空白", "Apex", "  Apex  ", true},
		{"大小写不一致", "Apex", "apex", false},
		{"少一个字母", "Apex", "Ape", false},
		{"多一个字母", "Apex", "Apexx", false},
		{"空确认", "Apex", "", false},
		{"纯空白确认", "Apex", "   ", false},
		{"队名为空时不能靠空确认通过", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := teamNameConfirmed(tc.team, tc.confirm); got != tc.want {
				t.Fatalf("%s: teamNameConfirmed(%q,%q) = %v，want %v",
					tc.name, tc.team, tc.confirm, got, tc.want)
			}
		})
	}
}

// 报名是否「还没结束」：pending / confirmed / waitlist 挡注销，
// withdrawn / disqualified 是终态，队伍只剩历史记录时可以注销。
func TestRegistrationStatusOpen(t *testing.T) {
	cases := []struct {
		name   string
		status model.RegistrationStatus
		want   bool
	}{
		{"待处理", model.RegPending, true},
		{"已转正", model.RegConfirmed, true},
		{"候补中", model.RegWaitlist, true},
		{"已退赛", model.RegWithdrawn, false},
		{"已判负", model.RegDisqualified, false},
		{"未知状态按结束处理", model.RegistrationStatus("unknown"), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := registrationStatusOpen(tc.status); got != tc.want {
				t.Fatalf("%s: registrationStatusOpen(%q) = %v，want %v",
					tc.name, tc.status, got, tc.want)
			}
		})
	}
}

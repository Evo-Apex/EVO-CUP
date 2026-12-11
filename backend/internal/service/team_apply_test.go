package service

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 申请制入队 + 战队审核的全部规则都压在纯函数上（normalizeTeamName /
// authorizeTeamApplication / authorizeTeamApplicationReview / memberRoleForJoin /
// adminTeamPatchColumns），所以这里不需要 Postgres：几毫秒跑完整套矩阵，
// 改口径时不用起集成环境。
//
// 这些断言存在的意义：队长审批链路的每个漏判都只表现为「线上某个按钮点了没反应」，
// 排查成本远高于在这里写一条断言。

// approvedPlayer 构造一个「已通过赛事资料审核」的选手。
func approvedPlayer(id string) *model.User {
	return &model.User{ID: id, Username: "user-" + id, Nickname: "昵称-" + id, VerifyStatus: model.VerifyApproved}
}

// approvedTeam 构造一支已通过审核、带 n 名成员的战队。
func approvedTeam(id, name string, starters, subs int) *model.Team {
	members := make([]model.TeamMember, 0, starters+subs)
	for i := 0; i < starters; i++ {
		members = append(members, model.TeamMember{UserID: "s" + string(rune('a'+i)), Role: model.MemberMember})
	}
	for i := 0; i < subs; i++ {
		members = append(members, model.TeamMember{UserID: "b" + string(rune('a'+i)), Role: model.MemberSub})
	}
	return &model.Team{ID: id, Name: name, Tag: "APX", VerifyStatus: model.VerifyApproved, Members: members}
}

// 建队队名：3-24 位纯英文字母。这一条是 v22 收紧的核心，边界逐个钉住。
// （队名归一化的常规用例在 team_edit_test.go，这里只钉 v22 新增的字母约束）
func TestNormalizeTeamNameLettersOnly(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
		code int
	}{
		{"3 个字母（下界）", "ABC", "ABC", 0},
		{"24 个字母（上界）", strings.Repeat("a", 24), strings.Repeat("a", 24), 0},
		{"去首尾空白", "  Apex  ", "Apex", 0},
		{"大小写混排", "ApexNexus", "ApexNexus", 0},
		{"2 个字母（下界外）", "AB", "", http.StatusBadRequest},
		{"25 个字母（越界）", strings.Repeat("a", 25), "", http.StatusBadRequest},
		{"含数字", "Apex1", "", http.StatusBadRequest},
		{"含中文", "Apex战队", "", http.StatusBadRequest},
		{"含空格", "Apex Team", "", http.StatusBadRequest},
		{"含中划线", "Apex-Nexus", "", http.StatusBadRequest},
		{"含下划线", "Apex_Nexus", "", http.StatusBadRequest},
		{"空串", "", "", http.StatusBadRequest},
		{"纯空白", "   ", "", http.StatusBadRequest},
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

// 缩写口径保持 v16 的 2-5 位大写字母或数字，申请制不改它。
func TestTeamTagPatternUnchanged(t *testing.T) {
	ok := []string{"A1", "APX", "A1B2C", "12"}
	bad := []string{"", "A", "ABCDEF", "A-B", "A B", "apx!"}
	for _, tag := range ok {
		if !teamTagPattern.MatchString(tag) {
			t.Fatalf("%q 应合法", tag)
		}
	}
	for _, tag := range bad {
		if teamTagPattern.MatchString(tag) {
			t.Fatalf("%q 应非法", tag)
		}
	}
	// normalizeTeamTag 负责转大写与去空白：小写输入不该被判成非法。
	if got, err := normalizeTeamTag(" apx "); err != nil || got != "APX" {
		t.Fatalf("小写缩写应归一为 APX，got %q err %v", got, err)
	}
}

// 申请资格矩阵：未登录 / 选手未审核 / 已在队 / 战队未审核 / 满员 / 重复申请。
func TestAuthorizeTeamApplication(t *testing.T) {
	player := approvedPlayer("u1")
	fullTeam := approvedTeam("team-full", "FullSquad", 3, 1)
	mine := &model.Team{ID: "team-mine", Name: "OldTeam", VerifyStatus: model.VerifyApproved}

	cases := []struct {
		name string
		f    teamApplyFacts
		code int
	}{
		{
			name: "全部满足",
			f:    teamApplyFacts{Applicant: player, Target: approvedTeam("t1", "Apex", 1, 0)},
			code: 0,
		},
		{
			name: "未登录",
			f:    teamApplyFacts{Applicant: nil, Target: approvedTeam("t1", "Apex", 1, 0)},
			code: http.StatusUnauthorized,
		},
		{
			name: "空用户 ID",
			f:    teamApplyFacts{Applicant: &model.User{ID: "  "}, Target: approvedTeam("t1", "Apex", 1, 0)},
			code: http.StatusUnauthorized,
		},
		{
			name: "选手还没提交审核",
			f: teamApplyFacts{
				Applicant: &model.User{ID: "u1", VerifyStatus: model.VerifyNone},
				Target:    approvedTeam("t1", "Apex", 1, 0),
			},
			code: http.StatusForbidden,
		},
		{
			name: "选手审核被驳回",
			f: teamApplyFacts{
				Applicant: &model.User{ID: "u1", VerifyStatus: model.VerifyRejected},
				Target:    approvedTeam("t1", "Apex", 1, 0),
			},
			code: http.StatusForbidden,
		},
		{
			name: "选手审核待处理",
			f: teamApplyFacts{
				Applicant: &model.User{ID: "u1", VerifyStatus: model.VerifyPending},
				Target:    approvedTeam("t1", "Apex", 1, 0),
			},
			code: http.StatusForbidden,
		},
		{
			name: "已在别的战队",
			f: teamApplyFacts{
				Applicant:   player,
				Target:      approvedTeam("t1", "Apex", 1, 0),
				CurrentTeam: mine,
			},
			code: http.StatusConflict,
		},
		{
			name: "战队还在待审核",
			f: teamApplyFacts{
				Applicant: player,
				Target:    &model.Team{ID: "t1", Name: "Apex", VerifyStatus: model.VerifyPending},
			},
			code: http.StatusConflict,
		},
		{
			name: "战队审核被驳回",
			f: teamApplyFacts{
				Applicant: player,
				Target:    &model.Team{ID: "t1", Name: "Apex", VerifyStatus: model.VerifyRejected},
			},
			code: http.StatusConflict,
		},
		{
			name: "战队未提交审核",
			f: teamApplyFacts{
				Applicant: player,
				Target:    &model.Team{ID: "t1", Name: "Apex", VerifyStatus: model.VerifyNone},
			},
			code: http.StatusConflict,
		},
		{
			name: "战队已满员（3 主力 + 1 替补）",
			f:    teamApplyFacts{Applicant: player, Target: fullTeam},
			code: http.StatusConflict,
		},
		{
			name: "已有待审的重复申请",
			f: teamApplyFacts{
				Applicant:    player,
				Target:       approvedTeam("t1", "Apex", 1, 0),
				PendingCount: 1,
			},
			code: http.StatusConflict,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, authorizeTeamApplication(tc.f), tc.code)
		})
	}
}

// 战队未通过审核的文案必须能被前端直接展示。
func TestAuthorizeTeamApplicationUnapprovedMessage(t *testing.T) {
	err := authorizeTeamApplication(teamApplyFacts{
		Applicant: approvedPlayer("u1"),
		Target:    &model.Team{ID: "t1", Name: "Apex", VerifyStatus: model.VerifyPending},
	})
	if err == nil {
		t.Fatal("未审核战队应拒绝申请")
	}
	if got := AsAppError(err).Message; got != "该战队尚未通过审核" {
		t.Fatalf("文案不对：got %q", got)
	}
}

// 审核动作矩阵：非队长 / 跨队申请 / 重复处理 / 非法动作 / 放行。
func TestAuthorizeTeamApplicationReview(t *testing.T) {
	team := &model.Team{
		ID:        "team-1",
		Name:      "Apex",
		CaptainID: "captain",
		Members:   []model.TeamMember{{UserID: "captain", Role: model.MemberCaptain}},
	}
	pendingApp := &model.TeamApplication{ID: "app-1", TeamID: "team-1", UserID: "u1", Status: teamApplicationPending}
	handledApp := &model.TeamApplication{ID: "app-2", TeamID: "team-1", UserID: "u2", Status: teamApplicationApproved}
	foreignApp := &model.TeamApplication{ID: "app-3", TeamID: "team-2", UserID: "u3", Status: teamApplicationPending}

	cases := []struct {
		name string
		f    teamReviewFacts
		code int
	}{
		{
			name: "队长同意",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: pendingApp, Action: teamApplicationApproved},
			code: 0,
		},
		{
			name: "队长拒绝",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: pendingApp, Action: teamApplicationRejected},
			code: 0,
		},
		{
			name: "未登录",
			f:    teamReviewFacts{Team: team, Application: pendingApp, Action: teamApplicationApproved},
			code: http.StatusUnauthorized,
		},
		{
			name: "普通队员处理",
			f:    teamReviewFacts{Actor: &model.User{ID: "member"}, Team: team, Application: pendingApp, Action: teamApplicationApproved},
			code: http.StatusForbidden,
		},
		{
			name: "路由人处理外队申请",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: foreignApp, Action: teamApplicationApproved},
			code: http.StatusNotFound,
		},
		{
			name: "申请不存在",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: nil, Action: teamApplicationApproved},
			code: http.StatusNotFound,
		},
		{
			name: "战队不存在",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: nil, Application: pendingApp, Action: teamApplicationApproved},
			code: http.StatusNotFound,
		},
		{
			name: "重复处理已通过的申请",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: handledApp, Action: teamApplicationApproved},
			code: http.StatusConflict,
		},
		{
			name: "动作非法",
			f:    teamReviewFacts{Actor: &model.User{ID: "captain"}, Team: team, Application: pendingApp, Action: "maybe"},
			code: http.StatusBadRequest,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, authorizeTeamApplicationReview(tc.f), tc.code)
		})
	}
}

// approve 之后的角色分配：主力位没满就进主力，满了才进替补。
//
// 「2 主力 + 1 替补」这条用例是回归点：按总人数判主力的老逻辑会在这里
// 把新人塞进替补，造出「一队两个替补、主力位空着」的越位阵容。
func TestMemberRoleForJoin(t *testing.T) {
	cases := []struct {
		name    string
		members []model.TeamMember
		want    model.MemberRole
	}{
		{"空队（队长还没算进来）", nil, model.MemberMember},
		{"1 名主力", []model.TeamMember{{Role: model.MemberMember}}, model.MemberMember},
		{"2 名主力", []model.TeamMember{{Role: model.MemberMember}, {Role: model.MemberMember}}, model.MemberMember},
		{
			name: "2 名主力 + 1 名替补（替补位已占，应补主力）",
			members: []model.TeamMember{
				{Role: model.MemberMember}, {Role: model.MemberMember}, {Role: model.MemberSub},
			},
			want: model.MemberMember,
		},
		{
			name:    "3 名主力（满编，只能替补）",
			members: []model.TeamMember{{Role: model.MemberMember}, {Role: model.MemberMember}, {Role: model.MemberMember}},
			want:    model.MemberSub,
		},
		{
			name: "队长 + 2 主力（队长占主力位）",
			members: []model.TeamMember{
				{Role: model.MemberCaptain}, {Role: model.MemberMember}, {Role: model.MemberMember},
			},
			want: model.MemberSub,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := memberRoleForJoin(tc.members); got != tc.want {
				t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
			}
		})
	}
}

// 前端按钮传 approve，脚本按状态传 approved，两种写法都要能吃。
func TestNormalizeTeamApplicationAction(t *testing.T) {
	cases := []struct {
		in   string
		want string
		code int
	}{
		{"approve", teamApplicationApproved, 0},
		{" APPROVED ", teamApplicationApproved, 0},
		{"accept", teamApplicationApproved, 0},
		{"reject", teamApplicationRejected, 0},
		{"Declined", teamApplicationRejected, 0},
		{"", "", http.StatusBadRequest},
		{"   ", "", http.StatusBadRequest},
		{"maybe", "", http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.in, func(t *testing.T) {
			got, err := normalizeTeamApplicationAction(tc.in)
			wantStatus(t, tc.in, err, tc.code)
			if tc.code == 0 && got != tc.want {
				t.Fatalf("%q: got %q want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestTeamApplicationStatusFilter(t *testing.T) {
	cases := []struct {
		name      string
		in        string
		want      string
		hasFilter bool
		code      int
	}{
		{"不传等于全部", "", "", false, 0},
		{"all 等于全部", " ALL ", "", false, 0},
		{"pending", "pending", teamApplicationPending, true, 0},
		{"approved", "APPROVED", teamApplicationApproved, true, 0},
		{"rejected", "rejected", teamApplicationRejected, true, 0},
		{"未知状态", "waiting", "", false, http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, hasFilter, err := teamApplicationStatusFilter(tc.in)
			wantStatus(t, tc.name, err, tc.code)
			if tc.code != 0 {
				return
			}
			if got != tc.want || hasFilter != tc.hasFilter {
				t.Fatalf("%s: got (%q,%v) want (%q,%v)", tc.name, got, hasFilter, tc.want, tc.hasFilter)
			}
		})
	}
}

// 后台改审核结论：通过要写 verified_at / verified_by，驳回要把它们清掉，
// 否则前端会把一支刚被驳回的队显示成「已认证」。
func TestAdminTeamPatchColumnsVerifyStatus(t *testing.T) {
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX", VerifyStatus: model.VerifyPending}
	now := time.Date(2026, 12, 12, 6, 0, 0, 0, time.UTC)
	approved := "approved"

	columns, changed, err := adminTeamPatchColumns(team, AdminTeamPatch{VerifyStatus: &approved}, "staff-1", now)
	if err != nil {
		t.Fatalf("通过审核不该报错：%v", err)
	}
	if !changed {
		t.Fatal("审核结论变化应标记 changed，否则队长收不到通知")
	}
	if got := columns["verify_status"]; got != model.VerifyApproved {
		t.Fatalf("verify_status 列不对：%v", got)
	}
	if got, _ := columns["verified_at"].(time.Time); !got.Equal(now) {
		t.Fatalf("verified_at 应写当前时间，got %v", columns["verified_at"])
	}
	if got := columns["verified_by"]; got != "staff-1" {
		t.Fatalf("verified_by 应写操作人，got %v", got)
	}

	// 已经有认证时间的队伍被驳回：两个认证列必须显式写 NULL。
	verifiedTeam := &model.Team{ID: "team-2", Name: "Apex", Tag: "APX", VerifyStatus: model.VerifyApproved}
	rejected := "rejected"
	columns, changed, err = adminTeamPatchColumns(verifiedTeam, AdminTeamPatch{VerifyStatus: &rejected}, "staff-1", now)
	if err != nil || !changed {
		t.Fatalf("驳回应放行并标记 changed：err=%v changed=%v", err, changed)
	}
	if v, ok := columns["verified_at"]; !ok || v != nil {
		t.Fatalf("驳回应把 verified_at 写 NULL：%v", columns)
	}
	if v, ok := columns["verified_by"]; !ok || v != nil {
		t.Fatalf("驳回应把 verified_by 写 NULL：%v", columns)
	}
}

// 后台 patch 的其余字段：空 patch 不写库、未变的值不写库、非法值整包拒绝。
func TestAdminTeamPatchColumnsFields(t *testing.T) {
	team := &model.Team{
		ID: "team-1", Name: "Apex", Tag: "APX",
		LogoURL: "/uploads/t/a.png", Description: "老简介",
		VerifyStatus: model.VerifyPending, VerifyNote: "旧理由",
	}
	now := time.Now().UTC()

	columns, changed, err := adminTeamPatchColumns(team, AdminTeamPatch{}, "staff-1", now)
	if err != nil || changed || len(columns) != 0 {
		t.Fatalf("空 patch 不该产生写入：columns=%v changed=%v err=%v", columns, changed, err)
	}

	sameStatus := "pending"
	columns, changed, err = adminTeamPatchColumns(team, AdminTeamPatch{VerifyStatus: &sameStatus}, "staff-1", now)
	if err != nil || changed || len(columns) != 0 {
		t.Fatalf("原值提交不该产生写入：columns=%v changed=%v err=%v", columns, changed, err)
	}

	newName := "  ApexNexus  "
	columns, _, err = adminTeamPatchColumns(team, AdminTeamPatch{Name: &newName}, "staff-1", now)
	if err != nil {
		t.Fatalf("合法队名不该报错：%v", err)
	}
	if got := columns["name"]; got != "ApexNexus" {
		t.Fatalf("队名归一化不对：%v", got)
	}

	badCases := []struct {
		name  string
		patch AdminTeamPatch
	}{
		{"队名含中文", AdminTeamPatch{Name: teamStr("Apex战队")}},
		{"队名带数字", AdminTeamPatch{Name: teamStr("Apex1")}},
		{"缩写含连字符", AdminTeamPatch{Tag: teamStr("A-B")}},
		{"队徽伪协议", AdminTeamPatch{LogoURL: teamStr("javascript:alert(1)")}},
		{"简介超长", AdminTeamPatch{Description: teamStr(strings.Repeat("字", 281))}},
		{"审核备注超长", AdminTeamPatch{VerifyNote: teamStr(strings.Repeat("字", 301))}},
		{"未知审核状态", AdminTeamPatch{VerifyStatus: teamStr("frozen")}},
		{"空审核状态", AdminTeamPatch{VerifyStatus: teamStr("  ")}},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			columns, _, err := adminTeamPatchColumns(team, tc.patch, "staff-1", now)
			if err == nil {
				t.Fatalf("%s: 应报错，实际放行：%v", tc.name, columns)
			}
			if got := AsAppError(err).Status; got != http.StatusBadRequest {
				t.Fatalf("%s: 应为 400，实际 %d（%v）", tc.name, got, err)
			}
		})
	}
}

// 申请视图只暴露最小字段：昵称回落用户名，段位带中文标签，审核状态原样给前端。
func TestTeamApplicationView(t *testing.T) {
	app := &model.TeamApplication{
		ID:        "app-1",
		TeamID:    "team-1",
		UserID:    "u1",
		Message:   "想和你们一起打 ALGS",
		Status:    teamApplicationPending,
		CreatedAt: time.Now().UTC(),
	}
	team := &model.Team{ID: "team-1", Name: "Apex", Tag: "APX"}
	applicant := &model.User{
		ID:       "u1",
		Username: "fallback-name",
		RankTier: model.RankDiamond,
		// 昵称留空：老账号还没填昵称时，列表里不能出现一列空白。
		VerifyStatus: model.VerifyApproved,
	}

	view := teamApplicationView(app, applicant, team)
	if view.Nickname != "fallback-name" {
		t.Fatalf("昵称应回落到用户名，got %q", view.Nickname)
	}
	if view.RankTier != "diamond" || view.RankTierLabel != "钻石" {
		t.Fatalf("段位字段不对：%q / %q", view.RankTier, view.RankTierLabel)
	}
	if view.VerifyStatus != "approved" {
		t.Fatalf("审核状态不对：%q", view.VerifyStatus)
	}
	if view.Team == nil || view.Team.Name != "Apex" {
		t.Fatalf("战队摘要缺失：%+v", view.Team)
	}

	// 关联被删掉时视图不能 panic：历史数据里 User / Team 可能是空的。
	if view := teamApplicationView(app, nil, nil); view == nil || view.Nickname != "" {
		t.Fatalf("空关联应回空视图：%+v", view)
	}
}

package service

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 建队与战队审核的规则都压在纯函数上（normalizeTeamName / adminTeamPatchColumns），
// 所以这里不需要 Postgres：几毫秒跑完整套矩阵，改口径时不用起集成环境。
// （申请制入队 2026-12-15 整套删掉了，原来测它的几组也一起删了。）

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

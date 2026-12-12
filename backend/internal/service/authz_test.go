package service

import (
	"net/http"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 权限规则的单元测试：只构造内存模型，不起数据库。
// 每条断言对应 docs/SECURITY.md 里「权限矩阵」的一格。

func testTeam() *model.Team {
	return &model.Team{
		ID:        "team-1",
		Name:      "Nexus",
		Tag:       "NEX",
		CaptainID: "user-captain",
		Members: []model.TeamMember{
			{TeamID: "team-1", UserID: "user-captain", Role: model.MemberCaptain},
			{TeamID: "team-1", UserID: "user-member", Role: model.MemberMember},
			{TeamID: "team-1", UserID: "user-sub", Role: model.MemberSub},
		},
	}
}

func wantStatus(t *testing.T, label string, err error, want int) {
	t.Helper()
	if want == 0 {
		if err != nil {
			t.Fatalf("%s: 应放行，实际 %v", label, err)
		}
		return
	}
	if err == nil {
		t.Fatalf("%s: 应返回 %d，实际放行", label, want)
	}
	if got := AsAppError(err).Status; got != want {
		t.Fatalf("%s: 应返回 %d，实际 %d（%v）", label, want, got, err)
	}
}

// TestPlayerCannotModifyOthersTeam 覆盖「不能改他人队伍」：
// 普通队员既不能改队内角色，也不能把别人踢出去（含队长）。
func TestPlayerCannotModifyOthersTeam(t *testing.T) {
	team := testTeam()

	// 角色调整：只有队长可以。
	wantStatus(t, "队长改角色", AuthorizeTeamRoleChange(team, "user-captain"), 0)
	wantStatus(t, "普通队员改角色", AuthorizeTeamRoleChange(team, "user-member"), http.StatusForbidden)
	wantStatus(t, "替补改角色", AuthorizeTeamRoleChange(team, "user-sub"), http.StatusForbidden)
	wantStatus(t, "路人改角色", AuthorizeTeamRoleChange(team, "user-stranger"), http.StatusForbidden)
	wantStatus(t, "未登录改角色", AuthorizeTeamRoleChange(team, ""), http.StatusUnauthorized)
	wantStatus(t, "战队不存在", AuthorizeTeamRoleChange(nil, "user-captain"), http.StatusNotFound)

	// 移除成员：队长可移除任何人，队员只能退自己。
	wantStatus(t, "队长踢人", AuthorizeTeamMemberRemoval(team, "user-captain", "user-member"), 0)
	wantStatus(t, "队员自己退队", AuthorizeTeamMemberRemoval(team, "user-member", "user-member"), 0)
	wantStatus(t, "队员踢别人", AuthorizeTeamMemberRemoval(team, "user-member", "user-sub"), http.StatusForbidden)
	wantStatus(t, "队员踢队长", AuthorizeTeamMemberRemoval(team, "user-member", "user-captain"), http.StatusForbidden)
	wantStatus(t, "路人踢人", AuthorizeTeamMemberRemoval(team, "user-stranger", "user-member"), http.StatusForbidden)
	wantStatus(t, "队长踢外人", AuthorizeTeamMemberRemoval(team, "user-captain", "user-stranger"), http.StatusNotFound)
}

// TestOnlyCaptainCanRegister 覆盖「非队长不能报名」。
func TestOnlyCaptainCanRegister(t *testing.T) {
	team := testTeam()
	captain := &model.User{ID: "user-captain", Role: model.RolePlayer}
	member := &model.User{ID: "user-member", Role: model.RolePlayer}

	wantStatus(t, "队长报名", AuthorizeTournamentRegistration(team, captain), 0)
	wantStatus(t, "队员报名", AuthorizeTournamentRegistration(team, member), http.StatusForbidden)
	wantStatus(t, "未登录报名", AuthorizeTournamentRegistration(team, nil), http.StatusUnauthorized)
	wantStatus(t, "队伍不存在", AuthorizeTournamentRegistration(nil, captain), http.StatusNotFound)
}

// TestNoRoomCodeBeforeCheckin 覆盖「未签到不能拿房间码」。
func TestNoRoomCodeBeforeCheckin(t *testing.T) {
	user := &model.User{ID: "user-captain", Role: model.RolePlayer}

	notCheckedIn := &model.Registration{
		ID: "reg-1", TeamID: "team-1", Status: model.RegConfirmed, IsCheckedIn: false, Team: testTeam(),
	}
	checkedIn := &model.Registration{
		ID: "reg-1", TeamID: "team-1", Status: model.RegConfirmed, IsCheckedIn: true, Team: testTeam(),
	}
	waitlistButChecked := &model.Registration{
		ID: "reg-2", TeamID: "team-1", Status: model.RegWaitlist, IsCheckedIn: true, Team: testTeam(),
	}

	wantStatus(t, "未签到拿房间码", AuthorizeRoomCode(notCheckedIn, user, true), http.StatusForbidden)
	wantStatus(t, "候补拿房间码", AuthorizeRoomCode(waitlistButChecked, user, true), http.StatusForbidden)
	wantStatus(t, "已签到但未解锁", AuthorizeRoomCode(checkedIn, user, false), http.StatusForbidden)
	wantStatus(t, "已签到且已解锁", AuthorizeRoomCode(checkedIn, user, true), 0)
	wantStatus(t, "没有报名", AuthorizeRoomCode(nil, user, true), http.StatusForbidden)
	wantStatus(t, "未登录", AuthorizeRoomCode(checkedIn, nil, true), http.StatusUnauthorized)
}

// TestCheckinWindowAndIdentity 覆盖签到的时间窗与身份。
func TestCheckinWindowAndIdentity(t *testing.T) {
	startsAt := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	tournament := &model.Tournament{
		ID:              "t1",
		Status:          model.TStatusCheckin,
		StartsAt:        startsAt,
		CheckinOpensAt:  startsAt.Add(-checkinLead),
		CheckinClosesAt: startsAt.Add(-checkinCutoff),
	}

	wantStatus(t, "窗口开启前", AuthorizeCheckinWindow(tournament, startsAt.Add(-2*time.Hour)), http.StatusConflict)
	wantStatus(t, "窗口内", AuthorizeCheckinWindow(tournament, startsAt.Add(-10*time.Minute)), 0)
	wantStatus(t, "开赛后", AuthorizeCheckinWindow(tournament, startsAt.Add(time.Minute)), http.StatusConflict)

	draft := *tournament
	draft.Status = model.TStatusRegistering
	wantStatus(t, "未开放签到", AuthorizeCheckinWindow(&draft, startsAt.Add(-10*time.Minute)), http.StatusConflict)
	wantStatus(t, "赛事不存在", AuthorizeCheckinWindow(nil, startsAt), http.StatusNotFound)

	captain := &model.User{ID: "user-captain", Role: model.RolePlayer}
	member := &model.User{ID: "user-member", Role: model.RolePlayer}
	confirmed := &model.Registration{Status: model.RegConfirmed, Team: testTeam()}
	waitlist := &model.Registration{Status: model.RegWaitlist, Team: testTeam()}

	wantStatus(t, "队长签到", AuthorizeCheckin(confirmed, captain), 0)
	wantStatus(t, "队员签到", AuthorizeCheckin(confirmed, member), http.StatusForbidden)
	wantStatus(t, "候补签到", AuthorizeCheckin(waitlist, captain), http.StatusConflict)
	wantStatus(t, "没报名签到", AuthorizeCheckin(nil, captain), http.StatusNotFound)
	wantStatus(t, "未登录签到", AuthorizeCheckin(confirmed, nil), http.StatusUnauthorized)
}

// TestOnlyCaptainCanPickPOI 覆盖「非队长不能选点」。
func TestOnlyCaptainCanPickPOI(t *testing.T) {
	team := testTeam()

	wantStatus(t, "当前顺位队长选点",
		AuthorizeDropPick(dropPhasePicking, "team-1", "team-1", "user-captain", team), 0)
	wantStatus(t, "当前顺位普通队员选点",
		AuthorizeDropPick(dropPhasePicking, "team-1", "team-1", "user-member", team), http.StatusForbidden)
	wantStatus(t, "不是我队顺位",
		AuthorizeDropPick(dropPhasePicking, "team-2", "team-1", "user-captain", team), http.StatusForbidden)
	wantStatus(t, "选点已结束",
		AuthorizeDropPick(dropPhaseComplete, "", "team-1", "user-captain", team), http.StatusConflict)
	wantStatus(t, "没有顺位队伍",
		AuthorizeDropPick(dropPhasePicking, "", "", "user-captain", team), http.StatusConflict)
	wantStatus(t, "未登录选点",
		AuthorizeDropPick(dropPhasePicking, "team-1", "team-1", "", team), http.StatusUnauthorized)
}

// TestSpectatorAndParticipantMutuallyExclusive 覆盖「观战参赛互斥」的双向闸门。
func TestSpectatorAndParticipantMutuallyExclusive(t *testing.T) {
	// 正向：已通过观战的队伍成员不能再报名参赛。
	wantStatus(t, "无观战记录可报名", AuthorizeRegisterAsParticipant(0), 0)
	wantStatus(t, "队里有观战者", AuthorizeRegisterAsParticipant(1), http.StatusConflict)
	wantStatus(t, "队里有多名观战者", AuthorizeRegisterAsParticipant(3), http.StatusConflict)

	// 反向：已参赛的人不能再申请观战。
	wantStatus(t, "未参赛可申请观战", AuthorizeSpectatorApply(0), 0)
	wantStatus(t, "已参赛申请观战", AuthorizeSpectatorApply(1), http.StatusConflict)
}

// TestAdminOnlyForBackofficeWrites 覆盖「player 不能访问 admin」的服务层第二道闸。
func TestAdminOnlyForBackofficeWrites(t *testing.T) {
	player := &model.User{ID: "u1", Role: model.RolePlayer}
	admin := &model.User{ID: "u2", Role: model.RoleAdmin}

	if IsAdmin(player) || !IsAdmin(admin) || IsAdmin(nil) {
		t.Fatal("IsAdmin 判定错误")
	}
	wantStatus(t, "管理员", AuthorizeTournamentAdmin(admin), 0)
	wantStatus(t, "普通玩家", AuthorizeTournamentAdmin(player), http.StatusForbidden)
	wantStatus(t, "未登录", AuthorizeTournamentAdmin(nil), http.StatusUnauthorized)
	wantStatus(t, "空 ID", AuthorizeTournamentAdmin(&model.User{Role: model.RoleAdmin}), http.StatusUnauthorized)
}

// TestRequireAdminLegacyGuard 确认老的 RequireAdmin 与新守卫口径一致，
// 避免同一个「是不是管理员」在本仓库出现两套判定。
func TestRequireAdminLegacyGuard(t *testing.T) {
	player := &model.User{ID: "u1", Role: model.RolePlayer}
	admin := &model.User{ID: "u2", Role: model.RoleAdmin}
	wantStatus(t, "RequireAdmin 放行管理员", RequireAdmin(admin), 0)
	wantStatus(t, "RequireAdmin 拒绝玩家", RequireAdmin(player), http.StatusForbidden)
	wantStatus(t, "RequireAdmin 拒绝未登录", RequireAdmin(nil), http.StatusUnauthorized)
}

// TestAuthorizeTargetRank 钉死身份等级闸门（v33 · C2）：
// 维护员拿着 users.password 也不能重置超管密码 —— 目标等级必须严格更低。
func TestAuthorizeTargetRank(t *testing.T) {
	const (
		rankSuper  = 50
		rankStaff  = 40
		rankOrg    = 30
		rankPlayer = 10
	)
	wantStatus(t, "超管改维护员（豁免外也更低）", AuthorizeTargetRank(rankSuper, rankStaff, true), 0)
	wantStatus(t, "超管改超管", AuthorizeTargetRank(rankSuper, rankSuper, true), 0)
	wantStatus(t, "维护员改玩家", AuthorizeTargetRank(rankStaff, rankPlayer, false), 0)
	wantStatus(t, "维护员改组织员", AuthorizeTargetRank(rankStaff, rankOrg, false), 0)
	wantStatus(t, "维护员改维护员（同级互改）", AuthorizeTargetRank(rankStaff, rankStaff, false), http.StatusForbidden)
	wantStatus(t, "维护员改超管（提权链）", AuthorizeTargetRank(rankStaff, rankSuper, false), http.StatusForbidden)
	wantStatus(t, "玩家改玩家", AuthorizeTargetRank(rankPlayer, rankPlayer, false), http.StatusForbidden)
}

// TestRoleRank 钉死等级表：内置五档 + 自建角色按 base 折算 + 未知按 player。
// 用零值 Service（无 DB）：roleDefinition 查不到库时回落代码定义，
// 自建 key 解析不到定义 → player 档，这条兜底也一并锁住。
func TestRoleRank(t *testing.T) {
	svc := &Service{}
	cases := []struct {
		role string
		want int
	}{
		{string(model.RoleAdmin), 50},
		{string(model.RoleMaintainer), 40},
		{string(model.RoleOrganizer), 30},
		{string(model.RoleCaptain), 20},
		{string(model.RolePlayer), 10},
		{" maintainer ", 40}, // 前后空白不改变档位
		{"", 10},             // 空串按最低档
		{"no-such-role", 10}, // 未知角色按 player 兜底
	}
	for _, tc := range cases {
		if got := svc.RoleRank(tc.role); got != tc.want {
			t.Fatalf("RoleRank(%q) = %d，want %d", tc.role, got, tc.want)
		}
	}
}

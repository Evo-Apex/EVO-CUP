package service

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 转会与雇佣兵的规则全部压在纯函数上（authorizeTransferOffer / transferMemberRole /
// buildRegistrationRoster），所以这里不需要 Postgres：几毫秒跑完，
// 改口径时不用起整套集成环境。

// transferTestTeam 造一支队：captainID 是队长，其余的人按主力算。
//
// 不传 memberIDs 时只有队长一人（len(Members)=1），需要「满员」的用例自己传够 4 个人。
func transferTestTeam(id, captainID string, memberIDs ...string) *model.Team {
	team := &model.Team{
		ID:        id,
		Name:      "队-" + id,
		Tag:       "T" + strings.ToUpper(id),
		CaptainID: captainID,
		Members:   make([]model.TeamMember, 0, len(memberIDs)+1),
	}
	team.Members = append(team.Members, model.TeamMember{
		TeamID: id, UserID: captainID, Role: model.MemberCaptain,
	})
	for _, userID := range memberIDs {
		team.Members = append(team.Members, model.TeamMember{
			TeamID: id, UserID: userID, Role: model.MemberMember,
		})
	}
	return team
}

// TestAuthorizeTransferOffer 覆盖「报价资格矩阵」：这是转会唯一的写入口，
// 六个判据任何一条漏判，线上就变成「某个队长点了没反应」或者「非队长也能挖人」。
func TestAuthorizeTransferOffer(t *testing.T) {
	fullTeam := transferTestTeam("team-a", "cap-a", "a1", "a2", "a3")
	cases := []struct {
		name  string
		facts transferOfferFacts
		code  int
	}{
		{
			name:  "未登录",
			facts: transferOfferFacts{TargetID: "u1", MyTeam: transferTestTeam("t1", "u1"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  http.StatusUnauthorized,
		},
		{
			name:  "给自己发报价",
			facts: transferOfferFacts{ActorID: "u1", TargetID: "u1", MyTeam: transferTestTeam("t1", "u1"), TargetOpenToTransfer: true},
			code:  http.StatusBadRequest,
		},
		{
			name:  "还没组队的人发报价",
			facts: transferOfferFacts{ActorID: "u1", TargetID: "u2", MyTeam: nil, TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  http.StatusForbidden,
		},
		{
			name:  "普通队员发报价",
			facts: transferOfferFacts{ActorID: "a1", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a", "a1"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  http.StatusForbidden,
		},
		{
			// 身份先于对方状态：普通队员点别人时应看到 403 而不是「对方未开放转会」。
			name:  "普通队员且对方未开放（应先报身份错）",
			facts: transferOfferFacts{ActorID: "a1", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a", "a1"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: false},
			code:  http.StatusForbidden,
		},
		{
			name:  "目标未开放转会",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: false},
			code:  http.StatusConflict,
		},
		{
			name:  "目标没有战队（应走入队申请）",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: nil, TargetOpenToTransfer: true},
			code:  http.StatusConflict,
		},
		{
			name:  "目标就在自己队里",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "a1", MyTeam: transferTestTeam("t1", "cap-a", "a1"), TargetTeam: transferTestTeam("t1", "cap-a", "a1"), TargetOpenToTransfer: true},
			code:  http.StatusConflict,
		},
		{
			name:  "自己的队已满员（3 主力 + 1 替补）",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: fullTeam, TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  http.StatusConflict,
		},
		{
			name:  "重复报价（已有 pending）",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true, PendingDuplicate: true},
			code:  http.StatusConflict,
		},
		{
			name:  "全部条件满足",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  0,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantStatus(t, tc.name, authorizeTransferOffer(tc.facts), tc.code)
		})
	}
}

// TestTransferMemberRole 覆盖「接受转会后的角色分配」：
// 新队 3 个主力满编时必须进替补，否则一次转会就能造出 4 个主力。
func TestTransferMemberRole(t *testing.T) {
	cases := []struct {
		name    string
		members []model.TeamMember
		want    model.MemberRole
	}{
		{
			name:    "空队直接当主力",
			members: nil,
			want:    model.MemberMember,
		},
		{
			name: "只有队长一人时当主力（主力 1/3）",
			members: []model.TeamMember{
				{UserID: "cap", Role: model.MemberCaptain},
			},
			want: model.MemberMember,
		},
		{
			name: "队长 + 1 主力 = 2/3，仍当主力",
			members: []model.TeamMember{
				{UserID: "cap", Role: model.MemberCaptain},
				{UserID: "m1", Role: model.MemberMember},
			},
			want: model.MemberMember,
		},
		{
			name: "3 主力满编 → 进替补",
			members: []model.TeamMember{
				{UserID: "cap", Role: model.MemberCaptain},
				{UserID: "m1", Role: model.MemberMember},
				{UserID: "m2", Role: model.MemberMember},
			},
			want: model.MemberSub,
		},
		{
			// 2 主力 + 1 替补：替补不占主力位，新人应以主力身份补齐 3/3。
			name: "已有替补但主力只 2 人 → 当主力",
			members: []model.TeamMember{
				{UserID: "cap", Role: model.MemberCaptain},
				{UserID: "m1", Role: model.MemberMember},
				{UserID: "s1", Role: model.MemberSub},
			},
			want: model.MemberMember,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := transferMemberRole(tc.members); got != tc.want {
				t.Fatalf("%s: 角色分配不对，got %q want %q", tc.name, got, tc.want)
			}
		})
	}
}

// TestDisplayNickname 覆盖昵称兜底：历史账号没填昵称时，列表不能出现空白列。
func TestDisplayNickname(t *testing.T) {
	if got := displayNickname(&model.User{Username: "apex1", Nickname: "  老阴阳  "}); got != "老阴阳" {
		t.Fatalf("应优先用昵称并去空白，got %q", got)
	}
	if got := displayNickname(&model.User{Username: "apex1"}); got != "apex1" {
		t.Fatalf("昵称为空时应回落到用户名，got %q", got)
	}
	if got := displayNickname(nil); got != "" {
		t.Fatalf("nil 用户应回空串，got %q", got)
	}
}

// rosterEntry 造一条报名阵容记录，减少用例里的重复字面量。
func rosterEntry(nickname string, mercenary bool) model.RosterEntry {
	return model.RosterEntry{
		Nickname:          nickname,
		EAID:              nickname + "-ea",
		RankTier:          model.RankDiamond,
		RankScreenshotURL: "/uploads/rank.png",
		Mercenary:         mercenary,
	}
}

// TestBuildRegistrationRosterMercenary 覆盖雇佣兵报名校验：
//   - 赛事未启用时传 mercenary=true → 400「本赛事未启用雇佣兵」；
//   - 启用时每队阵容最多 2 名雇佣兵，第 3 名 → 400；
//   - 未勾选雇佣兵的阵容在任何赛事都能提交。
func TestBuildRegistrationRosterMercenary(t *testing.T) {
	team := transferTestTeam("team-1", "cap-1", "m1", "m2")

	t.Run("未启用赛事不接受雇佣兵", func(t *testing.T) {
		_, err := buildRegistrationRoster([]model.RosterEntry{rosterEntry("甲", true)}, team, false)
		wantStatus(t, "未启用赛事", err, http.StatusBadRequest)
		if err == nil || !strings.Contains(err.Error(), "未启用雇佣兵") {
			t.Fatalf("提示文案应说明赛事未启用雇佣兵，实际 %v", err)
		}
	})

	t.Run("未启用赛事照常接受普通阵容", func(t *testing.T) {
		roster, err := buildRegistrationRoster([]model.RosterEntry{
			rosterEntry("甲", false), rosterEntry("乙", false), rosterEntry("丙", false),
		}, team, false)
		wantStatus(t, "普通阵容", err, 0)
		if len(roster) != 3 {
			t.Fatalf("应保留 3 条阵容，got %d", len(roster))
		}
		for _, entry := range roster {
			if entry.Mercenary {
				t.Fatalf("普通条目不应被标成雇佣兵：%+v", entry)
			}
		}
	})

	t.Run("启用赛事允许 2 名雇佣兵且标记保留", func(t *testing.T) {
		roster, err := buildRegistrationRoster([]model.RosterEntry{
			rosterEntry("甲", false), rosterEntry("乙", true), rosterEntry("丙", true),
		}, team, true)
		wantStatus(t, "2 名雇佣兵", err, 0)
		if len(roster) != 3 || !roster[1].Mercenary || !roster[2].Mercenary {
			t.Fatalf("雇佣兵标记应随阵容落库，got %+v", roster)
		}
		if roster[0].Mercenary {
			t.Fatalf("未勾选的条目不应变成雇佣兵：%+v", roster[0])
		}
	})

	t.Run("启用赛事超过 2 名雇佣兵被拒", func(t *testing.T) {
		_, err := buildRegistrationRoster([]model.RosterEntry{
			rosterEntry("甲", true), rosterEntry("乙", true), rosterEntry("丙", true),
		}, team, true)
		wantStatus(t, "3 名雇佣兵", err, http.StatusBadRequest)
		if err == nil || !strings.Contains(err.Error(), "最多 2 名雇佣兵") {
			t.Fatalf("提示文案应说明雇佣兵上限，实际 %v", err)
		}
	})

	t.Run("雇佣兵条目仍要校验昵称", func(t *testing.T) {
		_, err := buildRegistrationRoster([]model.RosterEntry{{Mercenary: true}}, team, true)
		wantStatus(t, "缺昵称", err, http.StatusBadRequest)
	})
}

// TestTransferCooldownError 覆盖转会冷却矩阵（0 / 1 / 2 / 3 次）：
// 阈值判成 >= 还是 > 只差一次，线上却是「能换第二次」与「第二次就换不了」的区别。
func TestTransferCooldownError(t *testing.T) {
	cases := []struct {
		recent int
		want   int
	}{
		{recent: 0, want: 0},
		{recent: 1, want: 0},
		{recent: 2, want: http.StatusConflict},
		{recent: 3, want: http.StatusConflict},
	}
	for _, tc := range cases {
		wantStatus(t, "最近转会次数", transferCooldownError(tc.recent), tc.want)
	}

	// 文案要给到「多久一次、还能等多久」：只说「操作过于频繁」玩家会反复重试。
	err := transferCooldownError(transferLimitPerWindow)
	if err == nil || !strings.Contains(err.Error(), "30 天") ||
		!strings.Contains(err.Error(), "2 次") || !strings.Contains(err.Error(), "请稍后再试") {
		t.Fatalf("冷却提示应说明窗口、次数与建议，实际 %v", err)
	}
}

// TestTransferCooldownWindow 覆盖 30 天窗口的边界：
// SQL 用的是 created_at >= start，正好 30 天前那一次算在窗口内（左闭），
// 否则「第 30 天刚满」的人会提前解锁，与「30 天内最多 2 次」的口径对不上。
func TestTransferCooldownWindow(t *testing.T) {
	// 常量与文案是同一份口径：改了常量却忘了文案，用户会看到「30 天」实际是别的天数。
	if transferWindowDays != 30 {
		t.Fatalf("冷却窗口应为 30 天，got %d", transferWindowDays)
	}
	if transferLimitPerWindow != 2 {
		t.Fatalf("窗口内最多应为 2 次，got %d", transferLimitPerWindow)
	}

	now := time.Date(2026, 12, 12, 18, 0, 0, 0, time.UTC)
	start := transferWindowStart(now)
	exactly30DaysAgo := now.Add(-30 * 24 * time.Hour)
	if !start.Equal(exactly30DaysAgo) {
		t.Fatalf("窗口起点应为正好 30 天前，got %s want %s", start, exactly30DaysAgo)
	}
	// 正好 30 天前那一次在窗口内：起点不早于它，>= 才会把它算进去。
	if start.After(exactly30DaysAgo) {
		t.Fatalf("窗口起点不能在 30 天前之后，否则第 30 天的那次转会会被提前放出")
	}
	// 31 天前那一次在窗口外：起点必须晚于它。
	if !start.After(now.Add(-31 * 24 * time.Hour)) {
		t.Fatalf("窗口起点必须晚于 31 天前，否则一个月前的转会会一直算进冷却")
	}
}

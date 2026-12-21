package service

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 转会与雇佣兵的规则全部压在纯函数上（authorizeTransferOffer / buildRegistrationRoster /
// rosterFromPlayers），所以这里不需要 Postgres：几毫秒跑完，
// 改口径时不用起整套集成环境。

// transferTestTeam 造一支队：captainID 是队长，其余的人按主力算。
//
// 不传 memberIDs 时只有队长一人（len(Members)=1），需要人多的用例自己传。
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

// suspendedTransferTeam 是被后台停用的战队（队长 cap-a）。
func suspendedTransferTeam() *model.Team {
	team := transferTestTeam("t-sus", "cap-a")
	team.Status = TeamStatusSuspended
	return team
}

// TestAuthorizeTransferOffer 覆盖「报价资格矩阵」：这是转会唯一的写入口，
// 六个判据任何一条漏判，线上就变成「某个队长点了没反应」或者「非队长也能挖人」。
func TestAuthorizeTransferOffer(t *testing.T) {
	bigTeam := transferTestTeam("team-a", "cap-a", "a1", "a2", "a3", "a4", "a5")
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
			name:  "自己的战队被停用",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: suspendedTransferTeam(), TargetOpenToTransfer: true},
			code:  http.StatusConflict,
		},
		{
			// 2026-12-15 起入队申请停用，自由身也走转会邀请。
			name:  "目标没有战队（自由身）也能收",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: nil, TargetOpenToTransfer: true},
			code:  0,
		},
		{
			// 波 O3：自由身 + 没开开关 = 入队不是转会，开关只管在队被挖角。
			name:  "目标自由身且未开放转会也能收（入队不走开关）",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: transferTestTeam("t1", "cap-a"), TargetTeam: nil, TargetOpenToTransfer: false},
			code:  0,
		},
		{
			name:  "目标就在自己队里",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "a1", MyTeam: transferTestTeam("t1", "cap-a", "a1"), TargetTeam: transferTestTeam("t1", "cap-a", "a1"), TargetOpenToTransfer: true},
			code:  http.StatusConflict,
		},
		{
			// 2026-12-15 起战队不限人数：6 人的队照样能再拉人。
			name:  "自己的队人多也不算满员",
			facts: transferOfferFacts{ActorID: "cap-a", TargetID: "u2", MyTeam: bigTeam, TargetTeam: transferTestTeam("t2", "u2"), TargetOpenToTransfer: true},
			code:  0,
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

	t.Run("不传阵容、队里不超过 4 人时整队上", func(t *testing.T) {
		four := transferTestTeam("team-4", "cap", "m1", "m2", "m3")
		for i := range four.Members {
			four.Members[i].User = &model.User{ID: four.Members[i].UserID, Username: four.Members[i].UserID}
		}
		roster, err := buildRegistrationRoster(nil, four, false)
		wantStatus(t, "4 人整队", err, 0)
		if len(roster) != 4 || roster[0].UserID != "cap" {
			t.Fatalf("应是整队 4 人、队长在前，got %+v", roster)
		}
	})

	t.Run("不传阵容、队里超过 4 人时要求选人", func(t *testing.T) {
		_, err := buildRegistrationRoster(nil, transferTestTeam("team-5", "cap", "m1", "m2", "m3", "m4"), false)
		wantStatus(t, "5 人没选", err, http.StatusBadRequest)
	})
}

// TestRosterFromPlayers 覆盖报名选人（2026-12-15 起）：3～4 人、都得是本队队员、队长排最前。
func TestRosterFromPlayers(t *testing.T) {
	team := transferTestTeam("team-1", "cap", "m1", "m2", "m3", "m4")

	t.Run("选 3 人，队长排最前", func(t *testing.T) {
		roster, err := rosterFromPlayers(team, []string{"m2", "cap", "m4"}, nil)
		wantStatus(t, "选 3 人", err, 0)
		got := []string{}
		for _, entry := range roster {
			got = append(got, entry.UserID)
		}
		if strings.Join(got, ",") != "cap,m2,m4" {
			t.Fatalf("顺序应是队长在前、其余按选的顺序，got %v", got)
		}
	})

	t.Run("重复的人只算一次", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"m1", "m1", "m2"}, nil)
		wantStatus(t, "去重后 2 人", err, http.StatusBadRequest)
	})

	t.Run("选 5 人超了", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"cap", "m1", "m2", "m3", "m4"}, nil)
		wantStatus(t, "5 人", err, http.StatusBadRequest)
	})

	t.Run("选了队外的人", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"cap", "m1", "outsider"}, nil)
		wantStatus(t, "队外", err, http.StatusBadRequest)
	})

	// 2026-12-15：赛事允许雇佣兵时，可以从本队雇佣兵里选人，最多 2 名，排在队员后面。
	mercs := map[string]*model.User{
		"merc1": {ID: "merc1", Nickname: "雇佣兵一"},
		"merc2": {ID: "merc2", Nickname: "雇佣兵二"},
		"merc3": {ID: "merc3", Nickname: "雇佣兵三"},
	}

	t.Run("带 1 名雇佣兵，排在最后并标上雇佣兵", func(t *testing.T) {
		roster, err := rosterFromPlayers(team, []string{"merc1", "m1", "cap"}, mercs)
		wantStatus(t, "带 1 名雇佣兵", err, 0)
		if len(roster) != 3 || roster[2].UserID != "merc1" || !roster[2].Mercenary || roster[2].Nickname != "雇佣兵一" {
			t.Fatalf("雇佣兵应排最后、标 mercenary，got %+v", roster)
		}
		if roster[0].UserID != "cap" || roster[0].Mercenary {
			t.Fatalf("队长应排最前、不是雇佣兵，got %+v", roster[0])
		}
	})

	t.Run("2 名雇佣兵可以", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"cap", "merc1", "merc2"}, mercs)
		wantStatus(t, "2 名雇佣兵", err, 0)
	})

	t.Run("3 名雇佣兵超了", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"cap", "merc1", "merc2", "merc3"}, mercs)
		wantStatus(t, "3 名雇佣兵", err, http.StatusBadRequest)
	})

	t.Run("不允许雇佣兵的赛事选了雇佣兵", func(t *testing.T) {
		_, err := rosterFromPlayers(team, []string{"cap", "m1", "merc1"}, nil)
		wantStatus(t, "赛事不收雇佣兵", err, http.StatusBadRequest)
	})
}

// TestRegistrablePlayers：雇佣兵算进报名人数，但最多算 2 人。
func TestRegistrablePlayers(t *testing.T) {
	cases := []struct{ members, mercs, want int }{
		{1, 0, 1}, {1, 2, 3}, {1, 3, 3}, {2, 1, 3}, {3, 0, 3}, {0, 5, 2},
	}
	for _, tc := range cases {
		if got := registrablePlayers(tc.members, tc.mercs); got != tc.want {
			t.Fatalf("队员 %d、雇佣兵 %d：got %d want %d", tc.members, tc.mercs, got, tc.want)
		}
	}
}

// TestRosterTakenBy：同一个人已在本场别的队的阵容里时要拦下来。
func TestRosterTakenBy(t *testing.T) {
	regs := []model.Registration{{
		TeamID: "other",
		Team:   &model.Team{Name: "Triad"},
		Roster: []model.RosterEntry{{UserID: "a"}, {UserID: "merc"}, {Nickname: "旧阵容没有账号"}},
	}}
	if _, _, taken := rosterTakenBy(map[string]string{"x": "甲", "y": "乙"}, regs); taken {
		t.Fatal("没有重叠时不该拦")
	}
	who, team, taken := rosterTakenBy(map[string]string{"x": "甲", "merc": "漂移王"}, regs)
	if !taken || who != "漂移王" || team != "Triad" {
		t.Fatalf("应拦下漂移王 / Triad，got (%q, %q, %v)", who, team, taken)
	}
}

// TestRosterHasMercenary：手填阵容里有雇佣兵时，报名要拒绝（雇佣兵得先建立关系）。
func TestRosterHasMercenary(t *testing.T) {
	if rosterHasMercenary([]model.RosterEntry{{Nickname: "甲"}, {Nickname: "乙"}}) {
		t.Fatal("没有雇佣兵时应回 false")
	}
	if !rosterHasMercenary([]model.RosterEntry{{Nickname: "甲"}, {Nickname: "乙", Mercenary: true}}) {
		t.Fatal("有雇佣兵时应回 true")
	}
}

// TestRegistrationPlayerIDs：新报名按阵容里的账号；旧报名没存账号时回 nil（调用方回落到整队）。
func TestRegistrationPlayerIDs(t *testing.T) {
	if got := registrationPlayerIDs(&model.Registration{Roster: []model.RosterEntry{{Nickname: "旧"}}}); got != nil {
		t.Fatalf("旧阵容没有账号，应回 nil，got %v", got)
	}
	got := registrationPlayerIDs(&model.Registration{Roster: []model.RosterEntry{{UserID: "a"}, {UserID: " b "}}})
	if strings.Join(got, ",") != "a,b" {
		t.Fatalf("应按阵容顺序取账号，got %v", got)
	}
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

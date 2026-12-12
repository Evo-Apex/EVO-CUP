package service

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 雇佣兵租借的规则全部压在纯函数上（mercenaryLoanTargets / mercenaryResolveRosterUser /
// mercenaryLoansToCreate / shouldReleaseMercenaryLoans），所以这里不需要 Postgres：
// 租借表的写入口只有「报名」与「赛事结束」两处，任何一条判错都会在线上表现为
// 「雇佣兵一直挂在别人队里」或者「本队队员被记成租借给自己」。

// mercenaryTestEntry 造一条阵容记录，减少用例里的重复字面量。
func mercenaryTestEntry(nickname, eaID string, mercenary bool) model.RosterEntry {
	return model.RosterEntry{
		Nickname:          nickname,
		EAID:              eaID,
		RankTier:          model.RankDiamond,
		RankScreenshotURL: "/uploads/rank.png",
		Mercenary:         mercenary,
	}
}

// TestMercenaryResolveRosterUser 覆盖「阵容上的自由文本 → 站内账号」：
//   - 大小写与首尾空白要归一（队长手填的 EA ID 不会刚好规范）；
//   - EA ID 优先于昵称（昵称可以重名）；
//   - 昵称对上两个人时放弃（登记错人比不登记更糟）；
//   - 解析不出就返回 false（外站雇佣兵、拼错的名字都不该建租借）。
func TestMercenaryResolveRosterUser(t *testing.T) {
	index := map[string][]string{
		"apex#1234": {"u-ea"},
		"老阴阳":       {"u-nick"},
		"撞名":        {"u-a", "u-b"},
		"双列同人":      {"u-same"},
	}

	cases := []struct {
		name   string
		entry  model.RosterEntry
		wantID string
		wantOK bool
	}{
		{
			name:   "EA ID 归一后命中（大小写 + 首尾空白）",
			entry:  mercenaryTestEntry("随便", "  Apex#1234  ", true),
			wantID: "u-ea",
			wantOK: true,
		},
		{
			name:   "EA ID 拼错时回落到昵称",
			entry:  mercenaryTestEntry("老阴阳", "Apex#9999", true),
			wantID: "u-nick",
			wantOK: true,
		},
		{
			name:   "只有昵称也能命中",
			entry:  mercenaryTestEntry("老阴阳", "", true),
			wantID: "u-nick",
			wantOK: true,
		},
		{
			name:   "昵称对上两个人 → 放弃",
			entry:  mercenaryTestEntry("撞名", "", true),
			wantID: "",
			wantOK: false,
		},
		{
			name:   "登记者根本不在站内 → 放弃",
			entry:  mercenaryTestEntry("路人甲", "Apex#0001", true),
			wantID: "",
			wantOK: false,
		},
		{
			name:   "两个字段都为空 → 放弃",
			entry:  mercenaryTestEntry("", "   ", true),
			wantID: "",
			wantOK: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			userID, ok := mercenaryResolveRosterUser(index, tc.entry)
			if ok != tc.wantOK || userID != tc.wantID {
				t.Fatalf("%s: got (%q, %v) want (%q, %v)", tc.name, userID, ok, tc.wantID, tc.wantOK)
			}
		})
	}
}

// TestMercenaryLoanTargets 覆盖「谁能建租借」的矩阵：这是租借唯一的产生入口，
// 四条规则任何一条漏掉，线上就会出现「队员被记成租借给自己」或者
// 「同一个人两条在借」这类脏数据。
func TestMercenaryLoanTargets(t *testing.T) {
	resolve := func(entry model.RosterEntry) (string, bool) {
		switch entry.EAID {
		case "apex#1":
			return "u1", true
		case "apex#2":
			return "u2", true
		case "apex#member":
			return "u-member", true
		default:
			return "", false
		}
	}
	isMember := func(userID string) bool { return userID == "u-member" }

	cases := []struct {
		name   string
		roster []model.RosterEntry
		want   []string
	}{
		{
			name: "普通队员不产生租借",
			roster: []model.RosterEntry{
				mercenaryTestEntry("甲", "apex#1", false),
				mercenaryTestEntry("乙", "apex#2", false),
			},
			want: []string{},
		},
		{
			name: "两名雇佣兵各一条，顺序按阵容顺序",
			roster: []model.RosterEntry{
				mercenaryTestEntry("甲", "apex#1", true),
				mercenaryTestEntry("队内主力", "apex#member", true),
				mercenaryTestEntry("乙", "apex#2", true),
			},
			want: []string{"u1", "u2"},
		},
		{
			// 本队成员勾了雇佣兵，本质还是队员：不该多出一条「租借给自己队伍」。
			name: "本队成员勾了雇佣兵也不建租借",
			roster: []model.RosterEntry{
				mercenaryTestEntry("队内主力", "apex#member", true),
			},
			want: []string{},
		},
		{
			name: "解析不出账号的条目跳过",
			roster: []model.RosterEntry{
				mercenaryTestEntry("外站", "apex#404", true),
				mercenaryTestEntry("甲", "apex#1", true),
			},
			want: []string{"u1"},
		},
		{
			// 阵容允许 4 条，队长完全可能把同一个 EA ID 填两行。
			name: "同一个人填两行只出一条",
			roster: []model.RosterEntry{
				mercenaryTestEntry("甲", "apex#1", true),
				mercenaryTestEntry("甲的另一个写法", "apex#1", true),
			},
			want: []string{"u1"},
		},
		{
			name:   "空阵容不产生租借",
			roster: nil,
			want:   []string{},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := mercenaryLoanTargets(tc.roster, resolve, isMember)
			if len(got) != len(tc.want) {
				t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
				}
			}
		})
	}
}

// TestMercenaryLoansToCreate 覆盖租借创建的幂等口径：
// 同一赛事同一个人只能有一条「在借」，重复报名 / 改报名不能长出第二条。
func TestMercenaryLoansToCreate(t *testing.T) {
	cases := []struct {
		name    string
		targets []string
		active  map[string]bool
		want    []string
	}{
		{
			name:    "空库时全部创建",
			targets: []string{"u1", "u2"},
			active:  map[string]bool{},
			want:    []string{"u1", "u2"},
		},
		{
			name:    "已在借的不重复创建",
			targets: []string{"u1", "u2"},
			active:  map[string]bool{"u1": true},
			want:    []string{"u2"},
		},
		{
			name:    "全部已在借 → 一条都不建",
			targets: []string{"u1", "u2"},
			active:  map[string]bool{"u1": true, "u2": true},
			want:    []string{},
		},
		{
			name:    "空 userId 直接丢掉",
			targets: []string{"", "u1"},
			active:  nil,
			want:    []string{"u1"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := mercenaryLoansToCreate(tc.targets, tc.active)
			if len(got) != len(tc.want) {
				t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("%s: got %v want %v", tc.name, got, tc.want)
				}
			}
		})
	}
}

// TestShouldReleaseMercenaryLoans 覆盖释放状态机：只有 finished / cancelled 归还租借。
//
// 这条判错的两种线上后果都很明显：checkin / ongoing 就归还，雇佣兵打到一半失去队伍；
// draft 就归还，报名刚提交就被清空。
func TestShouldReleaseMercenaryLoans(t *testing.T) {
	cases := []struct {
		status model.TournamentStatus
		want   bool
	}{
		{model.TStatusFinished, true},
		{model.TStatusCancelled, true},
		{model.TStatusDraft, false},
		{model.TStatusRegistering, false},
		{model.TStatusCheckin, false},
		{model.TStatusOngoing, false},
		{model.TournamentStatus(""), false},
	}
	for _, tc := range cases {
		if got := shouldReleaseMercenaryLoans(tc.status); got != tc.want {
			t.Fatalf("状态 %q: got %v want %v", tc.status, got, tc.want)
		}
	}
}

// TestMercenaryEndReason 覆盖通知文案里的结束原因：取消不能写成「已结束」，
// 雇佣兵看到「已结束」会以为是打完的，取消的场次其实一场都没打。
func TestMercenaryEndReason(t *testing.T) {
	if got := mercenaryEndReason(model.TStatusCancelled); got != "已取消" {
		t.Fatalf("取消的原因应为「已取消」，got %q", got)
	}
	for _, status := range []model.TournamentStatus{model.TStatusFinished, model.TStatusOngoing} {
		if got := mercenaryEndReason(status); got != "已结束" {
			t.Fatalf("状态 %q 的原因应为「已结束」，got %q", status, got)
		}
	}
}

// TestMercenaryLoanStatus 覆盖「状态由 releasedAt 推导」：
// 库里只有两列事实（created_at / released_at），没有独立的 status 列可写错。
func TestMercenaryLoanStatus(t *testing.T) {
	if got := mercenaryLoanStatus(nil); got != "" {
		t.Fatalf("nil 租借应回空串，got %q", got)
	}
	active := &model.MercenaryLoan{}
	if got := mercenaryLoanStatus(active); got != MercenaryLoanActive {
		t.Fatalf("没有归还时间应为在借，got %q", got)
	}
	now := time.Now().UTC()
	released := &model.MercenaryLoan{ReleasedAt: &now}
	if got := mercenaryLoanStatus(released); got != MercenaryLoanReleased {
		t.Fatalf("有归还时间应为已归还，got %q", got)
	}
}

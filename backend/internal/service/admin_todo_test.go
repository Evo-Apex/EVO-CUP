package service

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 今日待办的口径全部落在两个纯函数上（buildTodoTournament / summarizeTodo），
// 所以这里只做表驱动断言，不需要数据库：一个 Postgres 起不起来的 CI 也能钉住「今天怎么算」。

// todoTestTournament 造一场只带待办所需字段的赛事。
func todoTestTournament(id, title string, status model.TournamentStatus, startsAt time.Time) model.Tournament {
	return model.Tournament{
		ID:           id,
		Title:        title,
		Status:       status,
		StartsAt:     startsAt,
		TotalMatches: 6,
	}
}

// TestTodoDayBounds 钉住「UTC 当天」的边界：左闭右开，且不跟着请求方时区漂。
func TestTodoDayBounds(t *testing.T) {
	cases := []struct {
		name      string
		now       time.Time
		wantStart time.Time
	}{
		{
			name:      "UTC 正午",
			now:       time.Date(2026, 3, 14, 12, 0, 0, 0, time.UTC),
			wantStart: time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC),
		},
		{
			name:      "当天第一毫秒",
			now:       time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC),
			wantStart: time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC),
		},
		{
			name:      "当天最后一毫秒有余",
			now:       time.Date(2026, 3, 14, 23, 59, 59, 999999999, time.UTC),
			wantStart: time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC),
		},
		{
			name:      "跨日：次日零点归到次日",
			now:       time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC),
			wantStart: time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC),
		},
		{
			// 东八区 23:30 = UTC 15:30，仍属于 UTC 的 3-14：时区只影响展示，不影响口径。
			name:      "带偏移的入参先转 UTC",
			now:       time.Date(2026, 3, 14, 23, 30, 0, 0, time.FixedZone("CST", 8*3600)),
			wantStart: time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dayStart, dayEnd := todoDayBounds(tc.now)
			if !dayStart.Equal(tc.wantStart) {
				t.Fatalf("dayStart = %s, want %s", dayStart, tc.wantStart)
			}
			if dayStart.Location() != time.UTC {
				t.Fatalf("dayStart should be UTC, got %s", dayStart.Location())
			}
			if want := tc.wantStart.Add(24 * time.Hour); !dayEnd.Equal(want) {
				t.Fatalf("dayEnd = %s, want %s", dayEnd, want)
			}
		})
	}
}

// TestBuildTodoTournamentCounts 钉住一行明细的三个计数：
// 已确认数只算 confirmed、已签到数只算「confirmed 且已签到」、打了几局只认 completed。
func TestBuildTodoTournamentCounts(t *testing.T) {
	tour := todoTestTournament("t1", "春季邀请赛", model.TStatusCheckin,
		time.Date(2026, 3, 14, 12, 0, 0, 0, time.UTC))
	tour.TotalMatches = 6

	regs := []todoRegCount{
		{TournamentID: "t1", Status: model.RegConfirmed, IsCheckedIn: true, Total: 3},
		{TournamentID: "t1", Status: model.RegConfirmed, IsCheckedIn: false, Total: 4},
		// 候补 / 待审 / 已取消资格都不该进「已确认」：他们不占正选名额。
		{TournamentID: "t1", Status: model.RegWaitlist, IsCheckedIn: false, Total: 5},
		{TournamentID: "t1", Status: model.RegPending, IsCheckedIn: false, Total: 1},
		{TournamentID: "t1", Status: model.RegDisqualified, IsCheckedIn: false, Total: 2},
		// 别的赛事的聚合行必须被忽略（聚合查询是全局的，一次扫回来按 ID 过滤）。
		{TournamentID: "t2", Status: model.RegConfirmed, IsCheckedIn: false, Total: 9},
	}
	matches := []todoMatchCount{
		{TournamentID: "t1", Status: model.MatchCompleted, Total: 2},
		{TournamentID: "t1", Status: model.MatchLive, Total: 1},
		{TournamentID: "t1", Status: model.MatchScheduled, Total: 3},
		{TournamentID: "t2", Status: model.MatchCompleted, Total: 7},
	}

	got := buildTodoTournament(&tour, regs, matches)
	if got.ID != "t1" || got.Title != "春季邀请赛" {
		t.Fatalf("identity lost: %+v", got)
	}
	if got.Status != string(model.TStatusCheckin) {
		t.Fatalf("status = %q", got.Status)
	}
	if !got.StartsAt.Equal(tour.StartsAt) {
		t.Fatalf("startsAt = %s, want %s", got.StartsAt, tour.StartsAt)
	}
	if got.ConfirmedCount != 7 {
		t.Fatalf("confirmedCount = %d, want 7", got.ConfirmedCount)
	}
	if got.CheckedInCount != 3 {
		t.Fatalf("checkedInCount = %d, want 3", got.CheckedInCount)
	}
	if got.MatchesPlayed != 2 {
		t.Fatalf("matchesPlayed = %d, want 2 (live / scheduled 不算打完)", got.MatchesPlayed)
	}
	if got.TotalMatches != 6 {
		t.Fatalf("totalMatches = %d, want 6（赛事配置的局数）", got.TotalMatches)
	}
}

// TestBuildTodoTournamentWithoutRows 没有任何聚合行时必须是全 0，而不是 panic 或负数。
func TestBuildTodoTournamentWithoutRows(t *testing.T) {
	tour := todoTestTournament("empty", "空场", model.TStatusRegistering,
		time.Date(2026, 3, 14, 9, 0, 0, 0, time.UTC))
	got := buildTodoTournament(&tour, nil, nil)
	if got.ConfirmedCount != 0 || got.CheckedInCount != 0 || got.MatchesPlayed != 0 {
		t.Fatalf("empty tournament should be all zero: %+v", got)
	}
}

// TestSummarizeTodo 覆盖四件事：今天的边界、取消赛事剔除、排序、两个全局计数。
func TestSummarizeTodo(t *testing.T) {
	dayStart := time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC)
	dayEnd := dayStart.Add(24 * time.Hour)

	tours := []model.Tournament{
		// 故意乱序传入：summarizeTodo 要自己排成「最早开赛的在前」。
		todoTestTournament("late", "夜场", model.TStatusRegistering, dayStart.Add(20*time.Hour)),
		todoTestTournament("early", "早场", model.TStatusCheckin, dayStart.Add(2*time.Hour)),
		todoTestTournament("mid", "午场", model.TStatusOngoing, dayStart.Add(8*time.Hour)),
		// 取消的赛事不需要任何人动手，不进待办。
		todoTestTournament("gone", "已取消", model.TStatusCancelled, dayStart.Add(4*time.Hour)),
		// 昨天 / 明天都不算今天。
		todoTestTournament("prev", "昨天", model.TStatusFinished, dayStart.Add(-2*time.Hour)),
		todoTestTournament("next", "明天", model.TStatusRegistering, dayStart.Add(26*time.Hour)),
	}
	regs := []todoRegCount{
		{TournamentID: "early", Status: model.RegConfirmed, IsCheckedIn: true, Total: 2},
		{TournamentID: "early", Status: model.RegConfirmed, IsCheckedIn: false, Total: 3},
		{TournamentID: "mid", Status: model.RegConfirmed, IsCheckedIn: false, Total: 4},
		{TournamentID: "late", Status: model.RegWaitlist, IsCheckedIn: false, Total: 6},
		// 调用方（SQL）已经限定「今天及之后」，这里模拟一场明天的赛事也有漏签到：
		// 它同样要计入 unchecked —— 口径是「今天及之后」，不是「只有今天」。
		{TournamentID: "next", Status: model.RegConfirmed, IsCheckedIn: false, Total: 1},
	}
	matches := []todoMatchCount{
		{TournamentID: "early", Status: model.MatchCompleted, Total: 3},
		{TournamentID: "early", Status: model.MatchScheduled, Total: 1},
		{TournamentID: "prev", Status: model.MatchScheduled, Total: 2},
	}

	todo := summarizeTodo(tours, regs, matches, 7, dayStart, dayEnd)

	if todo.PendingApplications != 7 {
		t.Fatalf("pendingApplications = %d, want 7", todo.PendingApplications)
	}
	if todo.TodayTournaments != 3 {
		t.Fatalf("todayTournaments = %d, want 3", todo.TodayTournaments)
	}
	if len(todo.Tournaments) != 3 {
		t.Fatalf("len(tournaments) = %d, want 3: %+v", len(todo.Tournaments), todo.Tournaments)
	}
	wantOrder := []string{"early", "mid", "late"}
	for i, want := range wantOrder {
		if todo.Tournaments[i].ID != want {
			t.Fatalf("tournaments[%d].id = %q, want %q（按开赛时间升序）", i, todo.Tournaments[i].ID, want)
		}
	}
	if got := todo.Tournaments[0]; got.ConfirmedCount != 5 || got.CheckedInCount != 2 || got.MatchesPlayed != 3 {
		t.Fatalf("early 行计数不对: %+v", got)
	}
	// confirmed 且未签到：early 3 + mid 4 + next 1 = 8
	if todo.UncheckedTeams != 8 {
		t.Fatalf("uncheckedTeams = %d, want 8", todo.UncheckedTeams)
	}
	// scheduled 的单局：early 1 + prev 2 = 3（口径不限今天，历史没录的也要催）
	if todo.MatchesWithoutResults != 3 {
		t.Fatalf("matchesWithoutResults = %d, want 3", todo.MatchesWithoutResults)
	}
}

// TestSummarizeTodoSameStartsAt 同刻开赛用 ID 兜底排序：两次请求顺序必须一致，
// 否则前端列表会自己跳动、管理员点错行。
func TestSummarizeTodoSameStartsAt(t *testing.T) {
	dayStart := time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC)
	dayEnd := dayStart.Add(24 * time.Hour)
	start := dayStart.Add(10 * time.Hour)
	tours := []model.Tournament{
		todoTestTournament("bbb", "B 场", model.TStatusRegistering, start),
		todoTestTournament("aaa", "A 场", model.TStatusRegistering, start),
	}
	todo := summarizeTodo(tours, nil, nil, 0, dayStart, dayEnd)
	if len(todo.Tournaments) != 2 {
		t.Fatalf("got %d rows", len(todo.Tournaments))
	}
	if todo.Tournaments[0].ID != "aaa" || todo.Tournaments[1].ID != "bbb" {
		t.Fatalf("同刻开赛应按 ID 升序兜底: %+v", todo.Tournaments)
	}
}

// TestSummarizeTodoEmpty 空数据要回空数组而不是 nil：
// nil 会被编码成 JSON null，前端 .map 直接崩，而「今天没有赛事」是完全正常的场景。
func TestSummarizeTodoEmpty(t *testing.T) {
	dayStart := time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC)
	todo := summarizeTodo(nil, nil, nil, 0, dayStart, dayStart.Add(24*time.Hour))
	if todo.Tournaments == nil {
		t.Fatal("tournaments should be an empty slice, not nil")
	}
	if len(todo.Tournaments) != 0 || todo.TodayTournaments != 0 || todo.UncheckedTeams != 0 {
		t.Fatalf("empty input should stay zero: %+v", todo)
	}
}

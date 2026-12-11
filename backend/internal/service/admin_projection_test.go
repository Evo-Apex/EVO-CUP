package service

import (
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// buildAdminTournamentViews 是后台列表投影的纯函数：这里只喂内存数据，
// 断言「字段口径与 TournamentDetail 完全一致」这条契约 —— N+1 改成聚合查询后，
// 最容易破的就是这条契约（字段漏填 / 计数口径漂移），所以单独锁死。

func TestBuildAdminTournamentViewsEmpty(t *testing.T) {
	views := buildAdminTournamentViews(nil, nil, nil, nil)
	if views == nil {
		t.Fatal("空输入应返回空切片而不是 nil（JSON 里要保持 []）")
	}
	if len(views) != 0 {
		t.Fatalf("空输入应无视图，got %d", len(views))
	}
}

func TestBuildAdminTournamentViewsDraftOnly(t *testing.T) {
	start := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	created := start.Add(-2 * time.Hour)
	list := []model.Tournament{{
		ID:           "t-draft",
		Slug:         "draft-cup",
		Title:        "草稿杯",
		StartsAt:     start,
		MaxTeams:     16,
		Format:       model.FormatPoints,
		Status:       model.TStatusDraft,
		TotalMatches: 4,
		CreatedAt:    created,
	}}

	// 聚合结果为空：draft 赛事没有任何报名与成绩。
	views := buildAdminTournamentViews(list, nil, nil, nil)
	if len(views) != 1 {
		t.Fatalf("应输出 1 个视图，got %d", len(views))
	}
	view := views[0]
	if view.ID != "t-draft" || view.Slug != "draft-cup" || view.Title != "草稿杯" {
		t.Fatalf("基础字段不匹配：%+v", view)
	}
	if view.Status != string(model.TStatusDraft) {
		t.Fatalf("draft 状态应原样保留，got %q", view.Status)
	}
	if !view.StartsAt.Equal(start) || !view.CreatedAt.Equal(created) {
		t.Fatalf("时间字段应在投影中原样透传，got startsAt=%v createdAt=%v", view.StartsAt, view.CreatedAt)
	}
	// 与 TournamentDetail 一致的历史空值兜底：division / dropMap / dropMode 不能是空串。
	if view.Division != string(model.DivisionChallenger) {
		t.Fatalf("空 division 应回落 challenger，got %q", view.Division)
	}
	if view.DropMap != defaultDropMap {
		t.Fatalf("空 dropMap 应回落 %q，got %q", defaultDropMap, view.DropMap)
	}
	if view.DropMode != string(model.DropModeRandom) {
		t.Fatalf("空 dropMode 应回落 random，got %q", view.DropMode)
	}
	if view.ConfirmedCount != 0 || view.WaitlistCount != 0 || view.RegisteredCount != 0 || view.RoundsPlayed != 0 {
		t.Fatalf("无聚合数据时计数应全为 0：%+v", view)
	}
	if view.Champion != nil {
		t.Fatalf("draft 赛事不应有冠军，got %+v", view.Champion)
	}
	if view.RoomCodeUnlocked {
		t.Fatal("draft 赛事不应解锁房间码")
	}
	if view.MyRegistration != nil {
		t.Fatal("后台列表恒无 myRegistration")
	}
}

func TestBuildAdminTournamentViewsWithChampion(t *testing.T) {
	start := time.Date(2026, 3, 2, 12, 0, 0, 0, time.UTC)
	list := []model.Tournament{{
		ID:             "t-final",
		Slug:           "final-cup",
		Title:          "决赛杯",
		StartsAt:       start,
		Status:         model.TStatusFinished,
		ChampionTeamID: "team-9",
	}}
	// 键是「赛事 ID」：championBriefs 按赛事收敛冠军，视图按 t.ID 取。
	champions := map[string]*TeamBrief{
		"t-final": {ID: "team-9", Name: "DRX", Tag: "DRX", LogoURL: "/logos/drx.png"},
	}
	rounds := map[string]int{"t-final": 4}

	view := buildAdminTournamentViews(list, nil, rounds, champions)[0]
	if view.Champion == nil {
		t.Fatal("冠军队伍应在视图里回填")
	}
	if view.Champion.ID != "team-9" || view.Champion.Name != "DRX" || view.Champion.Tag != "DRX" {
		t.Fatalf("冠军信息不匹配：%+v", view.Champion)
	}
	if view.RoundsPlayed != 4 {
		t.Fatalf("有成绩的局数应为 4，got %d", view.RoundsPlayed)
	}
	// 已结束赛事按状态推导解锁（精确时间窗判定在 roomCodeUnlocked，列表不做）。
	if !view.RoomCodeUnlocked {
		t.Fatal("finished 赛事应为房间码已解锁")
	}

	// 冠军队伍已被删（championTeamID 有值但聚合结果里查不到）：与详情一致，留 nil。
	list[0].Status = model.TStatusOngoing
	view = buildAdminTournamentViews(list, nil, rounds, nil)[0]
	if view.Champion != nil {
		t.Fatalf("冠军队伍缺失时应为 nil，got %+v", view.Champion)
	}
	if !view.RoomCodeUnlocked {
		t.Fatal("ongoing 赛事应为房间码已解锁")
	}
}

func TestBuildAdminTournamentViewsCounts(t *testing.T) {
	// countsFor 的三元组是 [confirmed, waitlist, pending]：
	// 展示口径只认 confirmed/waitlist，pending 尚未占名额所以不计入 RegisteredCount。
	list := []model.Tournament{{
		ID:     "t-counts",
		Slug:   "counts-cup",
		Title:  "计数杯",
		Status: model.TStatusRegistering,
	}}
	counts := map[string][3]int{"t-counts": {7, 3, 9}}

	view := buildAdminTournamentViews(list, counts, nil, nil)[0]
	if view.ConfirmedCount != 7 {
		t.Fatalf("confirmedCount 应为 7，got %d", view.ConfirmedCount)
	}
	if view.WaitlistCount != 3 {
		t.Fatalf("waitlistCount 应为 3，got %d", view.WaitlistCount)
	}
	if view.RegisteredCount != 10 {
		t.Fatalf("registeredCount 应为 confirmed+waitlist=10，got %d", view.RegisteredCount)
	}
	if view.RoomCodeUnlocked {
		t.Fatal("registering 赛事不应解锁房间码")
	}
}

func TestBuildAdminTournamentViewsPreservesOrder(t *testing.T) {
	// 排序是 SQL 的职责（starts_at DESC），投影只能保持输入顺序，
	// 否则后台列表会每次刷新跳序。
	base := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	list := []model.Tournament{
		{ID: "a", Slug: "a", Title: "A", StartsAt: base.Add(48 * time.Hour), Status: model.TStatusRegistering},
		{ID: "b", Slug: "b", Title: "B", StartsAt: base.Add(24 * time.Hour), Status: model.TStatusOngoing},
		{ID: "c", Slug: "c", Title: "C", StartsAt: base, Status: model.TStatusFinished},
	}

	views := buildAdminTournamentViews(list, nil, nil, nil)
	if len(views) != 3 {
		t.Fatalf("应输出 3 个视图，got %d", len(views))
	}
	for i := range list {
		if views[i].ID != list[i].ID {
			t.Fatalf("第 %d 行顺序被打乱：want %q got %q", i, list[i].ID, views[i].ID)
		}
	}
}

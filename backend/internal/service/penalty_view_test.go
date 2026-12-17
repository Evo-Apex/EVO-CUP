package service

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这一组测试只吃「资格 / 最新申诉 / 投影」这些纯规则，不接 Postgres：
// 「谁算我的判罚」「哪条申诉算最新」「撤销后长什么样」都是玩家端的核心逻辑，
// 把它们和数据库可用性绑在一起测，会让人分不清是规则错了还是没起库。

// TestPenaltyOwnedBy 钉住玩家判罚的两条资格线：本人、队长。
func TestPenaltyOwnedBy(t *testing.T) {
	myTeams := map[string]bool{"t-1": true}

	cases := []struct {
		name    string
		row     *myPenaltyRow
		userID  string
		captain map[string]bool
		want    bool
	}{
		{"本人（人员判罚）", &myPenaltyRow{UserID: "u-1"}, "u-1", myTeams, true},
		{"本人同时挂战队", &myPenaltyRow{UserID: "u-1", TeamID: "t-1"}, "u-1", myTeams, true},
		{"我是队长的战队", &myPenaltyRow{UserID: "u-2", TeamID: "t-1"}, "u-1", myTeams, true},
		{"无关用户", &myPenaltyRow{UserID: "u-9"}, "u-1", myTeams, false},
		{"无关战队（我不是队长）", &myPenaltyRow{TeamID: "t-9"}, "u-1", myTeams, false},
		// 普通队员：u-2 不在这支队的队长名单里，看不到队伍判罚。
		{"普通队员看不到队伍判罚", &myPenaltyRow{TeamID: "t-1"}, "u-2", nil, false},
		{"未登录（空用户）", &myPenaltyRow{UserID: "u-1"}, "  ", myTeams, false},
		{"空行", nil, "u-1", myTeams, false},
	}
	for _, tc := range cases {
		if got := penaltyOwnedBy(tc.row, tc.userID, tc.captain); got != tc.want {
			t.Fatalf("%s：want %v, got %v", tc.name, tc.want, got)
		}
	}
}

// TestOwnedMyPenaltyRows 钉住「过滤后保留顺序 + 空结果非 nil」。
func TestOwnedMyPenaltyRows(t *testing.T) {
	rows := []myPenaltyRow{
		{ID: "p-own", UserID: "u-1"},
		{ID: "p-team", UserID: "u-2", TeamID: "t-1"},
		{ID: "p-other-user", UserID: "u-9"},
		{ID: "p-other-team", TeamID: "t-9"},
		{ID: "p-both", UserID: "u-1", TeamID: "t-9"},
	}
	owned := ownedMyPenaltyRows(rows, "u-1", map[string]bool{"t-1": true})
	want := []string{"p-own", "p-team", "p-both"}
	if len(owned) != len(want) {
		t.Fatalf("应只剩 %d 条，got %d：%+v", len(want), len(owned), owned)
	}
	for i := range want {
		if owned[i].ID != want[i] {
			t.Fatalf("第 %d 条应为 %s，got %s", i, want[i], owned[i].ID)
		}
	}

	// 无判罚要回空切片（JSON []），不是 nil（JSON null）。
	empty := ownedMyPenaltyRows(nil, "u-1", nil)
	if empty == nil || len(empty) != 0 {
		t.Fatalf("无判罚应回空切片，got %#v", empty)
	}
}

// TestLatestAppealPerPenalty 钉住「每条判罚只取最新一条申诉」。
//
// 一条判罚可能被驳回后重新申诉：旧 pending / rejected 不能盖住新提交的那条，
// 否则玩家端会一直显示「待处理」，而管理员那边其实早就处理过了。
func TestLatestAppealPerPenalty(t *testing.T) {
	base := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	rows := []myPenaltyAppealRow{
		{PenaltyID: "p-1", ID: "a-1", Status: model.AppealPending, CreatedAt: base},
		{PenaltyID: "p-1", ID: "a-2", Status: model.AppealRejected, CreatedAt: base.Add(time.Hour)},
		// 同一时刻：按 id 兜底，较大的 id 算更新（不交给数据库随意决定）。
		{PenaltyID: "p-1", ID: "a-3", Status: model.AppealApproved, CreatedAt: base.Add(time.Hour)},
		{PenaltyID: "p-2", ID: "a-4", Status: model.AppealPending, CreatedAt: base},
		// 脏行（缺 penaltyId / id）直接跳过，不能把 nil 塞进 map。
		{PenaltyID: " ", ID: "a-5", Status: model.AppealApproved, CreatedAt: base},
		{PenaltyID: "p-3", ID: " ", Status: model.AppealApproved, CreatedAt: base},
	}
	latest := latestAppealPerPenalty(rows)
	if len(latest) != 2 {
		t.Fatalf("应只有 2 条判罚有申诉，got %d：%+v", len(latest), latest)
	}
	if got := latest["p-1"]; got.ID != "a-3" || got.Status != model.AppealApproved {
		t.Fatalf("p-1 的最新申诉应为 a-3/approved，got %+v", got)
	}
	if got := latest["p-2"]; got.ID != "a-4" {
		t.Fatalf("p-2 的最新申诉应为 a-4，got %+v", got)
	}

	// 空输入回空 map（不是 nil），调用方可以直接查。
	if got := latestAppealPerPenalty(nil); got == nil || len(got) != 0 {
		t.Fatalf("空输入应回空 map，got %#v", got)
	}
}

// TestBuildMyPenaltyViews 钉住玩家端投影：状态映射、撤销、空表与 JSON 形状。
func TestBuildMyPenaltyViews(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	revokedAt := now.Add(-time.Hour)
	rows := []myPenaltyRow{
		{
			ID: "p-1", Type: model.PenaltyZeroResult,
			TournamentTitle: "冬季赛", TeamName: "Ghost",
			Reason: "代打", CreatedAt: now,
		},
		{
			ID: "p-2", Type: model.PenaltyDisqualify,
			Reason: "刷屏", CreatedAt: now.Add(-time.Minute),
			RevokedAt: &revokedAt,
		},
		{
			ID: "p-3", Type: model.PenaltyWithdraw,
			Reason: "未签到", CreatedAt: now.Add(-2 * time.Minute),
		},
		{
			ID: "p-4", Type: model.PenaltyDisqualify,
			TeamName: "Falcon", Reason: "违规更换选手",
			CreatedAt: now.Add(-3 * time.Minute),
		},
	}
	latest := map[string]myPenaltyAppealRow{
		"p-1": {PenaltyID: "p-1", ID: "a-1", Status: model.AppealPending, CreatedAt: now},
		"p-2": {PenaltyID: "p-2", ID: "a-2", Status: model.AppealApproved, CreatedAt: now},
		"p-4": {PenaltyID: "p-4", ID: "a-4", Status: model.AppealRejected, CreatedAt: now},
	}

	views := buildMyPenaltyViews(rows, latest)
	if len(views) != len(rows) {
		t.Fatalf("条数不该变：got %d", len(views))
	}

	// 本人 / 队长共用的类型文案与字段映射。
	if views[0].TypeLabel != "单局置零" {
		t.Fatalf("p-1 的类型文案应为「单局置零」，got %q", views[0].TypeLabel)
	}
	if views[0].TournamentTitle != "冬季赛" || views[0].TeamName != "Ghost" {
		t.Fatalf("p-1 的赛事 / 战队丢了：%+v", views[0])
	}
	if views[0].Reason != "代打" || !views[0].CreatedAt.Equal(now) {
		t.Fatalf("p-1 的原因 / 时间丢了：%+v", views[0])
	}
	if views[0].AppealStatus != MyPenaltyAppealPending || views[0].AppealID != "a-1" {
		t.Fatalf("p-1 的申诉状态应为 pending/a-1，got %+v", views[0])
	}

	// 已撤销：revokedAt 必须透出（前端据此画「已撤销」），申诉状态仍然保留。
	if views[1].RevokedAt == nil || !views[1].RevokedAt.Equal(revokedAt) {
		t.Fatalf("p-2 的撤销时间丢了：%+v", views[1])
	}
	if views[1].AppealStatus != MyPenaltyAppealApproved || views[1].AppealID != "a-2" {
		t.Fatalf("p-2 的申诉状态应为 approved/a-2，got %+v", views[1])
	}

	// 没有申诉：none 且不带 appealId。
	if views[2].AppealStatus != MyPenaltyAppealNone || views[2].AppealID != "" {
		t.Fatalf("p-3 应为 none 且无 appealId，got %+v", views[2])
	}

	// 驳回：rejected / 带 appealId。
	if views[3].AppealStatus != MyPenaltyAppealRejected || views[3].AppealID != "a-4" {
		t.Fatalf("p-4 的申诉状态应为 rejected/a-4，got %+v", views[3])
	}

	// 无判罚：空切片而不是 nil（JSON 里是 []）。
	empty := buildMyPenaltyViews(nil, nil)
	if empty == nil || len(empty) != 0 {
		t.Fatalf("无判罚应回空切片，got %#v", empty)
	}

	// JSON 形状：appealStatus 永远在（none 也要有），appealId / revokedAt 没值时不出现。
	payload, err := json.Marshal(views[2])
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(payload)
	if !strings.Contains(body, `"appealStatus":"none"`) || !strings.Contains(body, `"type":"withdraw"`) {
		t.Fatalf("没有申诉时 appealStatus 必须是 none：%s", body)
	}
	if strings.Contains(body, `"appealId"`) {
		t.Fatalf("没有申诉时不该带 appealId：%s", body)
	}
	payload, err = json.Marshal(views[1])
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if !strings.Contains(string(payload), `"revokedAt"`) ||
		!strings.Contains(string(payload), `"appealStatus":"approved"`) {
		t.Fatalf("已撤销的判罚应带 revokedAt：%s", payload)
	}

	// 未知 / 空状态一律按 none：前端联合类型里没有「未知申诉状态」这个分支。
	for _, status := range []model.AppealStatus{"", "weird"} {
		if got := myPenaltyAppealStatus(status); got != MyPenaltyAppealNone {
			t.Fatalf("未知申诉状态 %q 应映射成 none，got %q", status, got)
		}
	}
}

// TestMyPenaltiesGuards 钉住「未登录 401 / 没接库 503」的入口顺序。
//
// 这两条都发生在任何查询之前：空的 userID 不该拼出「查全站判罚」的 SQL，
// 没接库也不该变成 nil pointer panic。
func TestMyPenaltiesGuards(t *testing.T) {
	svc := &Service{}

	if _, err := svc.MyPenalties("   "); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
			t.Fatalf("空用户应回 401，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("空用户不该返回成功")
	}

	if _, err := svc.MyPenalties("u-1"); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
			t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("没接数据库不该返回成功")
	}
}

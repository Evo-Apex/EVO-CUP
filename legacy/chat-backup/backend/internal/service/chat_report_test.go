package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 举报侧的测试覆盖「纯函数」：理由白名单、处理动作展开矩阵、重复举报判定、状态过滤归一。
//
// 为什么这几条必须钉死：
//   - 理由白名单漏一个值，前端对应的按钮就会 400，而报错文案里写着「可选 ...」自相矛盾；
//   - resolvePlan 是「动作 → 状态 + 副作用」的唯一映射，写错一格的结果是
//     「点了禁言，举报却被标成驳回」，运营以为处理完了、作者其实还在发言；
//   - 重复举报判定如果把已驳回也算进去，一次误判就会永久堵死用户再次举报的路。

func TestNormalizeReportReason(t *testing.T) {
	valid := map[string]string{
		"abuse":    reportReasonAbuse,
		"politics": reportReasonPolitics,
		"sexual":   reportReasonSexual,
		"spam":     reportReasonSpam,
		"other":    reportReasonOther,
		" ABUSE ":  reportReasonAbuse,
		"Politics": reportReasonPolitics,
		"\tspam\n": reportReasonSpam,
	}
	for raw, want := range valid {
		got, err := normalizeReportReason(raw)
		if err != nil {
			t.Fatalf("normalizeReportReason(%q) unexpected error: %v", raw, err)
		}
		if got != want {
			t.Fatalf("normalizeReportReason(%q) = %q, want %q", raw, got, want)
		}
	}

	invalid := []string{"", "   ", "harassment", "辱骂", "child", "spam."}
	for _, raw := range invalid {
		got, err := normalizeReportReason(raw)
		if err == nil {
			t.Fatalf("normalizeReportReason(%q) expected error, got %q", raw, got)
		}
		// 理由不合法是调用方传参错：必须是 400，不能落成 500。
		penaltyAppError(t, err, 400, "bad_request")
	}
}

func TestReportReasonLabel(t *testing.T) {
	cases := map[string]string{
		reportReasonAbuse:    "辱骂攻击",
		reportReasonPolitics: "政治敏感",
		reportReasonSexual:   "色情低俗",
		reportReasonSpam:     "广告刷屏",
		reportReasonOther:    "其他",
		" ABUSE ":            "辱骂攻击",
		"legacy":             "未知理由",
		"":                   "未知理由",
	}
	for reason, want := range cases {
		if got := reportReasonLabel(reason); got != want {
			t.Fatalf("reportReasonLabel(%q) = %q, want %q", reason, got, want)
		}
	}
}

func TestResolvePlan(t *testing.T) {
	cases := []struct {
		name    string
		action  string
		want    chatReportPlan
		wantErr bool
	}{
		{"驳回", "dismiss", chatReportPlan{Status: model.ReportDismissed}, false},
		{"驳回（大小写与空白）", "  DISMISS ", chatReportPlan{Status: model.ReportDismissed}, false},
		{"删消息", "delete_message", chatReportPlan{Status: model.ReportResolved, Delete: true}, false},
		{"禁言", "mute_user", chatReportPlan{Status: model.ReportResolved, Mute: true}, false},
		{"禁言（大小写）", "Mute_User", chatReportPlan{Status: model.ReportResolved, Mute: true}, false},
		// 结论类动作（驳回）不能顺带删消息/禁言，反之亦然：副作用必须由动作唯一决定。
		{"未知动作", "ban", chatReportPlan{}, true},
		{"空动作", "", chatReportPlan{}, true},
		{"删消息的别名不算数", "delete", chatReportPlan{}, true},
	}
	for _, tc := range cases {
		got, err := resolvePlan(tc.action)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("%s: expected error, got %+v", tc.name, got)
			}
			penaltyAppError(t, err, 400, "bad_request")
			continue
		}
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.name, err)
		}
		if got != tc.want {
			t.Fatalf("%s: got %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

func TestPlanMuteMinutes(t *testing.T) {
	cases := map[int]int{
		0:      chatReportMuteDefaultMinutes, // 不传 = 默认 60
		-5:     chatReportMuteDefaultMinutes,
		1:      chatMuteMinMinutes,
		30:     30,
		10080:  chatMuteMaxMinutes,
		10081:  chatMuteMaxMinutes, // 越界必须钳住，否则 AdminMuteUser 会回 400
		999999: chatMuteMaxMinutes,
	}
	for minutes, want := range cases {
		if got := planMuteMinutes(minutes); got != want {
			t.Fatalf("planMuteMinutes(%d) = %d, want %d", minutes, got, want)
		}
	}
}

func TestHasOpenChatReport(t *testing.T) {
	rows := []model.ChatReport{
		{ID: "r1", MessageID: "m1", ReporterID: "u1", Status: model.ReportOpen},
		{ID: "r2", MessageID: "m2", ReporterID: "u1", Status: model.ReportResolved},
		{ID: "r3", MessageID: "m3", ReporterID: "u2", Status: model.ReportDismissed},
	}

	cases := []struct {
		name       string
		reporterID string
		messageID  string
		want       bool
	}{
		{"已有 open 举报", "u1", "m1", true},
		// 已处理 / 已驳回不算重复：否则用户被误判一次就再也不能举报同一条消息。
		{"已处理的不算重复", "u1", "m2", false},
		{"已驳回的不算重复", "u2", "m3", false},
		{"同一人不同消息", "u1", "m3", false},
		{"不同人同一消息", "u9", "m1", false},
		{"空 reporter", "", "m1", false},
		{"空 message", "u1", "", false},
	}
	for _, tc := range cases {
		if got := hasOpenChatReport(rows, tc.reporterID, tc.messageID); got != tc.want {
			t.Fatalf("%s: hasOpenChatReport(%q, %q) = %v, want %v",
				tc.name, tc.reporterID, tc.messageID, got, tc.want)
		}
	}

	if hasOpenChatReport(nil, "u1", "m1") {
		t.Fatal("空列表不该判定为重复举报")
	}
}

func TestNormalizeReportStatus(t *testing.T) {
	cases := []struct {
		raw     string
		want    model.ChatReportStatus
		wantErr bool
	}{
		{"", "", false},
		{"  ", "", false},
		{"all", "", false},
		{"ALL", "", false},
		{"open", model.ReportOpen, false},
		{" RESOLVED ", model.ReportResolved, false},
		{"dismissed", model.ReportDismissed, false},
		{"pending", "", true},
		{"待处理", "", true},
	}
	for _, tc := range cases {
		got, err := normalizeReportStatus(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("normalizeReportStatus(%q): expected error", tc.raw)
			}
			penaltyAppError(t, err, 400, "bad_request")
			continue
		}
		if err != nil {
			t.Fatalf("normalizeReportStatus(%q): unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("normalizeReportStatus(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

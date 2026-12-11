package service

import (
	"errors"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 判罚侧的测试只覆盖「纯函数」：类型文案、入参归一（列宽 / 对象必填）、
// 列表过滤归一。这些都是无 IO 的判定，一张表就能把边界钉死；
// 真正的落库、联表取名称、撤销并发由手工联调覆盖（本仓库单测不依赖 Postgres）。
//
// 为什么值得单独测：这几条规则一旦回归，线上表现是「判罚写了但类型全变未知」
// 或者「后台按类型筛选永远空列表」—— 两种都不会报错，只会让运营以为系统没数据。

// penaltyAppError 取出 *AppError 并断言状态码与 code。
func penaltyAppError(t *testing.T, err error, wantStatus int, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %q, got nil", wantCode)
	}
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError, got %T: %v", err, err)
	}
	if appErr.Status != wantStatus {
		t.Fatalf("status = %d, want %d (err: %v)", appErr.Status, wantStatus, err)
	}
	if appErr.Code != wantCode {
		t.Fatalf("code = %q, want %q", appErr.Code, wantCode)
	}
}

func TestPenaltyTypeLabel(t *testing.T) {
	cases := []struct {
		typ  model.PenaltyType
		want string
	}{
		{model.PenaltyDisqualify, "取消资格"},
		{model.PenaltyWithdraw, "移出报名"},
		{model.PenaltyZeroResult, "单局置零"},
		{model.PenaltyChatMute, "聊天禁言"},
		// 未知类型不能回空串：后台表格里出现一格空白，运营会以为是渲染 bug。
		{model.PenaltyType("ban"), "未知判罚"},
		{model.PenaltyType(""), "未知判罚"},
	}
	for _, tc := range cases {
		if got := penaltyTypeLabel(tc.typ); got != tc.want {
			t.Fatalf("penaltyTypeLabel(%q) = %q, want %q", tc.typ, got, tc.want)
		}
	}
}

func TestNormalizePenaltyInput(t *testing.T) {
	longReason := strings.Repeat("判", penaltyReasonMax)
	longEvidence := strings.Repeat("a", penaltyEvidenceMax)

	cases := []struct {
		name    string
		in      PenaltyInput
		want    PenaltyInput
		wantErr bool
	}{
		{
			name: "取消资格：赛事 + 战队 + 原因",
			in: PenaltyInput{
				Type: model.PenaltyDisqualify, TournamentID: "t1", TeamID: "team1", Reason: "代打",
			},
			want: PenaltyInput{
				Type: model.PenaltyDisqualify, TournamentID: "t1", TeamID: "team1", Reason: "代打",
			},
		},
		{
			name: "首尾空白被吃掉",
			in: PenaltyInput{
				Type: model.PenaltyZeroResult, TournamentID: " t1 ", TeamID: " team1 ",
				Reason: " 第 2 局判负 ", EvidenceURL: " https://x/y ",
			},
			want: PenaltyInput{
				Type: model.PenaltyZeroResult, TournamentID: "t1", TeamID: "team1",
				Reason: "第 2 局判负", EvidenceURL: "https://x/y",
			},
		},
		{
			name: "禁言：只有用户，赛事与战队留空",
			in: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", Reason: "刷屏",
			},
			want: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", Reason: "刷屏",
			},
		},
		{
			name: "原因恰好 300 字通过",
			in: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", Reason: longReason,
			},
			want: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", Reason: longReason,
			},
		},
		{
			name: "证据链接恰好 512 通过",
			in: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", EvidenceURL: longEvidence,
			},
			want: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1", EvidenceURL: longEvidence,
			},
		},
		{
			name:    "未知类型",
			in:      PenaltyInput{Type: "ban", UserID: "u1"},
			wantErr: true,
		},
		{
			name:    "空类型",
			in:      PenaltyInput{UserID: "u1"},
			wantErr: true,
		},
		{
			name: "原因超长（301 字）",
			in: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1",
				Reason: strings.Repeat("判", penaltyReasonMax+1),
			},
			wantErr: true,
		},
		{
			name: "证据链接超长（513 字节）",
			in: PenaltyInput{
				Type: model.PenaltyChatMute, UserID: "u1",
				EvidenceURL: strings.Repeat("a", penaltyEvidenceMax+1),
			},
			wantErr: true,
		},
		{
			name:    "没有任何处罚对象",
			in:      PenaltyInput{Type: model.PenaltyChatMute, Reason: "刷屏"},
			wantErr: true,
		},
	}

	for _, tc := range cases {
		got, err := normalizePenaltyInput(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("%s: expected error, got %+v", tc.name, got)
			}
			// 失败必须是 400：这是调用方传参错，不是服务器挂了。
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

func TestPenaltyTypeFilter(t *testing.T) {
	cases := []struct {
		raw     string
		want    model.PenaltyType
		wantErr bool
	}{
		{"", "", false},    // 不传 = 全部
		{"   ", "", false}, // 全空白同样回落
		{"all", "", false}, // 前端「全部」的魔法值
		{"ALL", "", false}, // 大小写不敏感
		{" disqualify ", model.PenaltyDisqualify, false},
		{"WITHDRAW", model.PenaltyWithdraw, false},
		{"zero_result", model.PenaltyZeroResult, false},
		{"chat_mute", model.PenaltyChatMute, false},
		{"ban", "", true},  // 拼错的类型必须报错，不能静默当「全部」
		{"判罚", "", true},   // 中文不能当类型
		{"chat", "", true}, // 前缀不算命中
	}
	for _, tc := range cases {
		got, err := penaltyTypeFilter(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("penaltyTypeFilter(%q): expected error", tc.raw)
			}
			penaltyAppError(t, err, 400, "bad_request")
			continue
		}
		if err != nil {
			t.Fatalf("penaltyTypeFilter(%q): unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("penaltyTypeFilter(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestNormalizePenaltyPaging(t *testing.T) {
	if got := normalizePenaltyLimit(0); got != penaltyListLimitDefault {
		t.Fatalf("limit 0 → %d, want %d", got, penaltyListLimitDefault)
	}
	if got := normalizePenaltyLimit(-10); got != penaltyListLimitDefault {
		t.Fatalf("limit -10 → %d, want %d", got, penaltyListLimitDefault)
	}
	if got := normalizePenaltyLimit(20); got != 20 {
		t.Fatalf("limit 20 → %d, want 20", got)
	}
	// 上限必须钳住：后台传 ?limit=100000 不该把整张表读进内存。
	if got := normalizePenaltyLimit(100000); got != penaltyListLimitMax {
		t.Fatalf("limit 100000 → %d, want %d", got, penaltyListLimitMax)
	}
	if got := normalizePenaltyOffset(-1); got != 0 {
		t.Fatalf("offset -1 → %d, want 0", got)
	}
	if got := normalizePenaltyOffset(40); got != 40 {
		t.Fatalf("offset 40 → %d, want 40", got)
	}
}

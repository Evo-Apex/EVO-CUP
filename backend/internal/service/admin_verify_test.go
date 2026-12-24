package service

import (
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这些用例只覆盖纯函数，不依赖数据库，CI 可直接跑。
//
// 为什么单测钉这里：审核链路的规则全在「必填校验 / 状态流转 / 分页归一」三处，
// 写库与发通知只是执行细节。把规则抽成纯函数后，边界（缺一项资料、重复提交、
// limit 超上限）能用几毫秒断言掉，而不是起一个 Postgres 手工点后台。

// completeVerifyUser 是一份「资料齐全」的选手，各用例在它之上逐项抹掉字段。
func completeVerifyUser() *model.User {
	return &model.User{
		ID:                       "user-1",
		Nickname:                 "影刃",
		EAID:                     "Apex_Shadow",
		QQ:                       "123456789",
		RankTier:                 model.RankDiamond,
		RankScreenshotURL:        "/uploads/rank/season-32.png",
		HistoryRankScreenshotURL: "/uploads/rank/history.png",
	}
}

// TestMissingPlayerVerifyFieldsMatrix 是必填校验矩阵：逐项抹掉一个字段，
// 缺失列表必须恰好命中那一项，且顺序与表单一致。
func TestMissingPlayerVerifyFieldsMatrix(t *testing.T) {
	if got := missingPlayerVerifyFields(completeVerifyUser()); len(got) != 0 {
		t.Fatalf("完整资料应无缺失，got %v", got)
	}

	cases := []struct {
		name   string
		mutate func(*model.User)
		want   string
	}{
		{"缺昵称", func(u *model.User) { u.Nickname = "" }, verifyLabelNickname},
		{"缺 EA ID", func(u *model.User) { u.EAID = "" }, verifyLabelEAID},
		{"缺 QQ", func(u *model.User) { u.QQ = "" }, verifyLabelQQ},
		{"缺上赛季排位图", func(u *model.User) { u.RankScreenshotURL = "" }, verifyLabelRankScreenshot},
		{"缺历史段位图", func(u *model.User) { u.HistoryRankScreenshotURL = "" }, verifyLabelHistoryScreenshot},
		// 空格串语义上等于没填：前端表单空值可能带空白，不该被当成合法资料。
		{"昵称只有空白", func(u *model.User) { u.Nickname = "   " }, verifyLabelNickname},
		{"QQ 只有空白", func(u *model.User) { u.QQ = " \t " }, verifyLabelQQ},
		{"截图只有空白", func(u *model.User) { u.RankScreenshotURL = "\n" }, verifyLabelRankScreenshot},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user := completeVerifyUser()
			tc.mutate(user)
			got := missingPlayerVerifyFields(user)
			if len(got) != 1 || got[0] != tc.want {
				t.Fatalf("missing = %v, want [%s]", got, tc.want)
			}
			// 校验函数必须把同一个缺失项翻译成 400 且在文案里点名，
			// 否则前端只能显示笼统的“资料不完整”，玩家不知道该补哪一个。
			err := validatePlayerVerifySubmission(user)
			appErr := requireAppError(t, err, http.StatusBadRequest)
			if !strings.Contains(appErr.Message, tc.want) {
				t.Fatalf("message = %q, want contains %q", appErr.Message, tc.want)
			}
		})
	}
}

// TestMissingPlayerVerifyFieldsAllMissing 五个必填项全空时按表单顺序一次列全。
func TestMissingPlayerVerifyFieldsAllMissing(t *testing.T) {
	got := missingPlayerVerifyFields(&model.User{ID: "user-1"})
	want := []string{
		verifyLabelNickname,
		verifyLabelEAID,
		verifyLabelQQ,
		verifyLabelRankScreenshot,
		verifyLabelHistoryScreenshot,
	}
	if len(got) != len(want) {
		t.Fatalf("missing = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("missing[%d] = %q, want %q (%v)", i, got[i], want[i], got)
		}
	}
	if err := validatePlayerVerifySubmission(&model.User{ID: "user-1"}); err == nil {
		t.Fatal("全空资料必须拒绝提交")
	}
}

// TestValidatePlayerVerifySubmissionAcceptsComplete 资料齐全时返回 nil（不是空 AppError）。
func TestValidatePlayerVerifySubmissionAcceptsComplete(t *testing.T) {
	if err := validatePlayerVerifySubmission(completeVerifyUser()); err != nil {
		t.Fatalf("完整资料应通过，got %v", err)
	}
}

// TestPlayerVerifySubmitTarget 状态流转：只有 approved 是终态，重复提交 409。
func TestPlayerVerifySubmitTarget(t *testing.T) {
	for _, current := range []model.VerifyStatus{model.VerifyNone, model.VerifyPending, model.VerifyRejected, ""} {
		next, err := playerVerifySubmitTarget(current)
		if err != nil {
			t.Fatalf("状态 %q 应允许提交，got error %v", current, err)
		}
		if next != model.VerifyPending {
			t.Fatalf("状态 %q 提交后应为 pending，got %q", current, next)
		}
	}

	_, err := playerVerifySubmitTarget(model.VerifyApproved)
	appErr := requireAppError(t, err, http.StatusConflict)
	if appErr.Message != "当前已是审核通过状态" {
		t.Fatalf("message = %q，文案需固定，前端按它提示", appErr.Message)
	}
}

// TestNormalizePlayerVerifyReviewStatus 审核结果只认 approved / rejected。
func TestNormalizePlayerVerifyReviewStatus(t *testing.T) {
	cases := map[string]model.VerifyStatus{
		"approved":  model.VerifyApproved,
		"APPROVED":  model.VerifyApproved,
		" Approved": model.VerifyApproved,
		"rejected":  model.VerifyRejected,
		"Rejected ": model.VerifyRejected,
	}
	for raw, want := range cases {
		got, err := normalizePlayerVerifyReviewStatus(raw)
		if err != nil {
			t.Fatalf("raw %q 应通过，got error %v", raw, err)
		}
		if got != want {
			t.Fatalf("raw %q -> %q, want %q", raw, got, want)
		}
	}

	// pending / none 不能作为审核结果：一个条目「审核后仍是待审」是自相矛盾的状态。
	for _, raw := range []string{"", "  ", "pending", "none", "all", "banana"} {
		_, err := normalizePlayerVerifyReviewStatus(raw)
		requireAppError(t, err, http.StatusBadRequest)
	}
}

// TestNormalizePlayerVerifyLimit limit 归一：默认 50、上限 200。
func TestNormalizePlayerVerifyLimit(t *testing.T) {
	cases := map[int]int{
		-100: playerVerifyListDefault,
		-1:   playerVerifyListDefault,
		0:    playerVerifyListDefault,
		1:    1,
		50:   playerVerifyListDefault,
		199:  199,
		200:  playerVerifyListMax,
		201:  playerVerifyListMax,
		1e9:  playerVerifyListMax,
	}
	for raw, want := range cases {
		if got := normalizePlayerVerifyLimit(raw); got != want {
			t.Fatalf("limit %d -> %d, want %d", raw, got, want)
		}
	}
}

// TestNormalizePlayerVerifyOffset offset 归一：负数按 0。
func TestNormalizePlayerVerifyOffset(t *testing.T) {
	cases := map[int]int{-5: 0, 0: 0, 7: 7}
	for raw, want := range cases {
		if got := normalizePlayerVerifyOffset(raw); got != want {
			t.Fatalf("offset %d -> %d, want %d", raw, got, want)
		}
	}
}

// TestPlayerVerifyStatusFilter 后台状态过滤：空 / all 不筛，未知状态 400。
func TestPlayerVerifyStatusFilter(t *testing.T) {
	for _, raw := range []string{"", "  ", "all", "ALL"} {
		if _, hasFilter, err := playerVerifyStatusFilter(raw); err != nil || hasFilter {
			t.Fatalf("raw %q 应表示不筛选，got hasFilter=%v err=%v", raw, hasFilter, err)
		}
	}
	for _, tc := range []struct {
		raw  string
		want model.VerifyStatus
	}{
		{"pending", model.VerifyPending},
		{"PENDING", model.VerifyPending},
		{"approved", model.VerifyApproved},
		{"rejected", model.VerifyRejected},
		{"none", model.VerifyNone},
	} {
		got, hasFilter, err := playerVerifyStatusFilter(tc.raw)
		if err != nil || !hasFilter {
			t.Fatalf("raw %q 应筛选，got hasFilter=%v err=%v", tc.raw, hasFilter, err)
		}
		if got != tc.want {
			t.Fatalf("raw %q -> %q, want %q", tc.raw, got, tc.want)
		}
	}
	for _, raw := range []string{"banana", "pend"} {
		_, _, err := playerVerifyStatusFilter(raw)
		requireAppError(t, err, http.StatusBadRequest)
	}
}

// TestNormalizePlayerVerifyNote 备注去空白、按字符限长 300。
func TestNormalizePlayerVerifyNote(t *testing.T) {
	got, err := normalizePlayerVerifyNote("  历史段位对不上  ")
	if err != nil || got != "历史段位对不上" {
		t.Fatalf("note = %q err %v", got, err)
	}
	if got, err := normalizePlayerVerifyNote(strings.Repeat("审", playerVerifyNoteMax)); err != nil || len([]rune(got)) != playerVerifyNoteMax {
		t.Fatalf("%d 字应通过，got len=%d err=%v", playerVerifyNoteMax, len([]rune(got)), err)
	}
	_, err = normalizePlayerVerifyNote(strings.Repeat("审", playerVerifyNoteMax+1))
	requireAppError(t, err, http.StatusBadRequest)
}

// TestNormalizePlayerVerifyAction 动作白名单：空 = 传统 status 审核，只认 request_info。
func TestNormalizePlayerVerifyAction(t *testing.T) {
	// 空 action 不是错误：老前端只发 status，这条分支要继续放行。
	for _, raw := range []string{"", "  ", "\n"} {
		if got, err := normalizePlayerVerifyAction(raw); err != nil || got != "" {
			t.Fatalf("空 action %q 应表示传统审核，got %q err %v", raw, got, err)
		}
	}
	// 大小写 / 横杠 / 空格都归一：前端把枚举写成 request-info 不该 400。
	for _, raw := range []string{"request_info", "REQUEST_INFO", " request-info ", "Request_Info"} {
		if got, err := normalizePlayerVerifyAction(raw); err != nil || got != playerVerifyActionRequestInfo {
			t.Fatalf("raw %q 应归一到 request_info，got %q err %v", raw, got, err)
		}
	}
	// approve / reject 不能再写成 action：同一件事两条写法，
	// 前端改哪条、审计记哪条都没有标准。
	for _, raw := range []string{"approve", "reject", "requestInformation", "补充资料"} {
		_, err := normalizePlayerVerifyAction(raw)
		requireAppError(t, err, http.StatusBadRequest)
	}
}

// TestPlayerVerifyRequestInfoTarget 状态机：只有 pending 能「要求补充」。
//
// 三种拒绝都是 409 而不是 400：请求本身合法，是当前状态不允许。
func TestPlayerVerifyRequestInfoTarget(t *testing.T) {
	if err := playerVerifyRequestInfoTarget(model.VerifyPending); err != nil {
		t.Fatalf("pending 应允许要求补充：%v", err)
	}

	cases := []struct {
		status model.VerifyStatus
		want   string
	}{
		// 已通过是终态：改回待审等于撤销一次通过，资格会在选手不知情时消失。
		{model.VerifyApproved, "已通过审核"},
		// 已驳回已经带着理由回到选手手上，该等他自己重新提交。
		{model.VerifyRejected, "已被驳回"},
		// none：他根本没提交过，没有可补充的资料。
		{model.VerifyNone, "还没有提交"},
		{model.VerifyStatus("weird"), "还没有提交"},
	}
	for _, tc := range cases {
		err := playerVerifyRequestInfoTarget(tc.status)
		appErr := requireAppError(t, err, http.StatusConflict)
		if !strings.Contains(appErr.Message, tc.want) {
			t.Fatalf("状态 %q 的文案 = %q，应包含 %q", tc.status, appErr.Message, tc.want)
		}
	}
}

// TestNormalizePlayerVerifyRequestNote 「要求补充」的备注必填、最长 300。
func TestNormalizePlayerVerifyRequestNote(t *testing.T) {
	// 空备注必须 400：它就是通知正文，写空等于只发一句「要求补充」而不说补什么。
	for _, raw := range []string{"", "   ", "\n\t"} {
		_, err := normalizePlayerVerifyRequestNote(raw)
		appErr := requireAppError(t, err, http.StatusBadRequest)
		if !strings.Contains(appErr.Message, "补充") {
			t.Fatalf("空备注的文案 = %q，应说明要填什么", appErr.Message)
		}
	}
	if got, err := normalizePlayerVerifyRequestNote("  请补上 S32 截图  "); err != nil || got != "请补上 S32 截图" {
		t.Fatalf("备注应去空白，got %q err %v", got, err)
	}
	// 300 字上限沿用审核备注的口径（与 users.verify_note 的列宽一致）。
	if _, err := normalizePlayerVerifyRequestNote(strings.Repeat("补", playerVerifyNoteMax)); err != nil {
		t.Fatalf("%d 字应通过，got %v", playerVerifyNoteMax, err)
	}
	_, err := normalizePlayerVerifyRequestNote(strings.Repeat("补", playerVerifyNoteMax+1))
	requireAppError(t, err, http.StatusBadRequest)
}

// TestPlayerVerifyUpdates 锁死两条写库 map 的形状（不碰数据库）。
//
// 「要求补充」与「重新提交」改的是同一列 verify_note，方向却相反：
// 前者写进去、后者清掉；两个 map 各写错一次，队列里就会看到
// 「要求补充」消失了、或者审核员永远读到自己写过的旧要求。
func TestPlayerVerifyUpdates(t *testing.T) {
	// 1. 要求补充：状态显式回到 pending、写 note、绝不动 verified_at / verified_by。
	request := playerVerifyRequestInfoUpdates("请补上 S32 截图")
	if request["verify_status"] != string(model.VerifyPending) {
		t.Fatalf("要求补充后状态应保持 pending：%+v", request)
	}
	if request["verify_note"] != "请补上 S32 截图" {
		t.Fatalf("要求补充要写进 verify_note：%+v", request)
	}
	for _, column := range []string{"verified_at", "verified_by"} {
		if _, ok := request[column]; ok {
			t.Fatalf("要求补充不是审核结论，不该写 %s：%+v", column, request)
		}
	}

	// 2. 重新提交：清空 note，两个审核时间列显式置 nil（map 里 nil 写 NULL）。
	submit := playerVerifySubmitUpdates(model.VerifyPending, "波 P34 备注落库验证")
	if submit["verify_note"] != "" {
		t.Fatalf("重新提交必须清空 verify_note：%+v", submit)
	}
	if submit["verify_request_note"] != "波 P34 备注落库验证" {
		t.Fatalf("选手备注应写入 verify_request_note：%+v", submit)
	}
	// 备注为空时写空串（不是 NULL 也不是跳过）——每次提交覆盖旧话术。
	blank := playerVerifySubmitUpdates(model.VerifyPending, "")
	if v, ok := blank["verify_request_note"]; !ok || v != "" {
		t.Fatalf("空备注应显式清空 verify_request_note：%+v", blank)
	}
	if submit["verify_status"] != string(model.VerifyPending) {
		t.Fatalf("重新提交后应为 pending：%+v", submit)
	}
	for _, column := range []string{"verified_at", "verified_by"} {
		value, ok := submit[column]
		if !ok {
			t.Fatalf("重新提交必须清空 %s（缺键会让旧时间留在库里）：%+v", column, submit)
		}
		if value != nil {
			t.Fatalf("%s 应写 NULL，got %v", column, value)
		}
	}
}

// TestPlayerVerifyRequestNotifyBody 通知正文不超 280 字、长的备注显式截断。
//
// Notify 是按 280 字硬截的：直接拼 300 字的备注会把句子砍在半截，
// 这里锁死「截到 200 + 省略号」，用户至少知道去资料页看完整的要求。
func TestPlayerVerifyRequestNotifyBody(t *testing.T) {
	short := playerVerifyRequestNotifyBody("请补上 S32 截图")
	if !strings.Contains(short, "请补上 S32 截图") {
		t.Fatalf("短备注应原样带进正文：%q", short)
	}
	if !strings.Contains(short, "/profile") && !strings.Contains(short, "个人资料") {
		t.Fatalf("正文要告诉用户去哪里补：%q", short)
	}

	long := playerVerifyRequestNotifyBody(strings.Repeat("补", playerVerifyNoteMax))
	if utf8.RuneCountInString(long) > 280 {
		t.Fatalf("通知正文超过 280 字会被 Notify 截断：%d", utf8.RuneCountInString(long))
	}
	if !strings.Contains(long, "…") {
		t.Fatalf("长备注要显式截断并补省略号：%q", long)
	}
}

// TestNormalizePlayerNickname 昵称 2-24 个字符，空串合法（还没填 / 清空）。
func TestNormalizePlayerNickname(t *testing.T) {
	if got, err := normalizePlayerNickname("  "); err != nil || got != "" {
		t.Fatalf("空昵称应为空串且合法，got %q err %v", got, err)
	}
	if got, err := normalizePlayerNickname("  影刃  "); err != nil || got != "影刃" {
		t.Fatalf("昵称应去空白，got %q err %v", got, err)
	}
	// 中文按字计数：24 个汉字是合法上限，25 个才拒绝。
	if _, err := normalizePlayerNickname(strings.Repeat("影", playerNicknameMaxRunes)); err != nil {
		t.Fatalf("%d 个汉字应通过，got %v", playerNicknameMaxRunes, err)
	}
	_, err := normalizePlayerNickname(strings.Repeat("影", playerNicknameMaxRunes+1))
	requireAppError(t, err, http.StatusBadRequest)
	_, err = normalizePlayerNickname("影")
	requireAppError(t, err, http.StatusBadRequest)
}

// TestNormalizePlayerQQ QQ 为 5-16 位纯数字，空串合法。
func TestNormalizePlayerQQ(t *testing.T) {
	if got, err := normalizePlayerQQ("  "); err != nil || got != "" {
		t.Fatalf("空 QQ 应为空串且合法，got %q err %v", got, err)
	}
	if got, err := normalizePlayerQQ(" 123456 "); err != nil || got != "123456" {
		t.Fatalf("QQ 应去空白，got %q err %v", got, err)
	}
	for _, ok := range []string{"12345", "123456789", "1234567890123456"} {
		if _, err := normalizePlayerQQ(ok); err != nil {
			t.Fatalf("QQ %q 应通过，got %v", ok, err)
		}
	}
	for _, bad := range []string{"1234", "12345678901234567", "12345a", "12 345", "1234-6", "１2345"} {
		_, err := normalizePlayerQQ(bad)
		requireAppError(t, err, http.StatusBadRequest)
	}
}

// TestNormalizePlayerImageURL 截图地址白名单：/uploads/ 或 http(s)，长度 512。
func TestNormalizePlayerImageURL(t *testing.T) {
	if got, err := normalizePlayerImageURL("   ", "历史段位截图"); err != nil || got != "" {
		t.Fatalf("空地址应合法，got %q err %v", got, err)
	}
	if got, err := normalizePlayerImageURL("  /uploads/rank/a.png  ", "历史段位截图"); err != nil || got != "/uploads/rank/a.png" {
		t.Fatalf("站内地址应去空白，got %q err %v", got, err)
	}
	for _, ok := range []string{
		"/uploads/rank/a.png",
		"http://example.com/a.png",
		"https://cdn.example.com/a.png",
		"/uploads/" + strings.Repeat("a", playerImageURLMaxRunes-len("/uploads/")), // 恰好 512
	} {
		if _, err := normalizePlayerImageURL(ok, "上赛季排位截图"); err != nil {
			t.Fatalf("地址 %q 应通过，got %v", ok, err)
		}
	}
	for _, bad := range []string{
		"/uploads/../etc/passwd",
		"javascript:alert(1)",
		"data:image/png;base64,AAAA",
		"https://",
		"//cdn.example.com/a.png",
		"rank/a.png",
		"/uploads/" + strings.Repeat("a", playerImageURLMaxRunes-len("/uploads/")+1), // 513
	} {
		_, err := normalizePlayerImageURL(bad, "历史段位截图")
		requireAppError(t, err, http.StatusBadRequest)
	}

	// 报错里必须带字段名：表单有两个截图上传框，只说“地址不合法”玩家不知道是哪个。
	_, err := normalizePlayerImageURL("javascript:alert(1)", "历史段位截图")
	appErr := requireAppError(t, err, http.StatusBadRequest)
	if !strings.Contains(appErr.Message, "历史段位截图") {
		t.Fatalf("message = %q, want contains 字段名", appErr.Message)
	}
}

// requireAppError 断言错误是带指定状态的 *AppError，并返回它供进一步断言。
func requireAppError(t *testing.T, err error, wantStatus int) *AppError {
	t.Helper()
	if err == nil {
		t.Fatalf("期望 %d 错误，实际为 nil", wantStatus)
	}
	appErr, ok := err.(*AppError)
	if !ok {
		t.Fatalf("期望 *AppError，实际 %T: %v", err, err)
	}
	if appErr.Status != wantStatus {
		t.Fatalf("状态码 = %d，期望 %d（message=%q）", appErr.Status, wantStatus, appErr.Message)
	}
	return appErr
}

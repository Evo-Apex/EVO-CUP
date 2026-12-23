package service

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 聊天侧的测试只覆盖「纯函数 + 注入时钟的限流器」：
// 房间解析、正文校验、游标解析、频率与重复检测都是无 IO 的判定，
// 用一张表就能把边界钉死；落库与广播属于集成行为，交给手工联调与 SSE 手测。
//
// 这些用例一旦回归，线上表现是「发言莫名被拦」或「限流永远不生效」——
// 两种都比崩溃更难排查，所以宁可多写几行断言。

// chatAppError 取出 *AppError，并断言状态码与 code。
func chatAppError(t *testing.T, err error, wantStatus int, wantCode string) {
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

func TestNormalizeChatRoomType(t *testing.T) {
	cases := []struct {
		raw  string
		want model.ChatRoomType
	}{
		{"", model.RoomGlobal},         // 未指定房间 = 世界频道
		{"   ", model.RoomGlobal},      // 全是空白同样回落
		{"global", model.RoomGlobal},   // 标准值
		{" GLOBAL ", model.RoomGlobal}, // 大小写与首尾空白都该被吃掉
		{"world", model.RoomGlobal},    // 前端路由里的别名
		{"世界", model.RoomGlobal},       // 中文别名
		{"team", model.RoomTeam},
		{"Teams", model.RoomTeam},
		{"战队频道", model.RoomTeam},
		{"tournament", model.RoomTournament},
		{"event", model.RoomTournament},
		{"赛事", model.RoomTournament},
	}
	for _, tc := range cases {
		got, err := normalizeChatRoomType(tc.raw)
		if err != nil {
			t.Fatalf("normalizeChatRoomType(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("normalizeChatRoomType(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestNormalizeChatRoomTypeRejectsUnknown(t *testing.T) {
	for _, raw := range []string{"private", "dm", "队伍", "global2"} {
		_, err := normalizeChatRoomType(raw)
		chatAppError(t, err, http.StatusBadRequest, "bad_request")
	}
}

func TestValidateChatBody(t *testing.T) {
	ok := []struct {
		raw  string
		want string
	}{
		{"你好", "你好"},
		{"  你好  ", "你好"},                                     // 去首尾空白
		{"不\n要\n\n刷\n屏", "不 要 刷 屏"},                          // 换行折叠成单空格，避免「换行刷屏」绕过字数限制
		{"a\t\tb", "a b"},                                    // 制表符同理
		{strings.Repeat("字", 200), strings.Repeat("字", 200)}, // 刚好 200 字：放行
	}
	for _, tc := range ok {
		got, err := validateChatBody(tc.raw)
		if err != nil {
			t.Fatalf("validateChatBody(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("validateChatBody(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	bad := []string{
		"",
		"   ",
		"\n\n\n",
		strings.Repeat("字", 201), // 超 1 个字符也必须拦
		strings.Repeat("a", 400),
	}
	for _, raw := range bad {
		_, err := validateChatBody(raw)
		chatAppError(t, err, http.StatusBadRequest, "bad_request")
	}
}

func TestNormalizeChatText(t *testing.T) {
	cases := []struct{ a, b string }{
		{"刷屏!!!", "刷屏"},
		{"不 要 刷 屏", "不要刷屏"},
		{"Hello", "hello"},
		{"🔥🔥", "🔥🔥"}, // 符号（emoji）保留：否则纯表情刷屏永远判不出重复
	}
	for _, tc := range cases {
		if normalizeChatText(tc.a) != normalizeChatText(tc.b) {
			t.Fatalf("normalizeChatText(%q)=%q != normalizeChatText(%q)=%q",
				tc.a, normalizeChatText(tc.a), tc.b, normalizeChatText(tc.b))
		}
	}
	if normalizeChatText("！！！") != "" {
		t.Fatalf("标点应被归一化为空串")
	}
}

func TestChatLimiterRateWindow(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	limiter := newChatLimiter(func() time.Time { return now })

	// 10 条/分钟：前 10 条全部放行。每条内容不同，确保命中的是「频率」而不是「重复」。
	body := func(i int) string { return "第" + strconv.Itoa(i) + "条" }
	for i := 0; i < chatRatePerWindow; i++ {
		if err := limiter.check("user-1", body(i)); err != nil {
			t.Fatalf("message %d should pass, got %v", i+1, err)
		}
		now = now.Add(time.Second)
	}

	// 第 11 条落在同一分钟内 → 429 chat_slow_down。
	err := limiter.check("user-1", body(chatRatePerWindow))
	chatAppError(t, err, http.StatusTooManyRequests, "chat_slow_down")

	// 另一个用户有独立配额：限流不能变成「一个人刷满全站闭嘴」。
	if err := limiter.check("user-2", body(0)); err != nil {
		t.Fatalf("other user should not be throttled: %v", err)
	}

	// 把时钟推到窗口外，配额恢复。
	now = now.Add(chatRateWindow + time.Second)
	if err := limiter.check("user-1", body(0)); err != nil {
		t.Fatalf("window should have slid, got %v", err)
	}
}

func TestChatLimiterDuplicateDetection(t *testing.T) {
	now := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)
	limiter := newChatLimiter(func() time.Time { return now })

	// 第 1、2 次放行（手滑重发是真实场景），第 3 次起拦。
	// 注意：限流器吃的是「已归一化」的文本（service 层在调用前会先归一化），
	// 这里也照同一条约定传，否则测的就不是生产路径了。
	text := normalizeChatText("别刷屏")
	if err := limiter.check("spammer", text); err != nil {
		t.Fatalf("first message should pass: %v", err)
	}
	if err := limiter.check("spammer", text); err != nil {
		t.Fatalf("second message should pass: %v", err)
	}
	err := limiter.check("spammer", text)
	chatAppError(t, err, http.StatusTooManyRequests, "chat_duplicate")

	// 归一化后相同的内容同样算重复：加标点、改大小写、插空格都绕不过去。
	now = now.Add(time.Second)
	err = limiter.check("spammer", normalizeChatText("别 刷 屏!!!"))
	chatAppError(t, err, http.StatusTooManyRequests, "chat_duplicate")

	// 换个人不受影响。
	if err := limiter.check("other", text); err != nil {
		t.Fatalf("other user should pass: %v", err)
	}

	// 60 秒后窗口滑过，可以重新发。
	now = now.Add(chatDupWindow + time.Second)
	if err := limiter.check("spammer", text); err != nil {
		t.Fatalf("duplicate window should have slid, got %v", err)
	}
}

func TestChatLimiterIgnoresEmptyNormalizedText(t *testing.T) {
	now := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	limiter := newChatLimiter(func() time.Time { return now })

	// 纯标点的归一化结果是空串：这种消息没有「内容」可比，不该被当成重复刷屏。
	// （它仍然受频率限制约束，那是另一条用例的事。）
	for i := 0; i < 3; i++ {
		if err := limiter.check("emoji-user", normalizeChatText("！！！")); err != nil {
			t.Fatalf("punctuation-only message %d should pass, got %v", i+1, err)
		}
		now = now.Add(time.Second)
	}
}

func TestChatLimiterSkipsEmptyUser(t *testing.T) {
	limiter := newChatLimiter(func() time.Time { return time.Now() })
	// userID 为空时不记账：否则所有「拿不到身份」的请求会共用一个桶，互相踩踏。
	for i := 0; i < chatRatePerWindow*2; i++ {
		if err := limiter.check("", "消息"); err != nil {
			t.Fatalf("empty user should never be throttled, got %v", err)
		}
	}
}

func TestParseChatCursor(t *testing.T) {
	if cursor, err := ParseChatCursor(""); err != nil || !cursor.IsZero() {
		t.Fatalf("empty cursor should be zero value, got %v / %v", cursor, err)
	}

	want := time.Date(2026, 5, 6, 7, 8, 9, 123000000, time.UTC)
	cursor, err := ParseChatCursor(want.Format(time.RFC3339Nano))
	if err != nil {
		t.Fatalf("RFC3339Nano cursor should parse: %v", err)
	}
	if !cursor.Equal(want) {
		t.Fatalf("RFC3339Nano cursor = %v, want %v", cursor, want)
	}

	// unix 毫秒：前端图省事直接传 Date.now()。
	if cursor, err = ParseChatCursor("1767592089123"); err != nil {
		t.Fatalf("millis cursor should parse: %v", err)
	}
	if !cursor.Equal(time.UnixMilli(1767592089123).UTC()) {
		t.Fatalf("millis cursor = %v", cursor)
	}

	// unix 秒：老客户端 / 脚本常用。
	if cursor, err = ParseChatCursor("1767592089"); err != nil {
		t.Fatalf("seconds cursor should parse: %v", err)
	}
	if !cursor.Equal(time.Unix(1767592089, 0).UTC()) {
		t.Fatalf("seconds cursor = %v", cursor)
	}

	// 非法格式必须报 400：静默忽略会让翻页永远停在第一页。
	_, err = ParseChatCursor("昨天")
	chatAppError(t, err, http.StatusBadRequest, "bad_request")
}

func TestChatChannelKey(t *testing.T) {
	// key 必须与 httpapi 的 SSE 订阅完全一致，否则消息「发了但收不到」。
	if got := ChatChannelKey(model.RoomGlobal, model.GlobalRoomID); got != "chat:global:"+model.GlobalRoomID {
		t.Fatalf("global key = %q", got)
	}
	if got := ChatChannelKey(model.RoomTeam, "team-1"); got != "chat:team:team-1" {
		t.Fatalf("team key = %q", got)
	}
	if got := ChatChannelKey(model.RoomTournament, "t-1"); got != "chat:tournament:t-1" {
		t.Fatalf("tournament key = %q", got)
	}
}

func TestChatMessageView(t *testing.T) {
	if chatMessageView(nil) != nil {
		t.Fatal("nil message should map to nil view")
	}

	// User 为空时只给 ID：SSE 事件可能先于用户信息到达，这里不能 panic。
	bare := chatMessageView(&model.ChatMessage{ID: "m1", UserID: "u1", Body: "hi"})
	if bare == nil || bare.User != nil {
		t.Fatalf("view without user = %+v", bare)
	}

	full := chatMessageView(&model.ChatMessage{
		ID:        "m2",
		RoomType:  model.RoomTeam,
		RoomID:    "team-1",
		UserID:    "u1",
		Body:      "hi",
		CreatedAt: time.Unix(1767592089, 0).UTC(),
		User: &model.User{
			ID:        "u1",
			Username:  "猎杀者",
			AvatarURL: "https://cdn.example.com/a.png",
			RankTier:  model.RankMaster,
		},
	})
	if full.User == nil {
		t.Fatal("view should carry user brief")
	}
	if full.User.Username != "猎杀者" || full.User.AvatarURL != "https://cdn.example.com/a.png" {
		t.Fatalf("user brief = %+v", full.User)
	}
	if full.User.RankTier != "master" || full.User.RankTierLabel != "大师" {
		t.Fatalf("rank fields = %q / %q", full.User.RankTier, full.User.RankTierLabel)
	}
}

func TestFormatChatInstantUsesUTCPlus8(t *testing.T) {
	// 2026-01-02 03:04 UTC → 东八区 11:04，避免用户看到「晚 8 小时」的禁言到期时间。
	instant := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if got := formatChatInstant(instant); got != "2026-01-02 11:04" {
		t.Fatalf("formatChatInstant = %q", got)
	}
}

func TestNormalizeChatLimits(t *testing.T) {
	if got := normalizeChatLimit(0); got != chatListDefault {
		t.Fatalf("default list limit = %d", got)
	}
	if got := normalizeChatLimit(-5); got != chatListDefault {
		t.Fatalf("negative list limit = %d", got)
	}
	if got := normalizeChatLimit(1000); got != chatListMax {
		t.Fatalf("oversized list limit = %d", got)
	}
	if got := normalizeChatLimit(7); got != 7 {
		t.Fatalf("in-range list limit = %d", got)
	}

	if got := normalizeChatAdminLimit(0); got != chatAdminLimitDefault {
		t.Fatalf("default admin limit = %d", got)
	}
	if got := normalizeChatAdminLimit(9999); got != chatAdminLimitMax {
		t.Fatalf("oversized admin limit = %d", got)
	}

	if got := normalizeChatOffset(-1); got != 0 {
		t.Fatalf("negative offset = %d", got)
	}
	if got := normalizeChatOffset(20); got != 20 {
		t.Fatalf("offset = %d", got)
	}
}

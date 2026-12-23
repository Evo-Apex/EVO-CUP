package service

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/moderation"
)

// 动态词库侧的测试同样只覆盖纯函数：
// 词校验、分类归一、加载预处理、匹配与分类优先级、建议聚合排序、since 解析。
//
// 落库与缓存刷新属于集成行为（要真库 + 时钟），交给手工联调；
// 但「运营加了一个词却拦不住」「建议列表顺序乱跳」这两类问题恰恰都出在纯函数里，
// 而且线上表现是「功能看起来加了但没生效」，比崩溃更难排查，所以这里宁可多钉几行。

// TestNormalizeChatBlockWord 覆盖运营提交词的校验规则。
func TestNormalizeChatBlockWord(t *testing.T) {
	ok := []struct {
		raw  string
		want string
	}{
		{"刷屏", "刷屏"},
		{"  代练  ", "代练"}, // 首尾空白要去掉：运营从别处粘贴时经常带空格
		{"代 练", "代 练"},   // 词内部的空格保留：归一化在匹配时才删，留档要看得懂
		{strings.Repeat("字", chatBlockWordMax), strings.Repeat("字", chatBlockWordMax)}, // 刚好 24 字：放行
	}
	for _, tc := range ok {
		got, err := normalizeChatBlockWord(tc.raw)
		if err != nil {
			t.Fatalf("normalizeChatBlockWord(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("normalizeChatBlockWord(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	bad := []string{
		"",    // 空
		"   ", // 全空白
		"单",   // 单字误伤率太高
		strings.Repeat("字", chatBlockWordMax+1), // 25 字超长
		"a,b", // 逗号会把留档拆成两个假词
		"，。",  // 归一化后为空：会命中一切文本
	}
	for _, raw := range bad {
		_, err := normalizeChatBlockWord(raw)
		chatAppError(t, err, http.StatusBadRequest, "bad_request")
	}
}

// TestParseChatBlockCategory 覆盖写路径的分类白名单（空值默认 spam，未知值 400）。
func TestParseChatBlockCategory(t *testing.T) {
	ok := []struct {
		raw  string
		want moderation.Category
	}{
		{"", moderation.CategorySpam}, // 不填按广告处理：四类里误伤最小
		{"spam", moderation.CategorySpam},
		{" insult ", moderation.CategoryInsult},
		{"POLITICAL", moderation.CategoryPolitical}, // 大小写不敏感：前端可能传大写
		{"sexual", moderation.CategorySexual},
	}
	for _, tc := range ok {
		got, err := parseChatBlockCategory(tc.raw)
		if err != nil {
			t.Fatalf("parseChatBlockCategory(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("parseChatBlockCategory(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	for _, raw := range []string{"广告", "violence", "insult,spam"} {
		_, err := parseChatBlockCategory(raw)
		chatAppError(t, err, http.StatusBadRequest, "bad_request")
	}
}

// TestChatBlockCategoryOrSpam 覆盖读路径的宽容归一：脏值一律当 spam，绝不报错。
func TestChatBlockCategoryOrSpam(t *testing.T) {
	cases := []struct {
		raw  string
		want moderation.Category
	}{
		{"insult", moderation.CategoryInsult},
		{" Political ", moderation.CategoryPolitical},
		{"", moderation.CategorySpam},      // 历史行可能没填
		{"广告", moderation.CategorySpam},    // 手工改库留下的脏值
		{"WEIRD", moderation.CategorySpam}, // 未知值
	}
	for _, tc := range cases {
		if got := chatBlockCategoryOrSpam(tc.raw); got != tc.want {
			t.Fatalf("chatBlockCategoryOrSpam(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

// TestChatBlockCategoryRank 钉住「多词命中时取哪个分类」的优先级顺序。
func TestChatBlockCategoryRank(t *testing.T) {
	order := []moderation.Category{
		moderation.CategoryPolitical,
		moderation.CategorySexual,
		moderation.CategoryInsult,
		moderation.CategorySpam,
	}
	for i := 1; i < len(order); i++ {
		if chatBlockCategoryRank(order[i-1]) >= chatBlockCategoryRank(order[i]) {
			t.Fatalf("rank 顺序错：%q 应优先于 %q", order[i-1], order[i])
		}
	}
	// 未知分类排最后：它不该抢走任何一个已知分类的展示优先级。
	if chatBlockCategoryRank(moderation.Category("weird")) <= chatBlockCategoryRank(moderation.CategorySpam) {
		t.Fatal("未知分类应排在 spam 之后")
	}
}

// TestBuildCustomWords 覆盖加载时的预处理与去重。
func TestBuildCustomWords(t *testing.T) {
	rows := []model.ChatBlocklist{
		{Word: "刷屏", Category: "insult"},
		{Word: "  ", Category: "spam"},    // 空白词：跳过
		{Word: "。。。", Category: "spam"},   // 归一化后为空：跳过（否则命中一切文本）
		{Word: "傻 逼", Category: "insult"}, // 归一化后是「傻逼」
		{Word: "傻逼", Category: "sexual"},  // 与上一行归一化后重复：跳过，保留先出现的那条
		{Word: "代练", Category: "广告"},      // 非法分类：按 spam
	}
	words := buildCustomWords(rows)
	if len(words) != 3 {
		t.Fatalf("buildCustomWords 应保留 3 个词，得到 %d：%+v", len(words), words)
	}

	want := []customWord{
		{Word: "刷屏", Normalized: moderation.Normalize("刷屏"), Category: moderation.CategoryInsult},
		{Word: "傻 逼", Normalized: moderation.Normalize("傻 逼"), Category: moderation.CategoryInsult},
		{Word: "代练", Normalized: moderation.Normalize("代练"), Category: moderation.CategorySpam},
	}
	for i := range want {
		if words[i].Word != want[i].Word || words[i].Normalized != want[i].Normalized ||
			words[i].Category != want[i].Category {
			t.Fatalf("第 %d 个词 = %+v，期望 %+v", i, words[i], want[i])
		}
	}

	// 空词库不能 panic，也不能返回非 nil 之外的东西（调用方用 len() 判空）。
	if got := buildCustomWords(nil); len(got) != 0 {
		t.Fatalf("空输入应得空切片，得到 %+v", got)
	}
}

// TestMatchCustomWords 覆盖匹配、回填原文与分类优先级。
func TestMatchCustomWords(t *testing.T) {
	words := []customWord{
		{Word: "刷屏", Normalized: moderation.Normalize("刷屏"), Category: moderation.CategoryInsult},
		{Word: "代练", Normalized: moderation.Normalize("代练"), Category: moderation.CategorySpam},
		{Word: "某政治词", Normalized: moderation.Normalize("某政治词"), Category: moderation.CategoryPolitical},
	}

	// 单命中：插空格、加标点、全角都不该绕过（走的是同一套 Normalize）。
	hits, category := matchCustomWords(words, moderation.Normalize("请勿刷 屏！！"))
	if len(hits) != 1 || hits[0] != "刷屏" {
		t.Fatalf("单命中 = %+v", hits)
	}
	if category != moderation.CategoryInsult {
		t.Fatalf("单命中分类 = %q", category)
	}

	// 多命中：命中词按词库顺序回填，分类取风险最高的那一类（政治 > 广告）。
	hits, category = matchCustomWords(words, moderation.Normalize("刷屏 代练 某政治词"))
	if len(hits) != 3 {
		t.Fatalf("多命中 = %+v", hits)
	}
	if category != moderation.CategoryPolitical {
		t.Fatalf("多命中分类 = %q，应为风险最高的 political", category)
	}

	// 未命中 / 空文本：返回 nil，调用方据此判定放行。
	if hits, category := matchCustomWords(words, moderation.Normalize("今天天气不错")); len(hits) != 0 || category != "" {
		t.Fatalf("未命中应返回空，得到 %+v / %q", hits, category)
	}
	if hits, category := matchCustomWords(words, ""); len(hits) != 0 || category != "" {
		t.Fatalf("空文本应返回空，得到 %+v / %q", hits, category)
	}
	if hits, category := matchCustomWords(nil, "任何内容"); len(hits) != 0 || category != "" {
		t.Fatalf("空词库应返回空，得到 %+v / %q", hits, category)
	}
}

// TestCheckWithCustomStaticFirst 钉住「静态词表先判」的短路行为。
//
// 关键点不是「静态词能拦」，而是「拦下时根本不碰数据库」：
// 这里给的是一个 DB 为 nil 的 Service，一旦顺序写反（先去加载词库）就会 panic。
func TestCheckWithCustomStaticFirst(t *testing.T) {
	svc := &Service{}

	verdict, err := svc.CheckWithCustom("你个傻逼")
	if err != nil {
		t.Fatalf("静态命中时不该有错误：%v", err)
	}
	if !verdict.Blocked || verdict.Category != moderation.CategoryInsult {
		t.Fatalf("静态命中判定 = %+v", verdict)
	}
	if len(verdict.Matched) == 0 {
		t.Fatal("静态命中应带回命中词，留档要用")
	}

	// 静态未命中 + 没有数据库：动态层当作空词库，放行且不 panic。
	verdict, err = svc.CheckWithCustom("今天天气不错")
	if err != nil {
		t.Fatalf("无数据库时不该报错：%v", err)
	}
	if verdict.Blocked {
		t.Fatalf("正常内容被拦：%+v", verdict)
	}

	// nil Service 也不能 panic（装配残缺时聊天不该整体崩掉）。
	var nilSvc *Service
	if _, err := nilSvc.CheckWithCustom("今天天气不错"); err != nil {
		t.Fatalf("nil Service 不该报错：%v", err)
	}
}

// TestAggregateWordSuggestions 覆盖建议聚合与排序。
func TestAggregateWordSuggestions(t *testing.T) {
	matched := []string{
		"刷屏,代练",
		"刷屏",
		"刷屏,代练,加微信",
		" 刷屏 , 代练 ,,", // 前后空白与空段都要被吃掉，否则会出现「 刷屏」这种幽灵词
	}

	got := aggregateWordSuggestions(matched, 0)
	if len(got) != 3 {
		t.Fatalf("聚合结果条数 = %d：%+v", len(got), got)
	}
	want := []WordSuggestion{
		{Word: "刷屏", Count: 4},
		{Word: "代练", Count: 3},
		{Word: "加微信", Count: 1},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("第 %d 条 = %+v，期望 %+v", i, got[i], want[i])
		}
	}

	// limit 截断：只留前 2 条（次数多的在前）。
	if truncated := aggregateWordSuggestions(matched, 2); len(truncated) != 2 || truncated[0].Word != "刷屏" {
		t.Fatalf("limit=2 结果 = %+v", truncated)
	}

	// 空输入返回空切片，前端不用处理 nil。
	if empty := aggregateWordSuggestions(nil, 10); len(empty) != 0 {
		t.Fatalf("空输入应得空切片，得到 %+v", empty)
	}
}

// TestAggregateWordSuggestionsStableOrder 钉住「同次数按词排序」：
// 次数相同时如果顺序随 map 遍历变化，后台列表每刷新一次都会跳来跳去。
func TestAggregateWordSuggestionsStableOrder(t *testing.T) {
	matched := []string{"乙,甲", "乙,甲", "丙"}
	first := aggregateWordSuggestions(matched, 10)
	for i := 0; i < 20; i++ {
		again := aggregateWordSuggestions(matched, 10)
		for j := range first {
			if first[j] != again[j] {
				t.Fatalf("排序不稳定：第 %d 次 = %+v，首次 = %+v", i, again, first)
			}
		}
	}
	// 甲、乙同次数（各 2），按词升序 → 「乙」(U+4E59) 的码位小于「甲」(U+7532)，所以乙在前。
	// 这里断言的是「确定的顺序」而不是「按拼音/笔画」：排序规则只要求可复现。
	if first[0].Word != "乙" || first[1].Word != "甲" {
		t.Fatalf("同次数排序 = %+v", first)
	}
}

// TestNormalizeChatSuggestionLimit 覆盖建议条数的默认值与上限。
func TestNormalizeChatSuggestionLimit(t *testing.T) {
	cases := []struct{ in, want int }{
		{0, chatWordSuggestionDefault},
		{-3, chatWordSuggestionDefault},
		{5, 5},
		{chatWordSuggestionMax, chatWordSuggestionMax},
		{chatWordSuggestionMax + 1, chatWordSuggestionMax},
		{9999, chatWordSuggestionMax},
	}
	for _, tc := range cases {
		if got := normalizeChatSuggestionLimit(tc.in); got != tc.want {
			t.Fatalf("normalizeChatSuggestionLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

// TestParseChatSince 覆盖未读起点的解析：空串回落 24 小时前，非法格式必须 400。
func TestParseChatSince(t *testing.T) {
	now := time.Date(2026, 6, 7, 8, 9, 10, 0, time.UTC)

	since, err := ParseChatSince("", now)
	if err != nil {
		t.Fatalf("空 since 不该报错：%v", err)
	}
	if want := now.Add(-chatUnreadDefaultWindow); !since.Equal(want) {
		t.Fatalf("空 since = %v，期望 %v", since, want)
	}

	since, err = ParseChatSince("  2026-05-06T07:08:09Z  ", now)
	if err != nil {
		t.Fatalf("RFC3339 应能解析：%v", err)
	}
	if want := time.Date(2026, 5, 6, 7, 8, 9, 0, time.UTC); !since.Equal(want) {
		t.Fatalf("RFC3339 since = %v，期望 %v", since, want)
	}

	// 带时区偏移的写法同样收（前端 toISOString 与本地时间两种都可能出现），统一折成 UTC。
	since, err = ParseChatSince("2026-05-06T15:08:09.123+08:00", now)
	if err != nil {
		t.Fatalf("带偏移的 RFC3339 应能解析：%v", err)
	}
	if want := time.Date(2026, 5, 6, 7, 8, 9, 123000000, time.UTC); !since.Equal(want) {
		t.Fatalf("偏移 since = %v，期望 %v", since, want)
	}

	// 非法格式与裸 unix 时间戳都必须 400：静默回落会让「红点数字不对」永远查不出来。
	for _, raw := range []string{"昨天", "2026-05-06", "1767592089"} {
		_, err := ParseChatSince(raw, now)
		chatAppError(t, err, http.StatusBadRequest, "bad_request")
	}
}

// TestChatPresenceWithoutHub 覆盖「没有实时总线」时的兜底。
//
// 在线人数依赖 Hub；精简装配（或单测）里 Hub 为 nil 时必须回 0 而不是 panic ——
// 这个接口会被前端每个房间轮询，崩一次就是整块界面白屏。
func TestChatPresenceWithoutHub(t *testing.T) {
	svc := &Service{}
	if got := svc.ChatPresence("global", model.GlobalRoomID); got != 0 {
		t.Fatalf("无 Hub 时在线人数 = %d，期望 0", got)
	}
	var nilSvc *Service
	if got := nilSvc.ChatPresence("global", model.GlobalRoomID); got != 0 {
		t.Fatalf("nil Service 在线人数 = %d，期望 0", got)
	}
}

// TestChatUnreadRequiresLogin 钉住「匿名也要 401」。
//
// 未读数是个人化数据，匿名访问既没意义也会让前端把 0 当成「没有未读」渲染。
// 这里 Service 的 DB 是 nil：401 必须在查库之前返回，否则就是一次 panic。
func TestChatUnreadRequiresLogin(t *testing.T) {
	svc := &Service{}
	if _, err := svc.ChatUnread(nil, "global", model.GlobalRoomID, time.Now()); err != nil {
		chatAppError(t, err, http.StatusUnauthorized, "unauthorized")
	} else {
		t.Fatal("匿名应返回 401")
	}

	anonymous := &model.User{}
	if _, err := svc.ChatUnread(anonymous, "global", model.GlobalRoomID, time.Now()); err != nil {
		chatAppError(t, err, http.StatusUnauthorized, "unauthorized")
	} else {
		t.Fatal("空 ID 用户应返回 401")
	}
}

// TestInvalidateChatBlocklistCache 钉住「后台增删词后本进程立即生效」。
func TestInvalidateChatBlocklistCache(t *testing.T) {
	chatBlocklistMu.Lock()
	chatBlocklistWords = []customWord{{Word: "刷屏", Normalized: "刷屏", Category: moderation.CategoryInsult}}
	chatBlocklistAt = time.Now()
	chatBlocklistReady = true
	chatBlocklistMu.Unlock()
	// 用例结束后把全局缓存恢复成干净状态，避免污染同包其它用例。
	t.Cleanup(func() {
		chatBlocklistMu.Lock()
		chatBlocklistWords = nil
		chatBlocklistAt = time.Time{}
		chatBlocklistReady = false
		chatBlocklistMu.Unlock()
	})

	invalidateChatBlocklistCache()

	chatBlocklistMu.Lock()
	defer chatBlocklistMu.Unlock()
	if chatBlocklistReady {
		t.Fatal("失效后 ready 应为 false，否则新词要等满 60 秒才生效")
	}
	if len(chatBlocklistWords) != 0 {
		t.Fatalf("失效后应清空词库缓存，得到 %+v", chatBlocklistWords)
	}
}

// TestIsChatUniqueViolation 覆盖「重复加词」的错误识别：它必须变成 409 而不是 500。
func TestIsChatUniqueViolation(t *testing.T) {
	if isChatUniqueViolation(nil) {
		t.Fatal("nil 不该被判成唯一冲突")
	}
	if !isChatUniqueViolation(gorm.ErrDuplicatedKey) {
		t.Fatal("gorm.ErrDuplicatedKey 应被判成唯一冲突")
	}
	pg := errors.New(`ERROR: duplicate key value violates unique constraint "idx_chat_blocklists_word" (SQLSTATE 23505)`)
	if !isChatUniqueViolation(pg) {
		t.Fatal("Postgres 23505 应被判成唯一冲突")
	}
	sqlite := errors.New("UNIQUE constraint failed: chat_blocklists.word")
	if !isChatUniqueViolation(sqlite) {
		t.Fatal("SQLite unique 应被判成唯一冲突")
	}
	if isChatUniqueViolation(errors.New("connection refused")) {
		t.Fatal("连接错误不该被判成唯一冲突")
	}
}

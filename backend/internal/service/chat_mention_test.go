package service

import (
	"strings"
	"testing"
)

// 提及解析的测试只钉纯函数 parseMentionUsernames：
// 它决定了「通知发给谁」，是本功能唯一有分支密度的部分。
// 落库与写通知属于集成行为（本包没有 DB 测试脚手架，见 chat_blocklist_test.go 的说明），
// 交给手工联调覆盖。
//
// 这些用例回归时的线上表现很隐蔽 —— 不会崩溃，只会「@ 了没反应」或「@ 一个人惊动半个群」，
// 所以宁可把边界摊开写成一张表。

func TestParseMentionUsernames(t *testing.T) {
	cases := []struct {
		name string
		body string
		want []string
	}{
		{
			// 最常见的一条：名字前后都有中文，不带空格。
			name: "正常单个",
			body: "@alice 来一把吗",
			want: []string{"alice"},
		},
		{
			// @ 后面紧跟正文（无空格）也算提及：中文/标点天然切断用户名，不需要空格兜底。
			name: "@后无空格",
			body: "@alice你好，组一局？",
			want: []string{"alice"},
		},
		{
			// 尾随标点不能被吞进用户名，否则 @alice，你好 会变成找 "alice，"。
			name: "尾随中文标点",
			body: "叫上 @alice，还有 @bob_2 一起",
			want: []string{"alice", "bob_2"},
		},
		{
			name: "多个提及保持出现顺序",
			body: "@ccc @aaa @bbb 集合",
			want: []string{"ccc", "aaa", "bbb"},
		},
		{
			// 去重按小写判：返回第一次出现的写法，后面的大小写变体一律丢弃。
			name: "重复与大小写去重",
			body: "@Alice 和 @alice 还有 @ALICE 是同一个人",
			want: []string{"Alice"},
		},
		{
			// 太短（<3）与太长（>20）都不是注册得出来的用户名。
			// 注意太长那段：整段丢弃，绝不能截前 20 个字符去碰一个同前缀的真实用户。
			name: "长度越界",
			body: "@ab @abcdefghijklmnopqrstuvwxyz @abc",
			want: []string{"abc"},
		},
		{
			// 用户名只允许 ASCII 字母数字下划线，所以 @ 后跟中文时那一段根本不是提及。
			name: "带中文",
			body: "@玩家小明 带我一个",
			want: nil,
		},
		{
			// 点号/连字符会把用户名切成半截，"ab" 不够长 → 不算提及。
			name: "带标点",
			body: "@ab.cd 和 @ab-cd 都不是用户名",
			want: nil,
		},
		{
			// 邮箱里的 @ 不算提及：紧跟在字母后面，跳过。
			name: "邮箱不算提及",
			body: "联系我 user@example.com",
			want: nil,
		},
		{
			name: "正文无提及",
			body: "今晚八点开打，缺一个辅助",
			want: nil,
		},
		{
			name: "只有 @ 没有名字",
			body: "@ @",
			want: nil,
		},
		{
			name: "空正文",
			body: "",
			want: nil,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := parseMentionUsernames(tc.body, chatMentionLimit)
			if len(got) != len(tc.want) {
				t.Fatalf("parseMentionUsernames(%q) = %v, want %v", tc.body, got, tc.want)
			}
			for i := range tc.want {
				if got[i] != tc.want[i] {
					t.Fatalf("parseMentionUsernames(%q)[%d] = %q, want %q (全部: %v)",
						tc.body, i, got[i], tc.want[i], got)
				}
			}
		})
	}
}

// TestParseMentionUsernamesLimit 钉住上限：默认 5，显式 limit 与其一致生效。
//
// 上限存在的意义是防刷 —— 一句 "@a1@a2…@a9" 不该把 9 个人的通知中心一起点亮。
func TestParseMentionUsernamesLimit(t *testing.T) {
	body := "@aaa @bbb @ccc @ddd @eee @fff @ggg"

	// 默认上限（chatMentionLimit = 5）：只取前 5 个，且顺序不变。
	got := parseMentionUsernames(body, chatMentionLimit)
	if want := []string{"aaa", "bbb", "ccc", "ddd", "eee"}; !equalStrings(got, want) {
		t.Fatalf("默认上限 = %v, want %v", got, want)
	}

	// limit <= 0 回落到默认值：调用方漏传参数不该变成「一个都不通知」。
	if got := parseMentionUsernames(body, 0); len(got) != chatMentionLimit {
		t.Fatalf("limit=0 应回落到 %d，得到 %d 个: %v", chatMentionLimit, len(got), got)
	}
	if got := parseMentionUsernames(body, -3); len(got) != chatMentionLimit {
		t.Fatalf("limit<0 应回落到 %d，得到 %d 个: %v", chatMentionLimit, len(got), got)
	}

	// 显式更小的 limit 生效。
	if got := parseMentionUsernames(body, 2); !equalStrings(got, []string{"aaa", "bbb"}) {
		t.Fatalf("limit=2 = %v", got)
	}

	// 上限是「去重后」的个数：重复项不该白白占掉名额。
	dup := "@aaa @aaa @bbb @ccc @ddd @eee @fff"
	if got := parseMentionUsernames(dup, 3); !equalStrings(got, []string{"aaa", "bbb", "ccc"}) {
		t.Fatalf("去重后截断 = %v", got)
	}
}

// TestParseMentionUsernamesKeepsBodyOrder 单独钉一遍顺序：
// 通知文案里作者名字在前、摘要一长串，被 @ 的人看到的先后顺序应当与原文一致，
// 换成 map 迭代就会变成随机顺序（这也是实现里用切片累加、只在查重时用 map 的原因）。
func TestParseMentionUsernamesKeepsBodyOrder(t *testing.T) {
	body := "@zzt @yyt @xxt"
	got := parseMentionUsernames(body, chatMentionLimit)
	if !equalStrings(got, []string{"zzt", "yyt", "xxt"}) {
		t.Fatalf("顺序被打乱: %v", got)
	}
	if strings.Join(got, ",") != "zzt,yyt,xxt" {
		t.Fatalf("顺序被打乱: %v", got)
	}
}

// TestChatMentionLink 钉住通知落地页的两种形状：
// 世界频道省略 roomId（前端默认就是它），战队 / 赛事频道必须带上，否则点进去落错频道。
func TestChatMentionLink(t *testing.T) {
	if got, want := chatMentionLink("global", "00000000-0000-0000-0000-000000000000"), "/chat?room=global"; got != want {
		t.Fatalf("global link = %q, want %q", got, want)
	}
	if got, want := chatMentionLink("team", "team-1"), "/chat?room=team&roomId=team-1"; got != want {
		t.Fatalf("team link = %q, want %q", got, want)
	}
	if got, want := chatMentionLink("tournament", "a b"), "/chat?room=tournament&roomId=a+b"; got != want {
		t.Fatalf("tournament link 需要转义 = %q, want %q", got, want)
	}
}

// equalStrings 是「顺序敏感」的切片比较：nil 与空切片等价。
func equalStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range want {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

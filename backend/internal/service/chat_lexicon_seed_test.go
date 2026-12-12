package service

import (
	"strings"
	"testing"
)

// 默认词库的规则全部压在纯函数上（defaultChatBlocklistWords /
// normalizeDefaultChatBlocklistWords / shouldSeedDefaultChatBlocklist），
// 所以这里不需要 Postgres：写库那一步只在「表为空」时发生一次，
// 真正容易写错的是「词表本身能不能入库、能不能命中」。

// TestDefaultChatBlocklistWords 覆盖默认词表本身的三条硬约束：
//   - 数量恰好 20；
//   - 每个词都能通过后台新增词库的同一套校验（2–24 字、不含英文逗号、不只由标点组成）；
//   - 归一化后互不重复（否则库里两行永远抢不到同一条留档的计数）。
func TestDefaultChatBlocklistWords(t *testing.T) {
	words := defaultChatBlocklistWords()
	if len(words) != 20 {
		t.Fatalf("默认词库应为 20 个词，got %d：%v", len(words), words)
	}

	seen := make(map[string]string, len(words))
	for _, word := range words {
		// 直接借用后台新增词库的校验：默认词如果能被它拒掉，
		// 说明这批词写进去之后运营连改都不能改（改回同样的值也会被拒）。
		if _, err := normalizeChatBlockWord(word); err != nil {
			t.Fatalf("默认词 %q 不合法：%v", word, err)
		}
		if strings.Contains(word, ",") {
			t.Fatalf("默认词 %q 含英文逗号，会把 matched 列拆成两个假词", word)
		}
		normalized := normalizeDefaultChatBlocklistWords([]string{word})
		if len(normalized) != 1 {
			t.Fatalf("默认词 %q 归一化后应保留一条，got %v", word, normalized)
		}
		if prev, dup := seen[normalized[0]]; dup {
			t.Fatalf("默认词 %q 与 %q 归一化后重复", word, prev)
		}
		seen[normalized[0]] = word
	}

	// 抽几个最常被搜的词钉住：它们是这个功能存在的理由，
	// 被谁顺手删掉时，后台列表看起来仍然「有 20 个词」。
	for _, required := range []string{"外挂", "代练", "炸鱼", "透视", "陪玩代练"} {
		if _, ok := seen[required]; !ok {
			t.Fatalf("默认词库缺少 %q：%v", required, words)
		}
	}
}

// TestNormalizeDefaultChatBlocklistWords 覆盖默认词表的清洗：
// 空白与「中间带空格」的近义写法要去重、空词与纯标点要丢掉，且保留原顺序。
func TestNormalizeDefaultChatBlocklistWords(t *testing.T) {
	cases := []struct {
		name  string
		input []string
		want  []string
	}{
		{
			name:  "去首尾空白并保留原顺序",
			input: []string{" 外挂 ", "代练"},
			want:  []string{"外挂", "代练"},
		},
		{
			// 「外 挂」与「外挂」在匹配时是同一个词（Normalize 删分隔符），库里只要一行。
			name:  "归一化后相同的词只留第一个",
			input: []string{"外挂", "外 挂", "代 练"},
			want:  []string{"外挂", "代 练"},
		},
		{
			name:  "空词与纯空白丢掉",
			input: []string{"", "   ", "刷分"},
			want:  []string{"刷分"},
		},
		{
			name:  "纯标点丢掉（否则会命中一切发言）",
			input: []string{"···", "透视"},
			want:  []string{"透视"},
		},
		{
			name:  "太短的词丢掉（单字误伤率太高）",
			input: []string{"挂", "挂机"},
			want:  []string{"挂机"},
		},
		{
			name:  "空输入回空切片",
			input: nil,
			want:  []string{},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := normalizeDefaultChatBlocklistWords(tc.input)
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

// TestDefaultChatBlocklistWordsAreIsolated 覆盖「每次调用返回独立切片」：
// 包级变量一旦被谁 append 过，默认词表就永久多出一个词，
// 后续所有「表为空就写默认词」的实例都会被污染。
func TestDefaultChatBlocklistWordsAreIsolated(t *testing.T) {
	first := defaultChatBlocklistWords()
	first[0] = "被改过"
	second := defaultChatBlocklistWords()
	if second[0] == "被改过" {
		t.Fatal("默认词表被上一次调用改掉了：应每次返回一份新切片")
	}
	if len(second) != 20 {
		t.Fatalf("默认词表长度应稳定为 20，got %d", len(second))
	}
}

// TestShouldSeedDefaultChatBlocklist 覆盖默认词库的幂等口径：只在表为空时写。
// 判错方向就是「运营删掉一个词，重启后又冒出来」，或者「已经有几百个词还再插一遍」。
func TestShouldSeedDefaultChatBlocklist(t *testing.T) {
	if !shouldSeedDefaultChatBlocklist(0) {
		t.Fatal("空表时应写入默认词库")
	}
	for _, existing := range []int64{1, 20, 500} {
		if shouldSeedDefaultChatBlocklist(existing) {
			t.Fatalf("表里已有 %d 行时不应再写默认词库", existing)
		}
	}
}

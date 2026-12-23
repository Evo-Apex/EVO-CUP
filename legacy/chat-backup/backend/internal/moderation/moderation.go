// Package moderation 是聊天内容的净化器：把「辱骂 / 政治敏感 / 色情 / 广告」挡在入库之前。
//
// 设计取舍：
//   - 不做模型判定，只做「归一化 + 词表 + 少量规则」：聊天延迟要低，误判也要能人工解释；
//   - 词表按分类分组、宁可少收：漏拦一条的代价远小于误杀正常玩家，
//     真正的补词入口是后台的「拦截记录」（人工复盘后加词）；
//   - 命中词只在服务端与后台可见，返回给发送者的只有分类（见 service/chat.go）。
package moderation

import (
	"strings"
	"unicode"
)

// Category 是拦截分类。分类顺序同时就是判定优先级。
type Category string

const (
	CategoryInsult    Category = "insult"    // 辱骂 / 人身攻击
	CategoryPolitical Category = "political" // 政治敏感
	CategorySexual    Category = "sexual"    // 色情低俗
	CategorySpam      Category = "spam"      // 广告 / 引流刷屏
)

// Verdict 是一次判定结果。
type Verdict struct {
	Blocked  bool
	Category Category
	// Matched 是命中的词表项（最多 3 个），只用于服务端日志与后台留档。
	Matched []string
}

// Label 返回分类的中文名，用于给用户看的拦截原因。
func Label(c Category) string {
	switch c {
	case CategoryInsult:
		return "辱骂或人身攻击"
	case CategoryPolitical:
		return "政治敏感内容"
	case CategorySexual:
		return "色情低俗内容"
	case CategorySpam:
		return "广告或引流内容"
	default:
		return "不当内容"
	}
}

// Check 对一条待发送的聊天内容做净化判定。
//
// 顺序：归一化 → 按分类优先级匹配 → 命中即返回。
// 只返回第一个命中的分类，避免一次命中同时报四类让用户困惑。
func Check(text string) Verdict {
	normalized := Normalize(text)
	if normalized == "" {
		return Verdict{}
	}
	// 优先级：政治 > 色情 > 辱骂 > 广告。政治内容风险最高，先判。
	groups := []struct {
		category Category
		words    []string
	}{
		{CategoryPolitical, politicalWords},
		{CategorySexual, sexualWords},
		{CategoryInsult, insultWords},
		{CategorySpam, spamWords},
	}
	for _, group := range groups {
		matched := matchWords(normalized, group.words)
		if len(matched) > 0 {
			return Verdict{Blocked: true, Category: group.category, Matched: matched}
		}
	}
	return Verdict{}
}

// normalizeReplacer 把常见「绕过写法」折叠成规范字符。
var leetMap = map[rune]rune{
	'0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't',
	'@': 'a', '$': 's', '!': 'i', '|': 'i',
}

// separators 是汉字之间常见的「插入分隔符」，归一化时直接删除。
// 注意只删这些符号，不删所有标点：整句标点被删会让英文单词粘在一起。
const separators = " \t\r\n·.。,，-_~*|/\\、;；:：'\"“”‘’()（）[]【】{}<>《》"

// Normalize 把文本归一化成「用于匹配」的形态。
//
// 变换：全角→半角、小写、去零宽字符、去分隔符、leetspeak 映射、汉字连续重复折叠。
// 这样 `傻 逼` / `傻.逼` / `傻傻逼逼` / `ＳＢ` / `f u c k` 都会收敛成能命中的形态。
func Normalize(text string) string {
	if text == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		// 全角 ASCII（！-～）与全角空格。
		switch {
		case r >= 0xFF01 && r <= 0xFF5E:
			r -= 0xFEE0
		case r == 0x3000:
			r = ' '
		}
		// 零宽字符 / 变体选择符 / 软连字符：常见于「绕过词库」的粘贴。
		if r == 0x200B || r == 0x200C || r == 0x200D || r == 0xFEFF || r == 0x00AD ||
			(r >= 0xFE00 && r <= 0xFE0F) {
			continue
		}
		if unicode.IsSpace(r) || strings.ContainsRune(separators, r) {
			continue
		}
		r = unicode.ToLower(r)
		if mapped, ok := leetMap[r]; ok {
			r = mapped
		}
		b.WriteRune(r)
	}

	// 汉字连续重复折叠：傻傻逼逼 → 傻逼。只对汉字做，
	// 否则 "ass" 会被折成 "as"，英文词表就永远命不中。
	runes := []rune(b.String())
	out := make([]rune, 0, len(runes))
	var prev rune
	for i, r := range runes {
		if i > 0 && r == prev && isCJK(r) {
			continue
		}
		out = append(out, r)
		prev = r
	}
	return string(out)
}

func isCJK(r rune) bool {
	return unicode.Is(unicode.Han, r)
}

// MatchWords 在**已归一化**的文本里做子串匹配，返回命中的词（最多 3 个）。
//
// 导出它是为了后台动态词库：服务层把追加词同样归一化后调用这里，
// 保证静态词表与动态词表用的是同一套匹配语义（大小写/分隔符/leet 都一致）。
func MatchWords(normalized string, words []string) []string {
	return matchWords(normalized, words)
}

// matchWords 在归一化文本里做子串匹配，返回命中的词表项（最多 3 个）。
func matchWords(normalized string, words []string) []string {
	matched := make([]string, 0, 3)
	for _, word := range words {
		if word == "" {
			continue
		}
		if strings.Contains(normalized, word) {
			matched = append(matched, word)
			if len(matched) >= 3 {
				break
			}
		}
	}
	return matched
}

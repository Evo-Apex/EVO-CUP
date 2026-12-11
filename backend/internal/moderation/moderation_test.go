package moderation

import (
	"strings"
	"testing"
)

func TestNormalizeBypassForms(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{"空格绕过", "傻 逼", "傻逼"},
		{"点号绕过", "傻.逼", "傻逼"},
		{"全角", "ＳＢ", "sb"},
		{"零宽字符", "傻\u200b逼", "傻逼"},
		{"重复字折叠", "傻傻逼逼", "傻逼"},
		{"英文散写", "f u c k", "fuck"},
		{"leet", "sh1t", "shit"},
		{"大小写", "FuCk", "fuck"},
	}
	for _, tc := range cases {
		if got := Normalize(tc.in); got != tc.want {
			t.Fatalf("%s: Normalize(%q) = %q, want %q", tc.name, tc.in, got, tc.want)
		}
	}
}

func TestCheckBlocksEachCategory(t *testing.T) {
	cases := []struct {
		name     string
		text     string
		category Category
	}{
		{"中文辱骂", "你个傻逼", CategoryInsult},
		{"中文辱骂变体", "沙 比 玩意", CategoryInsult},
		{"拼音缩写", "nmsl", CategoryInsult},
		{"英文脏话", "what the fuck", CategoryInsult},
		{"英文散写", "f u c k you", CategoryInsult},
		{"政治敏感", "支持台独", CategoryPolitical},
		{"政治口号", "打倒共产党", CategoryPolitical},
		{"色情", "约炮吗", CategorySexual},
		{"广告", "加微信 123456", CategorySpam},
		{"赌博", "博彩网站推荐", CategorySpam},
		{"测试哨兵", TestSentinel, CategorySpam},
	}
	for _, tc := range cases {
		verdict := Check(tc.text)
		if !verdict.Blocked {
			t.Fatalf("%s: %q 应被拦截", tc.name, tc.text)
		}
		if verdict.Category != tc.category {
			t.Fatalf("%s: 分类 = %s, want %s", tc.name, verdict.Category, tc.category)
		}
		if len(verdict.Matched) == 0 {
			t.Fatalf("%s: 应记录命中词", tc.name)
		}
	}
}

func TestCheckAllowsNormalTalk(t *testing.T) {
	// 这些是真实聊天里会出现的句子：段位名、击杀数、战术、日常。
	cases := []string{
		"今晚训练赛几点？",
		"我猎杀段位了",
		"我杀了 5 个，队友补了 2 个",
		"大师赛什么时候开",
		"这个政治正确吗哈哈",
		"shift 键按住就能滑铲",
		"这个皮肤好看，多少钱",
		"有没有人一起打排位",
		"我们战队还差一个替补",
		"周末有空，可以约训练",
	}
	for _, text := range cases {
		if verdict := Check(text); verdict.Blocked {
			t.Fatalf("正常内容被误拦：%q（命中 %v，分类 %s）", text, verdict.Matched, verdict.Category)
		}
	}
}

func TestCheckPriority(t *testing.T) {
	// 同时命中政治与辱骂时，优先报政治（风险更高）。
	verdict := Check("台独狗东西")
	if !verdict.Blocked || verdict.Category != CategoryPolitical {
		t.Fatalf("优先级错误：%+v", verdict)
	}
}

func TestLabelCoversAllCategories(t *testing.T) {
	categories := []Category{CategoryInsult, CategoryPolitical, CategorySexual, CategorySpam}
	for _, category := range categories {
		label := Label(category)
		if label == "" || label == "不当内容" {
			t.Fatalf("分类 %s 缺少中文名", category)
		}
	}
	if Label(Category("unknown")) != "不当内容" {
		t.Fatal("未知分类应回落到通用文案")
	}
}

func TestMatchedIsCapped(t *testing.T) {
	verdict := Check("傻逼 沙比 煞笔 脑残")
	if len(verdict.Matched) > 3 {
		t.Fatalf("命中词最多返回 3 个，got %d", len(verdict.Matched))
	}
}

func TestEmptyTextIsClean(t *testing.T) {
	if verdict := Check("   "); verdict.Blocked {
		t.Fatal("空白内容不应被判为违规")
	}
	if Normalize("") != "" {
		t.Fatal("空串归一化应为空")
	}
	if !strings.Contains(Label(CategorySpam), "广告") {
		t.Fatal("广告分类文案不对")
	}
}

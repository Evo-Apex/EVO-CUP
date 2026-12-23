package moderation

// 词表口径（重要，改之前先读）：
//
//   - 只收「高置信度」的词：每个词至少 2 个字符，且不会出现在正常游戏讨论里；
//   - 不做单字匹配（「杀」「操」单字会误伤「猎杀段位」「我杀了 5 个」）；
//   - 英文按整词收（fuck / bitch…），避免 shift→shit、class→ass 这类误伤；
//   - 政治类只收明确的分裂/颠覆表述与口号，不收「政治」「政府」「国家」这类正常词；
//   - 漏拦比误杀便宜：补词的入口是后台「拦截记录」，不要在这里堆长尾。
//
// 词表按分类分组，判定优先级见 moderation.go 的 Check。

// TestSentinel 是端到端测试专用哨兵词：正常聊天里不可能出现，
// 让自动化脚本可以稳定验证「命中即拦截」而不必往仓库里塞脏话。
const TestSentinel = "zzblockedtestzz"

// politicalWords 政治敏感：分裂 / 颠覆 / 明确口号。
var politicalWords = []string{
	"台独",
	"港独",
	"藏独",
	"疆独",
	"法轮功",
	"法轮大法",
	"六四事件",
	"天安门事件",
	"颠覆国家政权",
	"分裂国家",
	"打倒共产党",
	"共产党下台",
}

// sexualWords 色情低俗：明确的涉黄词。
var sexualWords = []string{
	"约炮",
	"裸聊",
	"一夜情",
	"黄片",
	"成人视频",
	"援交",
	"嫖娼",
	"卖淫",
}

// insultWords 辱骂：中文脏话及常见变体 + 拼音缩写 + 英文脏话。
var insultWords = []string{
	"傻逼", "沙比", "煞笔", "妈了个逼", "操你妈", "草你妈", "你妈死了",
	"你全家死", "狗东西", "狗日的", "贱人", "脑残", "弱智", "智障",
	"废物点心", "去死吧", "滚你妈",
	"nmsl", "cnm", "wcnm", "tmd",
	"fuck", "fucking", "motherfucker", "shit", "bitch", "asshole", "retard", "dickhead", "bastard",
}

// spamWords 广告 / 引流：站外联系方式、代练卖号、赌博贷款。
var spamWords = []string{
	"加微信", "加qq", "薇信", "加vx", "vx号", "私聊我拿",
	"代练", "代打", "卖号", "刷分", "刷单", "日赚", "兼职刷单",
	"telegram", "电报群", "博彩", "赌球", "时时彩", "六合彩",
	"贷款", "套现",
	TestSentinel,
}

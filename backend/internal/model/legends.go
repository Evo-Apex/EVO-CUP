package model

// Legend 是一位 Apex 传奇：录分时记「这局谁用了哪个传奇」、选手卡片统计常用传奇都用它。
//
// Key 存进数据库（match_legend_picks.legend），不能改；Name 是简体中文版官方译名；
// Icon 是网站 /assets/legends/ 下的图标文件名（2026-12-14 从 Evo 复制的那 28 个 svg）。
// 名单、中文名照 Evo 仓库的 config/legends.json；新传奇上线时两边一起加，并补上图标。
type Legend struct {
	Key  string `json:"key"`
	Name string `json:"name"`
	Icon string `json:"icon"`
}

// legends 按 Evo 的职业分组排列（突击、游击、侦察、支援、控制），录分下拉也按这个顺序。
var legends = []Legend{
	{"ballistic", "弹道", "Ballistic_Icon.svg"},
	{"bangalore", "班加罗尔", "Bangalore_Icon.svg"},
	{"fuse", "暴雷", "Fuse_Icon.svg"},
	{"mad_maggie", "疯玛吉", "Mad_Maggie_Icon.svg"},
	{"revenant", "亡灵", "Revenant_Icon.svg"},
	{"alter", "变幻", "Alter_Icon.svg"},
	{"ash", "艾许", "Ash_Icon.svg"},
	{"axle", "艾克赛尔", "Axle_Icon.svg"},
	{"horizon", "地平线", "Horizon_Icon.svg"},
	{"octane", "动力小子", "Octane_Icon.svg"},
	{"pathfinder", "探路者", "Pathfinder_Mobile_Icon.svg"},
	{"wraith", "恶灵", "Wraith_Mobile_Icon.svg"},
	{"bloodhound", "寻血猎犬", "Bloodhound_Icon.svg"},
	{"crypto", "密客", "Crypto_Icon.svg"},
	{"seer", "希尔", "Seer_Icon.svg"},
	{"sparrow", "琉雀", "Sparrow_Icon.svg"},
	{"valkyrie", "瓦尔基里", "Valkyrie_Icon.svg"},
	{"vantage", "万蒂奇", "Vantage_Icon.svg"},
	{"conduit", "导线管", "Conduit_Icon.svg"},
	{"gibraltar", "直布罗陀", "Gibraltar_Mobile_Icon.svg"},
	{"lifeline", "命脉", "Lifeline_Icon.svg"},
	{"loba", "罗芭", "Loba_Icon.svg"},
	{"mirage", "幻象", "Mirage_Icon.svg"},
	{"newcastle", "纽卡斯尔", "Newcastle_Icon.svg"},
	{"catalyst", "卡特莉丝", "Catalyst_Icon.svg"},
	{"caustic", "侵蚀", "Caustic_Icon.svg"},
	{"rampart", "兰伯特", "Rampart_Icon.svg"},
	{"wattson", "沃特森", "Wattson_Icon.svg"},
}

var legendIndex = func() map[string]Legend {
	out := make(map[string]Legend, len(legends))
	for _, legend := range legends {
		out[legend.Key] = legend
	}
	return out
}()

// Legends 返回全部传奇（副本，调用方改了不影响名单）。
func Legends() []Legend {
	out := make([]Legend, len(legends))
	copy(out, legends)
	return out
}

// LegendByKey 按编号找传奇；不认识的编号返回 false。
func LegendByKey(key string) (Legend, bool) {
	legend, ok := legendIndex[key]
	return legend, ok
}

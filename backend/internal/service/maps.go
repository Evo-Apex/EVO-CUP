package service

import "strings"

// 地图的中文名（2026-12-15 维护者定的译名）。
//
// 库里以前存的是英文：对局的 map_name（如 "World's Edge"）、跳点板的地图编号（如 "worlds-edge"）。
// 不改库，输出给前端时统一经 mapDisplayName 换成中文；认不出的（比如已经是中文）原样返回。
// 落点名（Fragment East 这些）先保持英文，维护者没定译名。
var mapNamesZH = map[string]string{
	"worldsedge":  "世界尽头",
	"kingscanyon": "诸王峡谷",
	"olympus":     "奥林匹斯",
	"stormpoint":  "风暴点",
	"brokenmoon":  "残月",
	"edistrict":   "电力区",
}

// mapDisplayName 把地图英文名或编号换成中文名。
// 比较时只看字母和数字（忽略大小写、空格、撇号、连字符），"World's Edge" 和 "worlds-edge" 都认得。
func mapDisplayName(raw string) string {
	var key strings.Builder
	for _, r := range strings.ToLower(raw) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			key.WriteRune(r)
		}
	}
	if zh, ok := mapNamesZH[key.String()]; ok {
		return zh
	}
	return raw
}

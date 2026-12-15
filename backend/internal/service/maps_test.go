package service

import "testing"

// TestMapDisplayName 钉住地图中文名：英文名、编号都能认，认不出的原样返回。
func TestMapDisplayName(t *testing.T) {
	cases := map[string]string{
		"World's Edge": "世界尽头",
		"worlds-edge":  "世界尽头",
		"Kings Canyon": "诸王峡谷",
		"Olympus":      "奥林匹斯",
		"Storm Point":  "风暴点",
		"broken-moon":  "残月",
		"E-District":   "电力区",
		"edistrict":    "电力区",
		"世界尽头":         "世界尽头",
		"":             "",
		"Some New Map": "Some New Map",
	}
	for in, want := range cases {
		if got := mapDisplayName(in); got != want {
			t.Errorf("mapDisplayName(%q) = %q，want %q", in, got, want)
		}
	}
	// 跳点板的每张地图都要有中文名。
	for key := range dropMapNames {
		if mapDisplayName(key) == key {
			t.Errorf("跳点板地图 %q 没有中文名", key)
		}
	}
}

package service

import "testing"

// TestParseOverstatRef：主页网址、带名字的编号、纯数字都认；别的网站和 Steam ID 不认。
func TestParseOverstatRef(t *testing.T) {
	good := map[string][2]string{
		"https://overstat.gg/player/1234567.Neon_Wraith":            {"1234567", "Neon_Wraith"},
		"overstat.gg/player/1234567.Neon_Wraith/overview?x=1":       {"1234567", "Neon_Wraith"},
		"https://www.overstat.gg/player/1234567.%E5%B0%8F%E5%8F%B7": {"1234567", "小号"},
		" 1234567 ":   {"1234567", ""},
		"1234567.a.b": {"1234567", "a.b"},
	}
	for in, want := range good {
		id, name, err := parseOverstatRef(in)
		if err != nil || id != want[0] || name != want[1] {
			t.Errorf("%q：want %v，got %q %q %v", in, want, id, name, err)
		}
	}
	for _, in := range []string{"", "Neon_Wraith", "https://example.com/player/1234567", "76561198000000000",
		"https://overstat.gg/tournament/evo/1234.x", "https://overstat.gg.evil.com/player/1234567"} {
		if id, _, err := parseOverstatRef(in); err == nil {
			t.Errorf("%q 不该认，got %q", in, id)
		}
	}
}

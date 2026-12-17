package overstat

import (
	"errors"
	"os"
	"strings"
	"testing"
)

func load(t *testing.T, names ...string) []File {
	t.Helper()
	files := make([]File, 0, len(names))
	for _, name := range names {
		raw, err := os.ReadFile("testdata/" + name + ".csv")
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, File{Name: name + ".csv", Text: string(raw)})
	}
	return files
}

var all = []string{"teams", "players", "game1", "game2", "game3", "game4", "game5", "game6"}

// TestParse：文件随便什么顺序都认得出来，每一局的名次和总表对得上。
func TestParse(t *testing.T) {
	match, _, err := Parse(load(t, "game1", "players", "game2", "game3", "teams", "game4", "game5", "game6"), false)
	if err != nil {
		t.Fatal(err)
	}
	if match.Played != 6 || len(match.Games) != 6 || len(match.Teams) < 10 {
		t.Fatalf("局数或队数不对：%d 局、%d 份、%d 队", match.Played, len(match.Games), len(match.Teams))
	}
	places := map[string]int{}
	short := 0
	for _, game := range match.Games {
		seen := map[int]bool{}
		for _, team := range game.Teams {
			places[team.Name] += team.Placement
			if seen[team.Placement] {
				t.Errorf("第 %d 局有两支第 %d 名", game.Number, team.Placement)
			}
			seen[team.Placement] = true
		}
	}
	for _, team := range match.Teams {
		want := 0
		for _, place := range team.Places {
			want += place
		}
		if places[team.Name] != want {
			t.Errorf("%s 的名次合计 %d，总表是 %d", team.Name, places[team.Name], want)
		}
	}
	for _, p := range match.Players {
		if p.Games < 6 {
			short++
		}
	}
	if short == 0 {
		t.Error("示例赛里有人没打满，没认出来")
	}
}

// TestParseProblems：缺的、错的、混的都要停下来说清楚。
func TestParseProblems(t *testing.T) {
	edit := func(file, from, to string) []File {
		files := load(t, all...)
		for i := range files {
			if files[i].Name == file+".csv" {
				if !strings.Contains(files[i].Text, from) {
					t.Fatalf("%s 里没有 %q", file, from)
				}
				files[i].Text = strings.Replace(files[i].Text, from, to, 1)
			}
		}
		return files
	}
	cases := map[string]struct {
		files []File
		want  string
	}{
		"没有总表":   {load(t, "game1"), "还缺文件"},
		"少一局":    {load(t, all[:7]...), "每一局的 CSV 有 5 份"},
		"同一局导两次": {load(t, "teams", "players", "game1", "game1", "game3", "game4", "game5", "game6"), "每一局加起来"},
		"两份队伍总表": {load(t, "teams", "teams", "players"), "有两份队伍总表"},
		"别的文件":   {append(load(t, all...), File{Name: "x.csv", Text: "a,b\n1,2\n"}), "认不出这份 CSV：x.csv"},
		"空文件":    {append(load(t, all...), File{Name: "x.csv", Text: ""}), "是空的"},
		"少列":     {edit("players", `"Revives"`, `"Other"`), "少了这些列：Revives"},
		"数字不对":   {edit("players", `"97"`, `"-"`), "不是数字"},
		"击杀对不上":  {edit("teams", `"97","39"`, `"97","38"`), "两份总表对不上"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, _, err := Parse(c.files, false)
			var problem *Problem
			if !errors.As(err, &problem) || !strings.Contains(problem.Error(), c.want) {
				t.Fatalf("want 含 %q，got %v", c.want, err)
			}
		})
	}
}

// TestParseWithoutGames：有人没打满时要每一局的 CSV；管理员确认拿不到，才按打满算并提醒。
func TestParseWithoutGames(t *testing.T) {
	_, _, err := Parse(load(t, "teams", "players"), false)
	var problem *Problem
	if !errors.As(err, &problem) || !problem.NeedGames {
		t.Fatalf("应要求每一局的 CSV，got %v", err)
	}
	match, notes, err := Parse(load(t, "teams", "players"), true)
	if err != nil || len(match.Games) != 0 {
		t.Fatalf("按打满算应能继续，got %v", err)
	}
	if !strings.Contains(strings.Join(notes, ""), "按打满算") {
		t.Fatalf("应提醒有偏差，got %v", notes)
	}
}

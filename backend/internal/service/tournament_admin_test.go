package service

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 赛事运营闭环三件套的单元测试：全部打在纯函数上，不起数据库。
//
// 为什么这几条必须是纯函数测试：CSV 解析 / 标题 / 字段拷贝的规则一旦写错，
// 后果是「裁判导进去的成绩静默变成另一套分数」或「副本少复制了一个计分参数」，
// 都是在赛场上才发现的错。抽成纯函数后，改一行规则就能在毫秒级跑完整张矩阵。
// 命名统一带 TestTournamentAdmin / TestParseMatchResults 等前缀，便于单独捞。

// adminTestConstraints 是一组测试用的校验口径：4 队确认、击杀上限 10。
func adminTestConstraints() importConstraints {
	return importConstraints{
		MaxPlacement: 4,
		KillsCap:     10,
		Confirmed: map[string]bool{
			"team-1": true,
			"team-2": true,
			"team-3": true,
			"team-4": true,
		},
	}
}

// csvErrorMessage 取出 400 的中文文案，顺带断言状态码。
func csvErrorMessage(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		t.Fatal("应返回 400，实际放行")
	}
	wantStatus(t, "CSV 校验", err, http.StatusBadRequest)
	return AsAppError(err).Message
}

func TestParseMatchResultsCSVValid(t *testing.T) {
	csvText := "teamId,teamName,placement,kills\n" +
		"team-1,Nexus,1,7\n" +
		"team-2,Falcons,2,3\n" +
		"team-3,T1,3,0\n"
	inputs, err := parseMatchResultsCSV(csvText, adminTestConstraints())
	if err != nil {
		t.Fatalf("合法 CSV 应通过：%v", err)
	}
	if len(inputs) != 3 {
		t.Fatalf("应解析出 3 行，实际 %d", len(inputs))
	}
	want := []ResultInput{
		{TeamID: "team-1", Placement: 1, Kills: 7},
		{TeamID: "team-2", Placement: 2, Kills: 3},
		{TeamID: "team-3", Placement: 3, Kills: 0},
	}
	for i := range want {
		// ResultInput 带了传奇列表（切片），不能整体比较，逐个字段比。
		got := inputs[i]
		if got.TeamID != want[i].TeamID || got.Placement != want[i].Placement || got.Kills != want[i].Kills || len(got.Legends) != 0 {
			t.Fatalf("第 %d 行解析错误：got %+v，want %+v", i+1, inputs[i], want[i])
		}
	}
}

// TestParseMatchResultsCSVToleratesExcelNoise 覆盖真实裁判文件里的三种噪声：
// UTF-8 BOM、Windows CRLF、表尾空行。
func TestParseMatchResultsCSVToleratesExcelNoise(t *testing.T) {
	csvText := "\ufeffteamId,teamName,placement,kills\r\n" +
		"team-1,Nexus,1,7\r\n" +
		"\r\n" +
		",,,\r\n" + // Excel 常留的「只有逗号」空行
		"team-2,Falcons,2,3\r\n"
	inputs, err := parseMatchResultsCSV(csvText, adminTestConstraints())
	if err != nil {
		t.Fatalf("带 BOM / CRLF / 空行的 CSV 应通过：%v", err)
	}
	if len(inputs) != 2 {
		t.Fatalf("空行应被跳过，实际解析出 %d 行", len(inputs))
	}
	if inputs[0].TeamID != "team-1" || inputs[0].Kills != 7 {
		t.Fatalf("BOM 未清干净？第一行解析成 %+v", inputs[0])
	}
}

// TestParseMatchResultsCSVExtraColumnsIgnored 覆盖「从别的模板复制粘贴」：
// 多出来的列（备注 / 地图）不该让导入失败。
func TestParseMatchResultsCSVExtraColumnsIgnored(t *testing.T) {
	csvText := "map,teamName,TeamID,note,kills,placement\n" +
		"WE,Nexus,team-1,稳,5,2\n"
	inputs, err := parseMatchResultsCSV(csvText, adminTestConstraints())
	if err != nil {
		t.Fatalf("多余列应被忽略：%v", err)
	}
	if len(inputs) != 1 || (inputs[0].TeamID != "team-1" || inputs[0].Placement != 2 || inputs[0].Kills != 5) {
		t.Fatalf("列顺序打乱后解析错误：%+v", inputs)
	}
}

// TestParseMatchResultsCSVEmptyInputs 覆盖「没有数据行」的两种形态：
// 完全不合法（空文件 / 无表头）报错，合法但没行（只有表头）交给上层报 400。
func TestParseMatchResultsCSVEmptyInputs(t *testing.T) {
	for _, raw := range []string{"", "   \n  \n"} {
		if _, err := parseMatchResultsCSV(raw, adminTestConstraints()); err == nil {
			t.Fatalf("%q 应报 400（空文件没有表头）", raw)
		}
	}
	inputs, err := parseMatchResultsCSV("teamId,teamName,placement,kills\n", adminTestConstraints())
	if err != nil {
		t.Fatalf("只有表头应解析成空集合：%v", err)
	}
	if len(inputs) != 0 {
		t.Fatalf("只有表头不该产出数据行，实际 %d", len(inputs))
	}
}

// TestParseMatchResultsCSVRejectMatrix 是 CSV 校验的完整矩阵。
// 每一格都断言「400 + 带物理行号 + 带原因」，因为裁判只看到这一句中文。
func TestParseMatchResultsCSVRejectMatrix(t *testing.T) {
	header := "teamId,teamName,placement,kills\n"
	cases := []struct {
		name string
		csv  string
		cons importConstraints
		want []string // 文案里必须同时出现的片段
	}{
		{
			name: "缺 teamId 列",
			csv:  "teamName,placement,kills\nNexus,1,3\n",
			cons: adminTestConstraints(),
			want: []string{"缺少必需的列", "teamId"},
		},
		{
			name: "缺 teamName 列",
			csv:  "teamId,placement,kills\nteam-1,1,3\n",
			cons: adminTestConstraints(),
			want: []string{"缺少必需的列", "teamName"},
		},
		{
			name: "缺 placement 列",
			csv:  "teamId,teamName,kills\nteam-1,Nexus,3\n",
			cons: adminTestConstraints(),
			want: []string{"缺少必需的列", "placement"},
		},
		{
			name: "缺 kills 列",
			csv:  "teamId,teamName,placement\nteam-1,Nexus,1\n",
			cons: adminTestConstraints(),
			want: []string{"缺少必需的列", "kills"},
		},
		{
			name: "第一行就是数据（没有表头）",
			csv:  "team-1,Nexus,1,3\n",
			cons: adminTestConstraints(),
			want: []string{"缺少必需的列"},
		},
		{
			name: "teamId 为空",
			csv:  header + "team-1,Nexus,1,3\n,Nexus,2,0\n",
			cons: adminTestConstraints(),
			want: []string{"第 3 行", "teamId 不能为空"},
		},
		{
			name: "队伍不属于本赛事",
			csv:  header + "team-9,Nexus,1,3\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "team-9", "不在本赛事的已确认名单中"},
		},
		{
			name: "队伍重复出现",
			csv:  header + "team-1,Nexus,1,3\nteam-1,Nexus,2,1\n",
			cons: adminTestConstraints(),
			want: []string{"第 3 行", "team-1", "重复出现"},
		},
		{
			name: "placement 重复",
			csv:  header + "team-1,Nexus,1,3\nteam-2,Falcons,1,1\n",
			cons: adminTestConstraints(),
			want: []string{"第 3 行", "placement 1 重复"},
		},
		{
			name: "placement 小于 1",
			csv:  header + "team-1,Nexus,0,3\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "placement 需在 1-4 之间", "当前 0"},
		},
		{
			name: "placement 超过赛事队数",
			csv:  header + "team-1,Nexus,5,3\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "placement 需在 1-4 之间", "当前 5"},
		},
		{
			name: "placement 非整数",
			csv:  header + "team-1,Nexus,第一名,3\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", `placement 需为整数（当前 "第一名"）`},
		},
		{
			name: "kills 为负",
			csv:  header + "team-1,Nexus,1,-1\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "kills 需在 0-30 之间", "当前 -1"},
		},
		{
			name: "kills 超过硬顶 30",
			csv:  header + "team-1,Nexus,1,31\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "kills 需在 0-30 之间", "当前 31"},
		},
		{
			name: "kills 非整数",
			csv:  header + "team-1,Nexus,1,三\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", `kills 需为整数（当前 "三"）`},
		},
		{
			name: "kills 超过赛事上限",
			csv:  header + "team-1,Nexus,1,11\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "超过本赛事单局上限 10", "当前 11"},
		},
		{
			name: "列数不齐（缺 kills）",
			csv:  header + "team-1,Nexus,1\n",
			cons: adminTestConstraints(),
			want: []string{"第 2 行", "kills 需为整数"},
		},
		{
			name: "前三行合法、第四行错也要整批拒绝",
			csv: header +
				"team-1,Nexus,1,3\n" +
				"team-2,Falcons,2,3\n" +
				"team-3,T1,3,3\n" +
				"team-4,SEN,4,40\n",
			cons: adminTestConstraints(),
			want: []string{"第 5 行", "kills 需在 0-30 之间", "当前 40"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseMatchResultsCSV(tc.csv, tc.cons); err == nil {
				t.Fatalf("%s：应被拒绝，实际放行", tc.name)
			} else {
				message := csvErrorMessage(t, err)
				for _, fragment := range tc.want {
					if !strings.Contains(message, fragment) {
						t.Fatalf("%s：文案 %q 缺少 %q", tc.name, message, fragment)
					}
				}
			}
		})
	}
}

// TestParseMatchResultsCSVPlacementFallback 覆盖口径兜底：
// MaxPlacement 传 0 或超过 20 时按 20 处理，不能让 0 变成「一名都不许」。
func TestParseMatchResultsCSVPlacementFallback(t *testing.T) {
	csvText := "teamId,teamName,placement,kills\nteam-1,Nexus,18,3\n"
	for _, max := range []int{0, -3, 20, 25} {
		cons := adminTestConstraints()
		cons.MaxPlacement = max
		inputs, err := parseMatchResultsCSV(csvText, cons)
		if err != nil {
			t.Fatalf("MaxPlacement=%d 时应回落到 20：%v", max, err)
		}
		if len(inputs) != 1 || inputs[0].Placement != 18 {
			t.Fatalf("MaxPlacement=%d 时解析错误：%+v", max, inputs)
		}
	}
	// 显式更小的上限必须生效：4 队赛事的第 5 名就是非法。
	cons := adminTestConstraints()
	cons.MaxPlacement = 4
	if _, err := parseMatchResultsCSV("teamId,teamName,placement,kills\nteam-1,Nexus,5,3\n", cons); err == nil {
		t.Fatal("超出赛事队数的名次应被拒绝")
	}
}

func TestImportConstraintsNormalized(t *testing.T) {
	got := importConstraints{MaxPlacement: 0, KillsCap: -2}.normalized()
	if got.MaxPlacement != importResultsMaxPlacement {
		t.Fatalf("MaxPlacement 应回落 %d，实际 %d", importResultsMaxPlacement, got.MaxPlacement)
	}
	if got.KillsCap != 0 {
		t.Fatalf("负数击杀上限应归零，实际 %d", got.KillsCap)
	}
	if got.Confirmed == nil {
		t.Fatal("Confirmed 应被初始化为空 map，避免写 nil map panic")
	}
}

// TestSortResultsCSVRows 断言导出顺序：名次升序，没有名次的模板行排在最后。
func TestSortResultsCSVRows(t *testing.T) {
	rows := []resultsCSVRow{
		{TeamID: "team-3", TeamName: "T1", Template: true},
		{TeamID: "team-1", TeamName: "Nexus", Placement: 2},
		{TeamID: "team-2", TeamName: "Falcons", Placement: 1},
		{TeamID: "team-4", TeamName: "SEN", Template: true},
	}
	sortResultsCSVRows(rows)
	wantOrder := []string{"team-2", "team-1", "team-4", "team-3"}
	for i, want := range wantOrder {
		if rows[i].TeamID != want {
			t.Fatalf("第 %d 行应为 %s，实际 %s（%+v）", i+1, want, rows[i].TeamID, rows)
		}
	}
}

// TestEncodeMatchResultsCSV 断言表头、\n 行尾、含逗号队名的转义，以及模板行的空列。
func TestEncodeMatchResultsCSV(t *testing.T) {
	rows := []resultsCSVRow{
		{TeamID: "team-1", TeamName: "Alpha, Inc", Placement: 1, Kills: 7},
		{TeamID: "team-2", TeamName: "Beta", Placement: 2, Kills: 0},
		{TeamID: "team-3", TeamName: "Gamma", Template: true},
	}
	text, err := encodeMatchResultsCSV(rows)
	if err != nil {
		t.Fatalf("编码失败：%v", err)
	}
	want := "teamId,teamName,placement,kills\n" +
		"team-1,\"Alpha, Inc\",1,7\n" +
		"team-2,Beta,2,0\n" +
		"team-3,Gamma,,\n"
	if text != want {
		t.Fatalf("CSV 输出不符：\n got %q\nwant %q", text, want)
	}
	if strings.Contains(text, "\r") {
		t.Fatal("行尾必须固定为 \\n，不能出现 \\r")
	}
}

// TestMatchResultsCSVRoundTrip 断言「导出→导入」能还原同一批成绩：
// 两端字段对不上时，裁判改完再导回来就会静默丢分。
func TestMatchResultsCSVRoundTrip(t *testing.T) {
	rows := []resultsCSVRow{
		{TeamID: "team-1", TeamName: "Nexus", Placement: 1, Kills: 7},
		{TeamID: "team-2", TeamName: "Falcons", Placement: 2, Kills: 3},
		{TeamID: "team-3", TeamName: "T1", Placement: 3, Kills: 0},
	}
	text, err := encodeMatchResultsCSV(rows)
	if err != nil {
		t.Fatalf("编码失败：%v", err)
	}
	inputs, err := parseMatchResultsCSV(text, adminTestConstraints())
	if err != nil {
		t.Fatalf("回读失败：%v", err)
	}
	if len(inputs) != len(rows) {
		t.Fatalf("回读行数不符：got %d，want %d", len(inputs), len(rows))
	}
	for i := range rows {
		if inputs[i].TeamID != rows[i].TeamID ||
			inputs[i].Placement != rows[i].Placement ||
			inputs[i].Kills != rows[i].Kills {
			t.Fatalf("第 %d 行往返不一致：got %+v，want %+v", i+1, inputs[i], rows[i])
		}
	}
}

func TestResultsCSVFilename(t *testing.T) {
	if got := resultsCSVFilename("spring-cup-1024", 3); got != "spring-cup-1024-match-3-results.csv" {
		t.Fatalf("文件名不符：%q", got)
	}
	// slug 为空也不能出现 "-match-1-results.csv" 这种没有主词的文件名。
	if got := resultsCSVFilename("  ", 1); got != "tournament-match-1-results.csv" {
		t.Fatalf("空 slug 兜底不符：%q", got)
	}
}

// TestCloneTournamentTitle 覆盖标题规则：显式 / 缺省 / 超长 / 过短。
func TestCloneTournamentTitle(t *testing.T) {
	long := strings.Repeat("长", 120)
	cases := []struct {
		name   string
		source string
		raw    string
		want   string
	}{
		{"缺省取原名 · 副本", "周末社区赛", "", "周末社区赛 · 副本"},
		{"显式标题优先", "周末社区赛", "  夏季赛第二周  ", "夏季赛第二周"},
		{"源标题空串兜底", "", "", "赛事 · 副本"},
		// 120 字源标题 + 后缀会顶破 60 字上限，必须裁到 55 字再拼。
		{"源标题超长自动裁剪", long, "", strings.Repeat("长", 55) + " · 副本"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := cloneTournamentTitle(tc.source, tc.raw)
			if err != nil {
				t.Fatalf("%s：应通过，实际 %v", tc.name, err)
			}
			if got != tc.want {
				t.Fatalf("%s：got %q，want %q", tc.name, got, tc.want)
			}
			if n := len([]rune(got)); n < cloneTitleMinRunes || n > cloneTitleMaxRunes {
				t.Fatalf("%s：标题 %d 字越界", tc.name, n)
			}
		})
	}

	// 过短的显式标题走与 CreateTournament 相同的 4-60 口径。
	if _, err := cloneTournamentTitle("周末社区赛", "夏赛"); err == nil {
		t.Fatal("3 字标题应被拒绝")
	} else {
		csvErrorMessage(t, err)
	}
	if _, err := cloneTournamentTitle("周末社区赛", strings.Repeat("长", 61)); err == nil {
		t.Fatal("61 字标题应被拒绝")
	}
}

// TestDefaultCloneStartsAt 覆盖缺省开赛时间：源 +7 天；源太旧时回落到现在 +7 天。
func TestDefaultCloneStartsAt(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	future := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	if got := defaultCloneStartsAt(future, now); !got.Equal(future.Add(cloneDefaultOffset)) {
		t.Fatalf("源赛事在未来应取 +7 天，实际 %s", got)
	}
	old := now.Add(-30 * 24 * time.Hour)
	if got, want := defaultCloneStartsAt(old, now), now.Add(cloneDefaultOffset); !got.Equal(want) {
		t.Fatalf("源赛事太旧应回落到现在 +7 天，got %s，want %s", got, want)
	}
	// 边界：源 +7 天刚好落在 5 分钟后，仍然算「太近」，必须回落，
	// 否则副本一建出来报名就已经截止了（开赛前 3 小时截止）。
	near := now.Add(-cloneDefaultOffset).Add(5 * time.Minute)
	if got, want := defaultCloneStartsAt(near, now), now.Add(cloneDefaultOffset); !got.Equal(want) {
		t.Fatalf("过近的开赛时间应回落，got %s，want %s", got, want)
	}
}

// TestNewTournamentCloneCopiesFields 断言复制赛事的字段清单：
// 配置全带过去、身份重新生成、状态固定 draft、房间码与选点一律不复制。
func TestNewTournamentCloneCopiesFields(t *testing.T) {
	startsAt := time.Date(2027, 1, 10, 12, 0, 0, 0, time.UTC)
	custom := make(model.IntList, 20)
	for i := range custom {
		custom[i] = 20 - i
	}
	src := &model.Tournament{
		ID:                  "src-id",
		Slug:                "spring-cup-1024",
		Title:               "春季杯",
		Description:         "ALGS 规则，六局定冠",
		CoverURL:            "/uploads/cover.png",
		StartsAt:            time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC),
		MaxTeams:            20,
		Kind:                model.KindCommunity,
		Mode:                model.ModeCasual,
		TeamSize:            2,
		Format:              model.FormatMatchPoint,
		Division:            model.DivisionElite,
		MatchPointThreshold: 80,
		KillsCapPerMatch:    12,
		TotalMatches:        8,
		CustomPoints:        custom,
		RoomCode:            "APEX-777",
		DropMap:             "storm-point",
		DropMode:            model.DropModeWeak,
		DropOrder:           model.StringList{"team-a", "team-b"},
		Status:              model.TStatusFinished,
		ChampionTeamID:      "team-a",
		CreatedBy:           "someone-else",
	}

	clone := newTournamentClone(src, "春季杯 · 副本", startsAt, "actor-1", "spring-cup-2048")

	if clone.ID == "" || clone.ID == src.ID {
		t.Fatalf("副本必须有自己的 ID，实际 %q", clone.ID)
	}
	if clone.Slug != "spring-cup-2048" {
		t.Fatalf("slug 应取传入的新值，实际 %q", clone.Slug)
	}
	if clone.Title != "春季杯 · 副本" {
		t.Fatalf("标题不符：%q", clone.Title)
	}
	if clone.Description != src.Description || clone.CoverURL != src.CoverURL {
		t.Fatalf("简介 / 封面没复制：%q %q", clone.Description, clone.CoverURL)
	}
	if !clone.StartsAt.Equal(startsAt) {
		t.Fatalf("开赛时间不符：%s", clone.StartsAt)
	}
	if !clone.CheckinOpensAt.Equal(registrationCloseTime(startsAt)) ||
		!clone.CheckinClosesAt.Equal(startsAt.Add(-roomCodeLead)) {
		t.Fatalf("报名截止 / 房间码解锁时间应按新开赛时间重算：%s ~ %s", clone.CheckinOpensAt, clone.CheckinClosesAt)
	}
	if clone.MaxTeams != 20 || clone.Kind != model.KindCommunity || clone.Mode != model.ModeCasual ||
		clone.TeamSize != 2 || clone.Format != model.FormatMatchPoint {
		t.Fatalf("模式类字段没复制：%+v", clone)
	}
	if clone.Division != model.DivisionElite || clone.MatchPointThreshold != 80 ||
		clone.KillsCapPerMatch != 12 || clone.TotalMatches != 8 {
		t.Fatalf("计分类字段没复制：组别=%q 门槛=%d 击杀上限=%d 局数=%d",
			clone.Division, clone.MatchPointThreshold, clone.KillsCapPerMatch, clone.TotalMatches)
	}
	if clone.DropMap != "storm-point" || clone.DropMode != model.DropModeWeak {
		t.Fatalf("跳点配置没复制：%q / %q", clone.DropMap, clone.DropMode)
	}
	if len(clone.CustomPoints) != 20 || clone.CustomPoints[0] != 20 || clone.CustomPoints[19] != 1 {
		t.Fatalf("自定义分表没复制：%v", clone.CustomPoints)
	}
	// 自定义分表必须深拷贝：共享底层数组时，改副本的分表会顺手改掉源赛事的历史口径。
	clone.CustomPoints[0] = 999
	if src.CustomPoints[0] != 20 {
		t.Fatalf("自定义分表被共享了：源赛事第 1 名分变成 %d", src.CustomPoints[0])
	}

	if clone.Status != model.TStatusDraft {
		t.Fatalf("副本状态必须是 draft，实际 %q", clone.Status)
	}
	if clone.CreatedBy != "actor-1" {
		t.Fatalf("created_by 应改成操作人，实际 %q", clone.CreatedBy)
	}
	if clone.RoomCode != "" || clone.ChampionTeamID != "" || len(clone.DropOrder) != 0 {
		t.Fatalf("房间码 / 冠军 / 选点顺序不该复制：%q %q %v",
			clone.RoomCode, clone.ChampionTeamID, clone.DropOrder)
	}
}

// TestNewTournamentCloneFallsBack 覆盖源赛事是历史脏数据时的兜底：
// 照抄 0 / 空串会让副本一个队都装不下、或赛制没法判定完赛。
func TestNewTournamentCloneFallsBack(t *testing.T) {
	startsAt := time.Date(2027, 1, 10, 12, 0, 0, 0, time.UTC)
	src := &model.Tournament{
		ID:                  "src-id",
		Title:               "老赛季",
		MaxTeams:            0,
		Mode:                model.ModeArena,
		Format:              "",
		Division:            "",
		TotalMatches:        0,
		CustomPoints:        model.IntList{1, 2, 3}, // 不是 20 档，不算有效分表
		MatchPointThreshold: 0,
	}
	clone := newTournamentClone(src, "老赛季 · 副本", startsAt, "actor-1", "old-1024")

	if clone.MaxTeams != model.ModeArena.DefaultMaxTeams() {
		t.Fatalf("0 队上限应回落到模式默认值 %d，实际 %d", model.ModeArena.DefaultMaxTeams(), clone.MaxTeams)
	}
	if clone.TeamSize != model.ModeArena.TeamSize() {
		t.Fatalf("0 人应回落到模式默认人数，实际 %d", clone.TeamSize)
	}
	if clone.Format != model.FormatPoints {
		t.Fatalf("空赛制应回落 points，实际 %q", clone.Format)
	}
	if clone.Division != model.DivisionChallenger {
		t.Fatalf("空组别应回落挑战者组，实际 %q", clone.Division)
	}
	if clone.TotalMatches != 6 {
		t.Fatalf("0 局应回落 6 局，实际 %d", clone.TotalMatches)
	}
	if len(clone.CustomPoints) != 0 {
		t.Fatalf("非 20 档的分表不该复制，实际 %v", clone.CustomPoints)
	}
	if clone.DropMap != defaultDropMap {
		t.Fatalf("空地图应回落 %q，实际 %q", defaultDropMap, clone.DropMap)
	}
	if clone.DropMode != model.DropModeRandom {
		t.Fatalf("空选点模式应回落随机，实际 %q", clone.DropMode)
	}
}

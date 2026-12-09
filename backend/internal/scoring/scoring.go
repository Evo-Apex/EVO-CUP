// Package scoring 实现 ALGS 计分规则、并列顺位（tie-breaker）与赛点制（match point）判定。
//
// 该包是纯函数实现，不依赖数据库与网络，便于用单元测试锁定赛事规则。
package scoring

import "time"

// Format 与数据库中的赛制保持一致。
type Format string

const (
	FormatPoints     Format = "points"
	FormatMatchPoint Format = "match_point"
)

// Rules 定义一局比赛的算分规则。
//
// PlacePoints 下标 0 对应第 1 名，依次类推；数组长度固定按 20 队处理。
// KillPoint 为每个击杀的分数；KillCap 为单局击杀计分上限，0 表示不封顶。
type Rules struct {
	PlacePoints []int `json:"placePoints"`
	KillPoint   int   `json:"killPoint"`
	KillCap     int   `json:"killCap"`
}

// DefaultRules 是 ALGS 官方标准分表：12/9/7/5/4/3/3/2/2/2/1×5/0×5，击杀 1 分。
func DefaultRules() Rules {
	return Rules{
		PlacePoints: []int{12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0},
		KillPoint:   1,
	}
}

// Normalize 补齐到 20 个名次，并过滤负值，保证引擎不会因为脏数据 panic。
func (r Rules) Normalize() Rules {
	out := make([]int, 20)
	for i := 0; i < 20 && i < len(r.PlacePoints); i++ {
		if r.PlacePoints[i] > 0 {
			out[i] = r.PlacePoints[i]
		}
	}
	if r.KillPoint < 0 {
		r.KillPoint = 0
	}
	if r.KillCap < 0 {
		r.KillCap = 0
	}
	r.PlacePoints = out
	return r
}

// PlacementPoints 返回单局排名分。
func (r Rules) PlacementPoints(placement int) int {
	if placement < 1 {
		return 0
	}
	idx := placement - 1
	if idx >= len(r.PlacePoints) {
		return 0
	}
	return r.PlacePoints[idx]
}

// Points 返回单局总得分 = 排名分 + min(击杀, 上限) × 击杀分。
func (r Rules) Points(placement, kills int) int {
	if placement < 1 || placement > 20 {
		return 0
	}
	k := kills
	if k < 0 {
		k = 0
	}
	if r.KillCap > 0 && k > r.KillCap {
		k = r.KillCap
	}
	return r.PlacementPoints(placement) + k*r.KillPoint
}

// TeamMatch 是某支队伍在某一局的原始战绩。
type TeamMatch struct {
	MatchNumber int    `json:"matchNumber"`
	Placement   int    `json:"placement"`
	Kills       int    `json:"kills"`
	MapName     string `json:"mapName,omitempty"`
}

// TeamHistory 汇总一支队伍在整场赛事的多局战绩。
type TeamHistory struct {
	TeamID  string      `json:"teamId"`
	Name    string      `json:"name"`
	Tag     string      `json:"tag"`
	LogoURL string      `json:"logoUrl"`
	Matches []TeamMatch `json:"matches"`
}

// Options 是整场赛事的统计口径。
type Options struct {
	Rules               Rules  `json:"rules"`
	Format              Format `json:"format"`
	MatchPointThreshold int    `json:"matchPointThreshold"`
	MaxMatches          int    `json:"maxMatches"` // 0 表示以实际录入局数为准
}

// MatchLine 是积分榜中单局明细。
type MatchLine struct {
	MatchNumber int    `json:"matchNumber"`
	MapName     string `json:"mapName,omitempty"`
	Placement   int    `json:"placement"`
	Kills       int    `json:"kills"`
	Points      int    `json:"points"`
}

// Row 是积分榜的一行。
type Row struct {
	Rank               int         `json:"rank"`
	TeamID             string      `json:"teamId"`
	Name               string      `json:"name"`
	Tag                string      `json:"tag"`
	LogoURL            string      `json:"logoUrl"`
	TotalPoints        int         `json:"totalPoints"`
	TotalKills         int         `json:"totalKills"`
	Rounds             int         `json:"rounds"`
	BestMatchPoints    int         `json:"bestMatchPoints"`
	BestMatchKills     int         `json:"bestMatchKills"`
	LastPlacement      int         `json:"lastPlacement"`
	MatchPointEligible bool        `json:"matchPointEligible"`
	Champion           bool        `json:"champion"`
	Matches            []MatchLine `json:"matches"`
}

// Result 是完整积分榜计算结果。
type Result struct {
	Rows         []Row     `json:"rows"`
	ChampionID   string    `json:"championTeamId"`
	RoundsPlayed int       `json:"roundsPlayed"`
	Format       Format    `json:"format"`
	UpdatedAt    time.Time `json:"updatedAt"`
	Frozen       bool      `json:"frozen"`
}

// Compute 按局次顺序滚动累加，得到积分榜与赛点冠军。
//
// 计分口径：
//  1. 每局得分 = 排名分 + 击杀分（可封顶）；
//  2. 排序：总分 → 单局最高分 → 单局最高击杀 → 最近一局排名（越靠前越好） → 队名；
//  3. 赛点制：某队在“该局开始前”总分已达标，且该局吃鸡，即夺冠；夺冠后积分榜冻结。
func Compute(histories []TeamHistory, opts Options) Result {
	rules := opts.Rules.Normalize()
	format := opts.Format
	if format == "" {
		format = FormatPoints
	}
	threshold := opts.MatchPointThreshold
	if threshold <= 0 {
		threshold = 50
	}

	type acc struct {
		total          int
		kills          int
		bestPoints     int
		bestKills      int
		lastPlacement  int
		matches        []MatchLine
		lastMatchNo    int
	}
	accs := make([]acc, len(histories))
	byNumber := map[int]map[int]TeamMatch{} // matchNumber -> teamIndex -> match
	maxNumber := 0

	for i, h := range histories {
		accs[i].lastPlacement = 99
		for _, m := range h.Matches {
			if m.MatchNumber <= 0 {
				continue
			}
			if opts.MaxMatches > 0 && m.MatchNumber > opts.MaxMatches {
				continue
			}
			if m.Placement < 1 || m.Placement > 20 {
				continue
			}
			if byNumber[m.MatchNumber] == nil {
				byNumber[m.MatchNumber] = map[int]TeamMatch{}
			}
			byNumber[m.MatchNumber][i] = m
			if m.MatchNumber > maxNumber {
				maxNumber = m.MatchNumber
			}
		}
	}

	championID := ""
	roundsPlayed := 0
	for n := 1; n <= maxNumber; n++ {
		results, ok := byNumber[n]
		if !ok || len(results) == 0 {
			continue
		}
		roundsPlayed = n
		for idx, m := range results {
			points := rules.Points(m.Placement, m.Kills)
			before := accs[idx].total
			if m.Kills > 0 {
				accs[idx].kills += m.Kills
			}
			accs[idx].total += points
			if points > accs[idx].bestPoints {
				accs[idx].bestPoints = points
			}
			if m.Kills > accs[idx].bestKills {
				accs[idx].bestKills = m.Kills
			}
			accs[idx].lastPlacement = m.Placement
			accs[idx].lastMatchNo = n
			accs[idx].matches = append(accs[idx].matches, MatchLine{
				MatchNumber: n,
				MapName:     m.MapName,
				Placement:   m.Placement,
				Kills:       m.Kills,
				Points:      points,
			})
			// 赛点判定使用“本局开始前”的累计分，避免吃鸡同时到线直接判冠。
			if format == FormatMatchPoint && m.Placement == 1 && before >= threshold && championID == "" {
				championID = histories[idx].TeamID
			}
		}
		if format == FormatMatchPoint && championID != "" {
			break
		}
	}

	rows := make([]Row, 0, len(histories))
	for i, h := range histories {
		row := Row{
			TeamID:             h.TeamID,
			Name:               h.Name,
			Tag:                h.Tag,
			LogoURL:            h.LogoURL,
			TotalPoints:        accs[i].total,
			TotalKills:         accs[i].kills,
			Rounds:             len(accs[i].matches),
			BestMatchPoints:    accs[i].bestPoints,
			BestMatchKills:     accs[i].bestKills,
			LastPlacement:      accs[i].lastPlacement,
			MatchPointEligible: format == FormatMatchPoint && accs[i].total >= threshold,
			Champion:           championID != "" && championID == h.TeamID,
			Matches:            accs[i].matches,
		}
		if row.LastPlacement == 0 {
			row.LastPlacement = 99
		}
		rows = append(rows, row)
	}

	sortRows(rows)
	for i := range rows {
		rows[i].Rank = i + 1
	}
	// 冠军必须是第 1 名（并列极端情况下强制置顶）。
	if championID != "" {
		for i := range rows {
			if rows[i].TeamID == championID && i != 0 {
				champ := rows[i]
				copy(rows[1:i+1], rows[0:i])
				rows[0] = champ
				break
			}
		}
		for i := range rows {
			rows[i].Rank = i + 1
		}
	}

	return Result{
		Rows:         rows,
		ChampionID:   championID,
		RoundsPlayed: roundsPlayed,
		Format:       format,
		UpdatedAt:    time.Now().UTC(),
		Frozen:       championID != "",
	}
}

func sortRows(rows []Row) {
	// 插入排序，保持稳定且逻辑与规则严格一致，队伍规模最多 20 行。
	for i := 1; i < len(rows); i++ {
		cur := rows[i]
		j := i - 1
		for j >= 0 && less(cur, rows[j]) {
			rows[j+1] = rows[j]
			j--
		}
		rows[j+1] = cur
	}
}

func less(a, b Row) bool {
	if a.TotalPoints != b.TotalPoints {
		return a.TotalPoints > b.TotalPoints
	}
	if a.BestMatchPoints != b.BestMatchPoints {
		return a.BestMatchPoints > b.BestMatchPoints
	}
	if a.BestMatchKills != b.BestMatchKills {
		return a.BestMatchKills > b.BestMatchKills
	}
	if a.LastPlacement != b.LastPlacement {
		return a.LastPlacement < b.LastPlacement
	}
	return a.Name < b.Name
}

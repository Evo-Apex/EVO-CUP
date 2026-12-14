package service

import (
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

// 说明：积分中心是“跨赛事聚合视图”，不改动任何既有计分逻辑。
// 每场赛事的成绩仍然完全由 scoring.Compute（经 Service.ComputeStandings）算出，
// 这里只负责把多场结果加总、排序、截断。
//
// 组别（division）不再拆分：积分中心是“整个赛季的总榜”，
// 旧前端仍会传 division 参数，但一律忽略并合并统计（见 pointsDivisionLabel）。

// pointsTeamEntry 是“某支队伍在某场赛事里的最终成绩”，聚合计算的最小输入单元。
type pointsTeamEntry struct {
	TeamID  string
	Name    string
	Tag     string
	LogoURL string
	Points  int
	Kills   int
	Rounds  int
	Rank    int
	At      time.Time
}

// teamAggregate 是队伍跨赛事的累计数据。
type teamAggregate struct {
	TeamID      string
	Name        string
	Tag         string
	LogoURL     string
	Points      int
	Kills       int
	Rounds      int
	Tournaments int
	Wins        int
	BestRank    int
	LastEventAt time.Time
}

// playerRoster 描述一位选手当前效力的战队（用于把战队成绩分摊到个人）。
//
// EloRating / EloGames 属于选手本人，不随战队成绩归属：ELO 归位后
// 个人 Elo 记在 users 上，与「在哪支队伍打了几场」是两套口径。
type playerRoster struct {
	UserID    string
	Username  string
	TeamID    string
	EloRating float64
	EloGames  int
}

// TeamStandingRow 是团队积分榜的一行。
type TeamStandingRow struct {
	Rank        int        `json:"rank"`
	TeamID      string     `json:"teamId"`
	Name        string     `json:"name"`
	Tag         string     `json:"tag"`
	LogoURL     string     `json:"logoUrl"`
	Points      int        `json:"points"`
	Tournaments int        `json:"tournaments"`
	Wins        int        `json:"wins"`
	Kills       int        `json:"kills"`
	BestRank    int        `json:"bestRank"`
	LastEventAt *time.Time `json:"lastEventAt"`
}

// PlayerStandingRow 是选手总榜的一行。
//
// 现有数据模型只有队伍级战绩，因此击杀 / 场次 / 积分 / 吃鸡 / 最佳名次
// 全部是该选手所在战队在所有赛事里的累计值（同队三人这份数据相同）；
// 只有 eloRating / eloGames 是选手本人的读数，与战队无关。
type PlayerStandingRow struct {
	Rank          int    `json:"rank"`
	UserID        string `json:"userId"`
	Username      string `json:"username"`
	TeamID        string `json:"teamId"`
	TeamName      string `json:"teamName"`
	Tag           string `json:"tag"`
	LogoURL       string `json:"logoUrl"`
	Kills         int    `json:"kills"`
	Matches       int    `json:"matches"`
	Points        int    `json:"points"`
	Wins          int    `json:"wins"`
	BestPlacement int    `json:"bestPlacement"`
	// EloRating / EloGames 是个人 ELO 读数（0 分回落到起评分，展示两位小数）。
	// 前端在 eloGames = 0 时显示「暂无」：初始分不是战绩。
	EloRating float64 `json:"eloRating"`
	EloGames  int     `json:"eloGames"`
}

// pointsTopTeam 是概览里的队伍榜单项。
type pointsTopTeam struct {
	TeamID  string `json:"teamId"`
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	LogoURL string `json:"logoUrl"`
	Points  int    `json:"points"`
	Wins    int    `json:"wins"`
}

// pointsTopPlayer 是概览里的选手榜单项。
type pointsTopPlayer struct {
	UserID        string `json:"userId"`
	Username      string `json:"username"`
	TeamName      string `json:"teamName"`
	Kills         int    `json:"kills"`
	Matches       int    `json:"matches"`
	BestPlacement int    `json:"bestPlacement"`
}

// PointsOverview 是积分中心总览（Division 恒为 all，保留只为兼容旧前端）。
type PointsOverview struct {
	Division    string            `json:"division"`
	Tournaments int               `json:"tournaments"`
	Teams       int               `json:"teams"`
	Players     int               `json:"players"`
	Matches     int               `json:"matches"`
	Kills       int               `json:"kills"`
	TopTeams    []pointsTopTeam   `json:"topTeams"`
	TopPlayers  []pointsTopPlayer `json:"topPlayers"`
}

// PointsStandings 是团队总榜响应。
//
// Division 恒为 "all"：积分中心已合并，字段保留只为兼容旧前端。
type PointsStandings struct {
	Division string            `json:"division"`
	Rows     []TeamStandingRow `json:"rows"`
}

// PointsPlayers 是选手总榜响应。
//
// Division 恒为 "all"：积分中心已合并，字段保留只为兼容旧前端。
type PointsPlayers struct {
	Division string              `json:"division"`
	Rows     []PlayerStandingRow `json:"rows"`
}

// aggregateTeams 把逐场成绩按队伍累加（纯函数，便于单测）。
//
// 累计口径：总积分、总击杀、总局数直接相加；参赛数 = 出现的赛事场次数；
// 第一名次数 = 该队在单场赛事最终名次为 1 的次数；最佳名次取历史最小值。
func aggregateTeams(entries []pointsTeamEntry) map[string]*teamAggregate {
	out := make(map[string]*teamAggregate, len(entries))
	for _, entry := range entries {
		if entry.TeamID == "" {
			continue
		}
		agg, ok := out[entry.TeamID]
		if !ok {
			agg = &teamAggregate{TeamID: entry.TeamID}
			out[entry.TeamID] = agg
		}
		if agg.Name == "" {
			agg.Name = entry.Name
		}
		if agg.Tag == "" {
			agg.Tag = entry.Tag
		}
		if agg.LogoURL == "" {
			agg.LogoURL = entry.LogoURL
		}
		agg.Points += entry.Points
		agg.Kills += entry.Kills
		agg.Rounds += entry.Rounds
		agg.Tournaments++
		if entry.Rank == 1 {
			agg.Wins++
		}
		if entry.Rank > 0 && (agg.BestRank == 0 || entry.Rank < agg.BestRank) {
			agg.BestRank = entry.Rank
		}
		if entry.At.After(agg.LastEventAt) {
			agg.LastEventAt = entry.At
		}
	}
	return out
}

// rankTeamRows 把队伍累计数据排成榜单（纯函数）。
// 排序：总积分降序 → 第一名次数降序 → 击杀降序 → 队名升序。
func rankTeamRows(aggs map[string]*teamAggregate, limit int) []TeamStandingRow {
	rows := make([]TeamStandingRow, 0, len(aggs))
	for _, agg := range aggs {
		row := TeamStandingRow{
			TeamID:      agg.TeamID,
			Name:        agg.Name,
			Tag:         agg.Tag,
			LogoURL:     agg.LogoURL,
			Points:      agg.Points,
			Tournaments: agg.Tournaments,
			Wins:        agg.Wins,
			Kills:       agg.Kills,
			BestRank:    agg.BestRank,
		}
		if !agg.LastEventAt.IsZero() {
			last := agg.LastEventAt
			row.LastEventAt = &last
		}
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.Points != b.Points {
			return a.Points > b.Points
		}
		if a.Wins != b.Wins {
			return a.Wins > b.Wins
		}
		if a.Kills != b.Kills {
			return a.Kills > b.Kills
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.TeamID < b.TeamID
	})
	rows = clampRows(rows, limit)
	for i := range rows {
		rows[i].Rank = i + 1
	}
	return rows
}

// rankPlayerRows 把“战队成绩”分摊到队内每位选手（纯函数）。
//
// 同一选手若同时出现在多支战队（历史数据），保留累计积分更高的那一支。
// 排序：击杀降序 → 积分降序 → 用户名升序。
func rankPlayerRows(roster []playerRoster, aggs map[string]*teamAggregate, limit int) []PlayerStandingRow {
	picked := make(map[string]PlayerStandingRow, len(roster))
	for _, member := range roster {
		if member.UserID == "" || member.TeamID == "" {
			continue
		}
		agg, ok := aggs[member.TeamID]
		if !ok {
			continue
		}
		row := PlayerStandingRow{
			UserID:        member.UserID,
			Username:      member.Username,
			TeamID:        agg.TeamID,
			TeamName:      agg.Name,
			Tag:           agg.Tag,
			LogoURL:       agg.LogoURL,
			Kills:         agg.Kills,
			Matches:       agg.Rounds,
			Points:        agg.Points,
			Wins:          agg.Wins,
			BestPlacement: agg.BestRank,
			// ELO 是个人读数：同一个选手换队也不会把 Elo 跟着战队走。
			EloRating: member.EloRating,
			EloGames:  member.EloGames,
		}
		if prev, exists := picked[member.UserID]; exists && prev.Points >= row.Points {
			continue
		}
		picked[member.UserID] = row
	}

	rows := make([]PlayerStandingRow, 0, len(picked))
	for _, row := range picked {
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.Kills != b.Kills {
			return a.Kills > b.Kills
		}
		if a.Points != b.Points {
			return a.Points > b.Points
		}
		if a.Username != b.Username {
			return a.Username < b.Username
		}
		return a.UserID < b.UserID
	})
	rows = clampRows(rows, limit)
	for i := range rows {
		rows[i].Rank = i + 1
	}
	return rows
}

// clampRows 按 limit 截断；limit <= 0 表示不截断。
func clampRows[T any](rows []T, limit int) []T {
	if limit > 0 && len(rows) > limit {
		return rows[:limit]
	}
	return rows
}

// normalizeLimit 统一分页条数：默认 50，上限 200。
func normalizeLimit(limit int) int {
	if limit <= 0 {
		return 50
	}
	if limit > 200 {
		return 200
	}
	return limit
}

// pointsSnapshot 是全部有效赛事（不再按组别拆）的聚合结果。
type pointsSnapshot struct {
	Tournaments int
	Matches     int
	Entries     []pointsTeamEntry
	Aggs        map[string]*teamAggregate
}

// loadPointsSnapshot 读取全部非 draft/cancelled 赛事，逐场复用 ComputeStandings 取成绩。
//
// division 参数不再参与取数：积分中心是“整个赛季的总榜”，
// 按组别拆会把同一支队伍拆成三份同名成绩，选手总榜也就无法排序。
func (s *Service) loadPointsSnapshot() (*pointsSnapshot, error) {
	query := s.DB.Model(&model.Tournament{}).
		Where("status NOT IN ?", []model.TournamentStatus{model.TStatusDraft, model.TStatusCancelled})
	var tournaments []model.Tournament
	if err := query.Order("starts_at ASC").Find(&tournaments).Error; err != nil {
		return nil, err
	}

	snapshot := &pointsSnapshot{
		Tournaments: len(tournaments),
		Entries:     make([]pointsTeamEntry, 0, len(tournaments)*8),
	}
	for i := range tournaments {
		t := &tournaments[i]
		standings, err := s.ComputeStandings(t.ID)
		if err != nil {
			return nil, err
		}
		if standings == nil {
			continue
		}
		snapshot.Matches += standings.RoundsPlayed
		for _, row := range standings.Rows {
			// 只有真正打过至少一局的队伍才计入累计榜：
			// 否则“没有录分”的赛事也会凭默认排序产生一个假的第一名。
			if row.Rounds <= 0 {
				continue
			}
			snapshot.Entries = append(snapshot.Entries, pointsTeamEntry{
				TeamID:  row.TeamID,
				Name:    row.Name,
				Tag:     row.Tag,
				LogoURL: row.LogoURL,
				Points:  row.TotalPoints,
				Kills:   row.TotalKills,
				Rounds:  row.Rounds,
				Rank:    row.Rank,
				At:      t.StartsAt,
			})
		}
	}
	snapshot.Aggs = aggregateTeams(snapshot.Entries)
	return snapshot, nil
}

// rosterFor 读取这些战队名下的选手，用于把战队成绩归属到个人。
func (s *Service) rosterFor(teamIDs []string) ([]playerRoster, error) {
	if len(teamIDs) == 0 {
		return nil, nil
	}
	var members []model.TeamMember
	if err := s.DB.Preload("User").Where("team_id IN ?", teamIDs).Find(&members).Error; err != nil {
		return nil, err
	}
	roster := make([]playerRoster, 0, len(members))
	for i := range members {
		member := members[i]
		username := ""
		rating := roundElo(scoring.EloInitRating)
		games := 0
		if member.User != nil {
			username = member.User.Username
			// ELO 归个人：这里读的是 users 上的当前值，不是战队成绩的分摊。
			rating, games = playerEloSnapshot(member.User)
		}
		roster = append(roster, playerRoster{
			UserID:    member.UserID,
			Username:  username,
			TeamID:    member.TeamID,
			EloRating: rating,
			EloGames:  games,
		})
	}
	return roster, nil
}

// PointsOverview 返回总览：赛事数、队伍/选手数、总局数、总击杀与两个榜首。
//
// divisionRaw 只接受不报错：积分中心已合并为总榜，旧前端传什么组别都无视。
func (s *Service) PointsOverview(divisionRaw string) (*PointsOverview, error) {
	snapshot, err := s.loadPointsSnapshot()
	if err != nil {
		return nil, err
	}
	teamIDs := make([]string, 0, len(snapshot.Aggs))
	for _, agg := range snapshot.Aggs {
		teamIDs = append(teamIDs, agg.TeamID)
	}
	roster, err := s.rosterFor(teamIDs)
	if err != nil {
		return nil, err
	}
	playerRows := rankPlayerRows(roster, snapshot.Aggs, 0)
	teamRows := rankTeamRows(snapshot.Aggs, 0)

	overview := &PointsOverview{
		Division:    pointsDivisionLabel(divisionRaw),
		Tournaments: snapshot.Tournaments,
		Teams:       len(snapshot.Aggs),
		Players:     len(playerRows),
		Matches:     snapshot.Matches,
		Kills:       0,
		TopTeams:    make([]pointsTopTeam, 0, 5),
		TopPlayers:  make([]pointsTopPlayer, 0, 5),
	}
	for _, agg := range snapshot.Aggs {
		overview.Kills += agg.Kills
	}
	for _, row := range clampRows(teamRows, 5) {
		overview.TopTeams = append(overview.TopTeams, pointsTopTeam{
			TeamID:  row.TeamID,
			Name:    row.Name,
			Tag:     row.Tag,
			LogoURL: row.LogoURL,
			Points:  row.Points,
			Wins:    row.Wins,
		})
	}
	for _, row := range clampRows(playerRows, 5) {
		overview.TopPlayers = append(overview.TopPlayers, pointsTopPlayer{
			UserID:        row.UserID,
			Username:      row.Username,
			TeamName:      row.TeamName,
			Kills:         row.Kills,
			Matches:       row.Matches,
			BestPlacement: row.BestPlacement,
		})
	}
	return overview, nil
}

// PointsStandings 返回团队总榜。
//
// 结果按 limit 缓存 2s：这是全站最重的只读聚合（每场赛事都要重算积分），
// 2s 内的重复刷新直接吃缓存；任何成绩/报名写入都会通过 InvalidateTournaments 让版本号 +1。
//
// 缓存 key 不再拼组别：division 已合并，拼进去只会让同一个结果在三个 key 下各存一份。
func (s *Service) PointsStandings(divisionRaw string, limit int) (*PointsStandings, error) {
	limit = normalizeLimit(limit)
	cacheKey := ""
	if s.cacheOn() {
		cacheKey = cacheNSPoints + ":" + s.Cache.Version(s.ctx(), cacheNSPoints) + ":" +
			strconv.Itoa(limit)
		var cached PointsStandings
		if s.Cache.GetJSON(s.ctx(), cacheKey, &cached) {
			return &cached, nil
		}
	}
	snapshot, err := s.loadPointsSnapshot()
	if err != nil {
		return nil, err
	}
	result := &PointsStandings{
		Division: pointsDivisionLabel(divisionRaw),
		Rows:     rankTeamRows(snapshot.Aggs, limit),
	}
	if cacheKey != "" {
		_ = s.Cache.SetJSON(s.ctx(), cacheKey, result, pointsStandingsTTL)
	}
	return result, nil
}

// PointsPlayers 返回选手总榜（战队成绩归属到个人，ELO 归个人自己）。
func (s *Service) PointsPlayers(divisionRaw string, limit int) (*PointsPlayers, error) {
	snapshot, err := s.loadPointsSnapshot()
	if err != nil {
		return nil, err
	}
	teamIDs := make([]string, 0, len(snapshot.Aggs))
	for _, agg := range snapshot.Aggs {
		teamIDs = append(teamIDs, agg.TeamID)
	}
	roster, err := s.rosterFor(teamIDs)
	if err != nil {
		return nil, err
	}
	return &PointsPlayers{
		Division: pointsDivisionLabel(divisionRaw),
		Rows:     rankPlayerRows(roster, snapshot.Aggs, normalizeLimit(limit)),
	}, nil
}

// pointsDivisionLabel 是积分中心对外返回的组别标签。
//
// 积分中心已合并为一个总榜：division 参数仍然接受（旧前端会传），
// 但一律忽略并返回 "all" —— 传 elite 与不传必须得到同一份结果，
// 非法的旧组别名也不该把公开只读接口变成 400。
func pointsDivisionLabel(string) string {
	return "all"
}

// divisionLabel 归一化赛事筛选用的组别名（空 = all）。
//
// 只服务于赛事列表 / 详情：积分中心已经不用它（见 pointsDivisionLabel）。
func divisionLabel(raw string) string {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" {
		return "all"
	}
	return v
}

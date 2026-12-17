package service

import (
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
)

// 积分中心（2026-12-16 维护者定的重做）：只有战队榜和选手榜，都按 ELO 排。
// 战队按全部队员的平均 ELO，和战队页的社区排名同一份（team_elo.go）；
// 选手的击杀、助攻、伤害是个人数据（player_stats.go），不再把全队成绩算到个人头上。

// leaderMinGames：局均类的「数据之最」至少打过几局才算，免得打一局的人排第一。
const leaderMinGames = 3

// PointsTeamRow 是战队榜的一行；Rank 为 0 表示打过比赛但还没有排名。
type PointsTeamRow struct {
	Rank    int     `json:"rank"`
	TeamID  string  `json:"teamId"`
	Name    string  `json:"name"`
	Tag     string  `json:"tag"`
	LogoURL string  `json:"logoUrl"`
	Members int     `json:"members"`
	Elo     float64 `json:"elo"`
	// TopPlayer 是队里 ELO 最高的人。
	TopPlayer     *PointsTopPlayer `json:"topPlayer"`
	Events        int              `json:"events"`
	Championships int              `json:"championships"`
	Games         int              `json:"games"`
	Wins          int              `json:"wins"`
	Kills         int              `json:"kills"`
}

// PointsTopPlayer 是战队里 ELO 最高的队员。
type PointsTopPlayer struct {
	UserID   string  `json:"userId"`
	Username string  `json:"username"`
	Elo      float64 `json:"elo"`
}

// PointsPlayerRow 是选手榜的一行；Rank 为 0 表示有比赛数据但还没有 ELO。
type PointsPlayerRow struct {
	Rank      int        `json:"rank"`
	UserID    string     `json:"userId"`
	Username  string     `json:"username"`
	AvatarURL string     `json:"avatarUrl"`
	Team      *TeamBrief `json:"team"`
	Elo       float64    `json:"elo"`
	EloGames  int        `json:"eloGames"`
	// LastDelta 是最近一场的 ELO 变动，BestDelta 是单场涨得最多的一次；没打过是 null。
	LastDelta *float64 `json:"lastDelta"`
	BestDelta *float64 `json:"bestDelta"`
	PlayerStats
}

// PointsLeader 是「数据之最」里的一个人或一支队。
type PointsLeader struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Note     string  `json:"note"` // 选手写所在战队，战队写缩写
	ImageURL string  `json:"imageUrl"`
	Value    float64 `json:"value"`
}

// PointsLeaders 是一项「数据之最」的前三名。
type PointsLeaders struct {
	Key   string         `json:"key"`
	Items []PointsLeader `json:"items"`
}

// PointsTeams / PointsPlayers 是两个榜的响应；Total 是截断前一共多少行。
type PointsTeams struct {
	Total   int             `json:"total"`
	Rows    []PointsTeamRow `json:"rows"`
	Leaders []PointsLeaders `json:"leaders"`
}

type PointsPlayers struct {
	Total   int               `json:"total"`
	Rows    []PointsPlayerRow `json:"rows"`
	Leaders []PointsLeaders   `json:"leaders"`
}

// perGame 是局均；局数不够时不参加「数据之最」。
func perGame(total, games int) float64 {
	if games < leaderMinGames {
		return 0
	}
	return roundElo(float64(total) / float64(games))
}

// topThree 取某一项最高的三个（纯函数），0 和负数不上榜；同分保持榜上的先后。
func topThree[T any](key string, rows []T, value func(T) float64, leader func(T) PointsLeader) PointsLeaders {
	items := make([]PointsLeader, 0, len(rows))
	for _, row := range rows {
		if v := value(row); v > 0 {
			item := leader(row)
			item.Value = v
			items = append(items, item)
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Value > items[j].Value })
	return PointsLeaders{Key: key, Items: clampRows(items, 3)}
}

func teamLeaders(rows []PointsTeamRow) []PointsLeaders {
	leader := func(r PointsTeamRow) PointsLeader {
		return PointsLeader{ID: r.TeamID, Name: r.Name, Note: r.Tag, ImageURL: r.LogoURL}
	}
	return []PointsLeaders{
		topThree("championships", rows, func(r PointsTeamRow) float64 { return float64(r.Championships) }, leader),
		topThree("wins", rows, func(r PointsTeamRow) float64 { return float64(r.Wins) }, leader),
		topThree("killsPerGame", rows, func(r PointsTeamRow) float64 { return perGame(r.Kills, r.Games) }, leader),
		topThree("events", rows, func(r PointsTeamRow) float64 { return float64(r.Events) }, leader),
	}
}

func playerLeaders(rows []PointsPlayerRow) []PointsLeaders {
	leader := func(r PointsPlayerRow) PointsLeader {
		item := PointsLeader{ID: r.UserID, Name: r.Username, ImageURL: r.AvatarURL}
		if r.Team != nil {
			item.Note = r.Team.Name
		}
		return item
	}
	return []PointsLeaders{
		topThree("killsPerGame", rows, func(r PointsPlayerRow) float64 { return perGame(r.Kills, r.Games) }, leader),
		topThree("assistsPerGame", rows, func(r PointsPlayerRow) float64 { return perGame(r.Assists, r.Games) }, leader),
		topThree("damagePerGame", rows, func(r PointsPlayerRow) float64 { return perGame(r.Damage, r.Games) }, leader),
		topThree("bestKills", rows, func(r PointsPlayerRow) float64 { return float64(r.BestKills) }, leader),
		topThree("events", rows, func(r PointsPlayerRow) float64 { return float64(r.Events) }, leader),
		topThree("bestDelta", rows, func(r PointsPlayerRow) float64 {
			if r.BestDelta == nil {
				return 0
			}
			return *r.BestDelta
		}, leader),
	}
}

// rankPlayers 按 ELO 给选手排名（纯函数），同分并列；还没有 ELO 的排在最后，Rank 为 0。
func rankPlayers(rows []PointsPlayerRow) {
	rated := func(r PointsPlayerRow) bool { return r.EloGames > 0 || r.Elo != scoring.EloInitRating }
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if rated(a) != rated(b) {
			return rated(a)
		}
		if a.Elo != b.Elo {
			return a.Elo > b.Elo
		}
		if a.Events != b.Events {
			return a.Events > b.Events
		}
		return a.Username < b.Username
	})
	for i := range rows {
		if !rated(rows[i]) {
			break
		}
		rows[i].Rank = i + 1
		if i > 0 && rows[i].Elo == rows[i-1].Elo {
			rows[i].Rank = rows[i-1].Rank
		}
	}
}

// rankTeams 按社区排名排战队（纯函数）；没有排名的排在最后。
func rankTeams(rows []PointsTeamRow) {
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if (a.Rank > 0) != (b.Rank > 0) {
			return a.Rank > 0
		}
		if a.Rank != b.Rank {
			return a.Rank < b.Rank
		}
		if a.Events != b.Events {
			return a.Events > b.Events
		}
		return a.Name < b.Name
	})
}

// PointsTeams 返回战队榜：有社区排名的，加上打过比赛但还没有排名的。
func (s *Service) PointsTeams(limit int) (*PointsTeams, error) {
	limit = normalizeLimit(limit)
	return cachedPoints(s, "teams:"+strconv.Itoa(limit), func() (*PointsTeams, error) {
		elo, err := s.loadTeamElo()
		if err != nil {
			return nil, err
		}
		ranks := teamEloRanks(elo)

		var results []struct {
			TeamID                    string
			Events, Games, Wins, Kill int
		}
		if err := s.DB.Table("match_results AS mr").
			Select(`mr.team_id, COUNT(DISTINCT mr.tournament_id) AS events, COUNT(*) AS games,
			        SUM(CASE WHEN mr.placement = 1 THEN 1 ELSE 0 END) AS wins, SUM(mr.kills) AS kill`).
			Joins("JOIN tournaments t ON t.id = mr.tournament_id").Where("t.status <> ?", model.TStatusCancelled).
			Group("mr.team_id").Scan(&results).Error; err != nil {
			return nil, ErrFromDB(err, "读取战队成绩失败")
		}
		var champions []struct {
			TeamID string
			N      int
		}
		if err := s.DB.Model(&model.Tournament{}).Select("champion_team_id AS team_id, COUNT(*) AS n").
			Where("COALESCE(champion_team_id, '') <> '' AND status <> ?", model.TStatusCancelled).
			Group("champion_team_id").Scan(&champions).Error; err != nil {
			return nil, ErrFromDB(err, "读取冠军失败")
		}
		rows := make(map[string]*PointsTeamRow, len(elo))
		for _, row := range elo {
			rows[row.TeamID] = &PointsTeamRow{Rank: ranks[row.TeamID], TeamID: row.TeamID, Members: row.Members, Elo: roundElo(row.Average)}
		}
		for _, row := range results {
			if team := rows[row.TeamID]; team != nil {
				team.Events, team.Games, team.Wins, team.Kills = row.Events, row.Games, row.Wins, row.Kill
			}
		}
		for _, row := range champions {
			if team := rows[row.TeamID]; team != nil {
				team.Championships = row.N
			}
		}
		ids := make([]string, 0, len(rows))
		for id, row := range rows {
			if row.Rank > 0 || row.Events > 0 {
				ids = append(ids, id)
			}
		}
		list := make([]PointsTeamRow, 0, len(ids))
		if len(ids) > 0 {
			var teams []model.Team
			if err := s.DB.Preload("Members.User").Where("id IN ?", ids).Find(&teams).Error; err != nil {
				return nil, ErrFromDB(err, "读取战队失败")
			}
			for i := range teams {
				row := rows[teams[i].ID]
				row.Name, row.Tag, row.LogoURL = teams[i].Name, teams[i].Tag, teams[i].LogoURL
				row.TopPlayer = topPlayerOf(teams[i].Members)
				list = append(list, *row)
			}
		}
		rankTeams(list)
		return &PointsTeams{Total: len(list), Rows: clampRows(list, limit), Leaders: teamLeaders(list)}, nil
	})
}

// topPlayerOf 取队里 ELO 最高的人，没打过的按起始分算（和平均分一样，不然最高分会比平均分还低）；
// 同分时打过比赛的优先，全队都没打过时没有。
func topPlayerOf(members []model.TeamMember) *PointsTopPlayer {
	var top *PointsTopPlayer
	anyRated, topRated := false, false
	for _, member := range members {
		if member.User == nil {
			continue
		}
		elo, games := playerEloSnapshot(member.User)
		rated := games > 0 || elo != scoring.EloInitRating
		anyRated = anyRated || rated
		if top == nil || elo > top.Elo || (elo == top.Elo && rated && !topRated) {
			top, topRated = &PointsTopPlayer{UserID: member.UserID, Username: member.User.Username, Elo: elo}, rated
		}
	}
	if !anyRated {
		return nil
	}
	return top
}

// PointsPlayers 返回选手榜：有 ELO 的，加上有比赛数据但还没结算 ELO 的。没注册网站的人不上榜。
func (s *Service) PointsPlayers(limit int) (*PointsPlayers, error) {
	limit = normalizeLimit(limit)
	return cachedPoints(s, "players:"+strconv.Itoa(limit), func() (*PointsPlayers, error) {
		stats, err := s.loadPlayerStats("")
		if err != nil {
			return nil, err
		}
		played := make([]string, 0, len(stats))
		for id := range stats {
			played = append(played, id)
		}
		query := s.DB.Where("elo_games > 0 OR (elo_rating > 0 AND elo_rating <> ?)", scoring.EloInitRating)
		if len(played) > 0 {
			query = query.Or("id IN ?", played)
		}
		var users []model.User
		if err := s.DB.Select("id, username, avatar_url, elo_rating, elo_games").Where("status <> ?", UserStatusSuspended).
			Where(query).Find(&users).Error; err != nil {
			return nil, ErrFromDB(err, "读取选手失败")
		}
		ids := make([]string, 0, len(users))
		for i := range users {
			ids = append(ids, users[i].ID)
		}
		teams, err := s.teamByUserIDs(ids)
		if err != nil {
			return nil, err
		}
		var changes []struct {
			UserID     string
			Best, Last float64
		}
		if err := s.DB.Model(&model.EloHistory{}).
			Select("user_id, MAX(delta) AS best, (ARRAY_AGG(delta ORDER BY created_at DESC, id))[1] AS last").
			Where("kind = ?", "match").Group("user_id").Scan(&changes).Error; err != nil {
			return nil, ErrFromDB(err, "读取 ELO 变动失败")
		}
		best, last := map[string]*float64{}, map[string]*float64{}
		for _, row := range changes {
			b, l := roundElo(row.Best), roundElo(row.Last)
			best[row.UserID], last[row.UserID] = &b, &l
		}
		rows := make([]PointsPlayerRow, 0, len(users))
		for i := range users {
			user := &users[i]
			row := PointsPlayerRow{UserID: user.ID, Username: user.Username, AvatarURL: user.AvatarURL,
				LastDelta: last[user.ID], BestDelta: best[user.ID], PlayerStats: stats[user.ID]}
			row.Elo, row.EloGames = playerEloSnapshot(user)
			if team := teams[user.ID]; team != nil {
				row.Team = briefFromTeam(team)
			}
			rows = append(rows, row)
		}
		rankPlayers(rows)
		return &PointsPlayers{Total: len(rows), Rows: clampRows(rows, limit), Leaders: playerLeaders(rows)}, nil
	})
}

// cachedPoints 给两个榜加 2s 缓存；成绩、ELO 一变就整体失效（InvalidatePoints）。
func cachedPoints[T any](s *Service, name string, load func() (*T, error)) (*T, error) {
	if !s.cacheOn() {
		return load()
	}
	key := cacheNSPoints + ":" + s.Cache.Version(s.ctx(), cacheNSPoints) + ":" + name
	var cached T
	if s.Cache.GetJSON(s.ctx(), key, &cached) {
		return &cached, nil
	}
	result, err := load()
	if err != nil {
		return nil, err
	}
	_ = s.Cache.SetJSON(s.ctx(), key, result, pointsStandingsTTL)
	return result, nil
}

// clampRows 按 limit 截断；limit <= 0 表示不截断。
func clampRows[T any](rows []T, limit int) []T {
	if limit > 0 && len(rows) > limit {
		return rows[:limit]
	}
	return rows
}

// normalizeLimit 统一条数：默认 50，上限 200。
func normalizeLimit(limit int) int {
	if limit <= 0 {
		return 50
	}
	if limit > 200 {
		return 200
	}
	return limit
}

// ---- 回灌(2026-12-17):93ca3e8 合并丢的积分总览/总榜旧架构 ----
// (EVO 侧整文件重写时摘掉;前端 PointsOverview.tsx / StandingsBoard.tsx 仍调用)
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

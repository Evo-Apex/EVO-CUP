package service

import (
	"sort"
	"strconv"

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

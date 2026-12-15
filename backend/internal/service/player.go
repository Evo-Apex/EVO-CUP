package service

import (
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 选手卡片（GET /api/players/:id）只读公开资料：
// 不含 email / steamId / 段位截图等私有字段；战绩按「所在战队」归属到个人，
// 与积分中心选手榜（points.go rankPlayerRows）保持同一口径。

// recentMatchesLimit 是最近战绩的最大条数：前端表格一屏展示，再多也没有信息量。
const recentMatchesLimit = 10

const (
	// eloHistoryDefaultLimit 是 ELO 走势的默认点数：一屏折线 20 个点足够看清趋势。
	eloHistoryDefaultLimit = 20
	// eloHistoryMaxLimit 是走势条数上限：再多前端折线也画不出信息量，
	// 只会把响应体撑大（每个点 5 个字段），故这里是硬上限、超了截断而不报错。
	eloHistoryMaxLimit = 50
)

// PlayerTeam 是选手当前战队的公开信息。
type PlayerTeam struct {
	TeamID  string `json:"teamId"`
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	LogoURL string `json:"logoUrl"`
	Role    string `json:"role"`
}

// PlayerTeamHistoryItem 是战队历史上的一站：这名选手曾经 / 正在哪支队伍。
type PlayerTeamHistoryItem struct {
	TeamID   string    `json:"teamId"`
	Name     string    `json:"name"`
	Tag      string    `json:"tag"`
	LogoURL  string    `json:"logoUrl"`
	Role     string    `json:"role"`
	JoinedAt time.Time `json:"joinedAt"`
	// Current 是否当前所在队伍。系统只保留「当前」在队关系（换队 = 删旧插新，
	// 没有历史归档表），因此对外每一行都标 true，前端据此渲染成「现役经历」。
	Current bool `json:"current"`
}

// PlayerStats 是选手统计卡：数值来自战队战绩归属到个人。
type PlayerStats struct {
	Kills         int `json:"kills"`
	Matches       int `json:"matches"`
	Points        int `json:"points"`
	Wins          int `json:"wins"`
	BestPlacement int `json:"bestPlacement"`
	// Rank 榜单名次：跨赛事积分榜（PointsPlayers）才排名次，单卡接口不重复计算，
	// 恒为 0，前端显示 “—”；后续要做「个人总榜」时在这里填名次即可。
	Rank int `json:"rank"`
}

// PlayerRecentMatch 是最近比赛表格的一行。
type PlayerRecentMatch struct {
	Key             string     `json:"key"`
	TournamentID    string     `json:"tournamentId"`
	TournamentTitle string     `json:"tournamentTitle"`
	MatchNumber     int        `json:"matchNumber"`
	MapName         string     `json:"mapName"`
	Placement       int        `json:"placement"`
	Kills           int        `json:"kills"`
	Points          int        `json:"points"`
	PlayedAt        *time.Time `json:"playedAt"`
}

// PlayerEloHistoryItem 是 ELO 走势折线上的一个点。
//
// 只给「这一局结算后的分数 + 变化量」：ratingBefore 恒等于上一个点的
// ratingAfter，单独下发只会在首点（没有上一局）时出现一个没有意义的 0。
type PlayerEloHistoryItem struct {
	RatingAfter float64   `json:"ratingAfter"`
	Delta       float64   `json:"delta"`
	CreatedAt   time.Time `json:"createdAt"`
	// TournamentTitle 是这场结算所属赛事的标题；赛事已删 / 旧数据联表不到时
	// 省略该字段（而非下发空串），前端按「来源未知」处理即可。
	TournamentTitle string `json:"tournamentTitle,omitempty"`
	// MatchID 是这一局比赛的 ID；旧版「按大厅合并结算」的历史行没有单局，
	// 此时为 ""，前端点击时按「没有可跳转的局」处理。
	MatchID string `json:"matchId"`
}

// PlayerEloHistory 是 GET /api/players/:id/elo-history 的响应。
// Items 恒为非 nil 数组：JSON 输出 {"items":[]}，前端直接遍历不会崩。
type PlayerEloHistory struct {
	Items []PlayerEloHistoryItem `json:"items"`
}

// PlayerProfile 是 GET /api/players/:id 的响应。
// 字段名与前端 frontend/src/lib/types.ts 的 PlayerProfile 一一对应，改动需两边同步。
type PlayerProfile struct {
	UserID          string                  `json:"userId"`
	Username        string                  `json:"username"`
	AvatarURL       string                  `json:"avatarUrl"`
	EAID            string                  `json:"eaId"`
	RankTier        string                  `json:"rankTier"`
	RankTierLabel   string                  `json:"rankTierLabel"`
	Bio             string                  `json:"bio"`
	FavoriteLegends []string                `json:"favoriteLegends"`
	PreferredRoles  []string                `json:"preferredRoles"`
	CreatedAt       time.Time               `json:"createdAt"`
	Team            *PlayerTeam             `json:"team"`
	TeamHistory     []PlayerTeamHistoryItem `json:"teamHistory"`
	Stats           PlayerStats             `json:"stats"`
	RecentMatches   []PlayerRecentMatch     `json:"recentMatches"`
	// EloRating / EloGames 是选手个人的 ELO 读数（ELO 归位后 ELO 只记在选手身上）。
	// 与 GET /api/points/players 的 eloRating / eloGames 同一口径：
	// 0 分回落到起评分、展示保留两位小数，见 service/elo.go 的 playerEloSnapshot。
	EloRating float64 `json:"eloRating"`
	EloGames  int     `json:"eloGames"`
	// MatchLegends 是比赛里用得最多的传奇（裁判录分时记的，最多 3 个，按局数从多到少）。
	MatchLegends []PlayerLegendStat `json:"matchLegends"`
}

// playerTeamRow 是选手卡片用的「在队记录」行：team_members JOIN teams。
type playerTeamRow struct {
	TeamID   string           `gorm:"column:team_id"`
	Name     string           `gorm:"column:name"`
	Tag      string           `gorm:"column:tag"`
	LogoURL  string           `gorm:"column:logo_url"`
	Role     model.MemberRole `gorm:"column:role"`
	JoinedAt time.Time        `gorm:"column:joined_at"`
}

// playerMatchRow 是选手战绩聚合的最小输入单元：
// match_results JOIN matches JOIN tournaments 的一行。
type playerMatchRow struct {
	MatchID         string    `gorm:"column:match_id"`
	TournamentID    string    `gorm:"column:tournament_id"`
	TournamentTitle string    `gorm:"column:tournament_title"`
	MatchNumber     int       `gorm:"column:match_number"`
	MapName         string    `gorm:"column:map_name"`
	TeamID          string    `gorm:"column:team_id"`
	Placement       int       `gorm:"column:placement"`
	Kills           int       `gorm:"column:kills"`
	Points          int       `gorm:"column:points"`
	CreatedAt       time.Time `gorm:"column:created_at"`
}

// playerEloHistoryRow 是 ELO 走势的取数行：elo_histories LEFT JOIN tournaments。
//
// 可空列全部在 SQL 里 COALESCE：LEFT JOIN 不到标题、旧版「大厅合并结算」
// 留下的 match_id 为 NULL 的历史行，直接扫进 string 会报 NULL 转换错误。
type playerEloHistoryRow struct {
	RatingAfter     float64   `gorm:"column:rating_after"`
	Delta           float64   `gorm:"column:delta"`
	CreatedAt       time.Time `gorm:"column:created_at"`
	TournamentTitle string    `gorm:"column:tournament_title"`
	MatchID         string    `gorm:"column:match_id"`
}

// PlayerProfile 返回公开选手卡片。
func (s *Service) PlayerProfile(userID string) (*PlayerProfile, error) {
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("选手不存在")
		}
		return nil, err
	}

	profile := &PlayerProfile{
		UserID:          user.ID,
		Username:        user.Username,
		AvatarURL:       user.AvatarURL,
		EAID:            user.EAID,
		RankTier:        string(user.RankTier),
		RankTierLabel:   user.RankTier.Label(),
		Bio:             user.Bio,
		FavoriteLegends: nonNilStrings(user.FavoriteLegends),
		PreferredRoles:  nonNilStrings(user.PreferredRoles),
		CreatedAt:       user.CreatedAt,
		// 空切片而不是 nil：JSON 输出 []，前端按数组遍历不会崩。
		TeamHistory:   make([]PlayerTeamHistoryItem, 0),
		RecentMatches: make([]PlayerRecentMatch, 0),
	}
	// ELO 记在选手身上，与所在战队无关：无队选手同样有个人 Elo。
	profile.EloRating, profile.EloGames = playerEloSnapshot(&user)

	matchLegends, err := s.playerMatchLegends(user.ID)
	if err != nil {
		return nil, err
	}
	profile.MatchLegends = matchLegends

	// 队伍与队伍历史：一次 JOIN 取全并按 joined_at 倒序，第一行就是「最近加入的队伍」。
	memberships, err := s.loadPlayerMemberships(user.ID)
	if err != nil {
		return nil, err
	}
	for i, m := range memberships {
		profile.TeamHistory = append(profile.TeamHistory, PlayerTeamHistoryItem{
			TeamID:   m.TeamID,
			Name:     m.Name,
			Tag:      m.Tag,
			LogoURL:  m.LogoURL,
			Role:     string(m.Role),
			JoinedAt: m.JoinedAt,
			Current:  true,
		})
		if i == 0 {
			profile.Team = &PlayerTeam{
				TeamID:  m.TeamID,
				Name:    m.Name,
				Tag:     m.Tag,
				LogoURL: m.LogoURL,
				Role:    string(m.Role),
			}
		}
	}

	// 战绩按「所在战队」归属；无队选手没有可归属的战绩，直接给全零统计。
	teamIDs := make([]string, 0, len(memberships))
	for _, m := range memberships {
		teamIDs = append(teamIDs, m.TeamID)
	}
	var rows []playerMatchRow
	if len(teamIDs) > 0 {
		rows, err = s.loadPlayerMatchRows(teamIDs)
		if err != nil {
			return nil, err
		}
	}
	profile.Stats = buildPlayerStats(rows)
	profile.RecentMatches = buildRecentMatches(rows, recentMatchesLimit)
	return profile, nil
}

// PlayerEloHistory 返回选手最近的 ELO 走势（按结算时间升序，可直接画折线）。
//
// 公开只读，与选手卡片同权限：Elo 记在选手身上、与战队无关，无队选手同样有走势。
// limit 缺省 20、上限 50；非法值（<=0 或超上限）一律归一而不报 400 ——
// 折线少几个点，好过整个接口失败。
func (s *Service) PlayerEloHistory(userID string, limit int) (*PlayerEloHistory, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, NotFound("选手不存在")
	}
	// 先挡非法 uuid：直接塞进 WHERE 会让 Postgres 报 uuid 类型错误、变成 500；
	// 而「这个 id 没有对应的选手」对外就是同一个 404。
	if _, err := uuid.Parse(userID); err != nil {
		return nil, NotFound("选手不存在")
	}

	var user model.User
	if err := s.DB.Select("id").First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("选手不存在")
		}
		return nil, err
	}

	rows := make([]playerEloHistoryRow, 0, eloHistoryMaxLimit)
	err := s.DB.Table("elo_histories AS eh").
		Select(`COALESCE(eh.rating_after, 0) AS rating_after,
		        COALESCE(eh.delta, 0) AS delta,
		        eh.created_at AS created_at,
		        COALESCE(t.title, '') AS tournament_title,
		        COALESCE(eh.match_id::text, '') AS match_id`).
		// LEFT JOIN 而不是 JOIN：赛事被删 / 联表不到标题时，这一局的分数仍要还给选手，
		// 不能因为「标题没了」就把整段历史吞掉。
		Joins("LEFT JOIN tournaments t ON t.id = eh.tournament_id").
		Where("eh.user_id = ?", userID).
		// 取最近 N 条：走势随赛季无限增长，一次不该把全部历史读进内存；
		// 升序整理与「保留最近 N 条」的截断在 buildEloHistory 里统一做一次（纯函数可测）。
		Order("eh.created_at DESC, eh.id DESC").
		Limit(normalizeEloHistoryLimit(limit)).
		Scan(&rows).Error
	if err != nil {
		return nil, ErrFromDB(err, "读取 ELO 走势失败")
	}
	return &PlayerEloHistory{Items: buildEloHistory(rows, limit)}, nil
}

// loadPlayerMemberships 读取该用户全部在队记录（含战队资料），按加入时间倒序。
func (s *Service) loadPlayerMemberships(userID string) ([]playerTeamRow, error) {
	rows := make([]playerTeamRow, 0, 2)
	err := s.DB.Table("team_members").
		Select("team_members.team_id, team_members.role, team_members.joined_at, teams.name, teams.tag, teams.logo_url").
		Joins("JOIN teams ON teams.id = team_members.team_id").
		Where("team_members.user_id = ?", userID).
		Order("team_members.joined_at DESC, team_members.id DESC").
		Scan(&rows).Error
	return rows, err
}

// loadPlayerMatchRows 读取这些队伍的全部已录成绩。
// JOIN matches / tournaments 只为拿排序与展示字段（match_number / map_name / created_at / title）。
func (s *Service) loadPlayerMatchRows(teamIDs []string) ([]playerMatchRow, error) {
	rows := make([]playerMatchRow, 0, 32)
	err := s.DB.Table("match_results AS mr").
		Select(`m.id AS match_id, m.tournament_id AS tournament_id, t.title AS tournament_title,
		        m.match_number AS match_number, m.map_name AS map_name, m.created_at AS created_at,
		        mr.team_id AS team_id, mr.placement AS placement, mr.kills AS kills, mr.points AS points`).
		Joins("JOIN matches m ON m.id = mr.match_id").
		Joins("JOIN tournaments t ON t.id = m.tournament_id").
		Where("mr.team_id IN ?", teamIDs).
		Scan(&rows).Error
	return rows, err
}

// buildPlayerStats 把战绩行集聚合成统计卡（纯函数）。
//
// 聚合放在 Go 而不是 SQL：同一份行集同时喂 stats 与 recentMatches，
// 聚合口径只有一份可测的实现；SQL 只负责取数。口径与积分中心（points.go aggregateTeams）一致：
// 击杀/积分直接求和；场次按去重后的 match_id 计数；吃鸡次数 = 名次为 1 的场次数；
// 最佳名次取历史最小值（名次越小越好）。
func buildPlayerStats(rows []playerMatchRow) PlayerStats {
	stats := PlayerStats{Rank: 0}
	seenMatches := make(map[string]bool, len(rows))
	for _, row := range rows {
		if row.MatchID == "" || row.TeamID == "" {
			continue // 防御脏行：缺主键的行不计入，避免污染累计
		}
		stats.Kills += row.Kills
		stats.Points += row.Points
		if row.Placement == 1 {
			stats.Wins++
		}
		if row.Placement > 0 && (stats.BestPlacement == 0 || row.Placement < stats.BestPlacement) {
			stats.BestPlacement = row.Placement
		}
		if !seenMatches[row.MatchID] {
			seenMatches[row.MatchID] = true
			stats.Matches++
		}
	}
	return stats
}

// buildRecentMatches 组装最近战绩（纯函数）：
// 按比赛时间倒序、同时刻按局号倒序；key 用 matchID:teamID 保证 React 列表 key 唯一
// （同一个人在不同队伍的同一场比赛会产生两条记录，只按 matchID 会撞 key）。
func buildRecentMatches(rows []playerMatchRow, limit int) []PlayerRecentMatch {
	if limit <= 0 {
		limit = recentMatchesLimit
	}
	sorted := make([]playerMatchRow, len(rows))
	copy(sorted, rows)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, b := sorted[i], sorted[j]
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.After(b.CreatedAt)
		}
		if a.MatchNumber != b.MatchNumber {
			return a.MatchNumber > b.MatchNumber
		}
		return a.MatchID < b.MatchID
	})
	if len(sorted) > limit {
		sorted = sorted[:limit]
	}
	items := make([]PlayerRecentMatch, 0, len(sorted))
	for _, row := range sorted {
		playedAt := row.CreatedAt
		items = append(items, PlayerRecentMatch{
			Key:             row.MatchID + ":" + row.TeamID,
			TournamentID:    row.TournamentID,
			TournamentTitle: row.TournamentTitle,
			MatchNumber:     row.MatchNumber,
			MapName:         mapDisplayName(row.MapName),
			Placement:       row.Placement,
			Kills:           row.Kills,
			Points:          row.Points,
			PlayedAt:        &playedAt,
		})
	}
	return items
}

// buildEloHistory 把行集整理成「按时间升序」的走势（纯函数）。
//
// 先全量升序、再从尾部取 limit 条：先截断再排序会把最旧的点留在图上、
// 把最近的分丢掉 —— 折线的语义是「最近 N 局怎么走」，必须按时间从左到右
// 且只保留最近的 N 个点，这两个口径在这里一次定死，调用方只负责取数。
func buildEloHistory(rows []playerEloHistoryRow, limit int) []PlayerEloHistoryItem {
	limit = normalizeEloHistoryLimit(limit)
	sorted := make([]playerEloHistoryRow, len(rows))
	copy(sorted, rows)
	sort.SliceStable(sorted, func(i, j int) bool {
		if !sorted[i].CreatedAt.Equal(sorted[j].CreatedAt) {
			return sorted[i].CreatedAt.Before(sorted[j].CreatedAt)
		}
		// 同一时刻的并列行（旧版大厅合并结算一次写多行）按 matchId 兜底：
		// 顺序每次必须一致，否则前端折线每刷新一次就抖一次。
		return sorted[i].MatchID < sorted[j].MatchID
	})
	if len(sorted) > limit {
		sorted = sorted[len(sorted)-limit:]
	}
	items := make([]PlayerEloHistoryItem, 0, len(sorted))
	for _, row := range sorted {
		items = append(items, PlayerEloHistoryItem{
			// 与选手卡片同一展示精度（见 elo.go 的 roundElo / playerEloSnapshot）：
			// 折线最后一个点必须和卡片上的 eloRating 显示成同一个数。
			RatingAfter:     roundElo(row.RatingAfter),
			Delta:           roundElo(row.Delta),
			CreatedAt:       row.CreatedAt,
			TournamentTitle: row.TournamentTitle,
			MatchID:         row.MatchID,
		})
	}
	return items
}

// normalizeEloHistoryLimit 统一走势条数：默认 20、上限 50；非法值（<=0）按默认。
func normalizeEloHistoryLimit(limit int) int {
	if limit <= 0 {
		return eloHistoryDefaultLimit
	}
	if limit > eloHistoryMaxLimit {
		return eloHistoryMaxLimit
	}
	return limit
}

// nonNilStrings 保证 JSON 输出为 [] 而不是 null：前端契约里
// favoriteLegends / preferredRoles 是数组类型，null 会让遍历直接崩。
func nonNilStrings(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

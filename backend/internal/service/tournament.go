package service

import (
	"errors"
	"fmt"
	"math/rand"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	checkinLead     = 30 * time.Minute
	checkinCutoff   = 5 * time.Minute
	promotionCutoff = 1 * time.Minute
)

type CreateTournamentInput struct {
	Title               string    `json:"title"`
	Description         string    `json:"description"`
	CoverURL            string    `json:"coverUrl"`
	StartsAt            time.Time `json:"startsAt"`
	MaxTeams            int       `json:"maxTeams"`
	Format              string    `json:"format"`
	Division            string    `json:"division"`
	MatchPointThreshold int       `json:"matchPointThreshold"`
	KillsCapPerMatch    int       `json:"killsCapPerMatch"`
	TotalMatches        int       `json:"totalMatches"`
	CustomPoints        []int     `json:"customPoints"`
	RoomCode            string    `json:"roomCode"`
}

// TournamentPatch 是后台 PATCH 赛事的入参：全部字段可选，只改传了的。
type TournamentPatch struct {
	Title               *string    `json:"title"`
	Description         *string    `json:"description"`
	CoverURL            *string    `json:"coverUrl"`
	StartsAt            *time.Time `json:"startsAt"`
	MaxTeams            *int       `json:"maxTeams"`
	Format              *string    `json:"format"`
	Status              *string    `json:"status"`
	Division            *string    `json:"division"`
	RoomCode            *string    `json:"roomCode"`
	TotalMatches        *int       `json:"totalMatches"`
	KillsCapPerMatch    *int       `json:"killsCapPerMatch"`
	MatchPointThreshold *int       `json:"matchPointThreshold"`
	DropMap             *string    `json:"dropMap"`
	DropMode            *string    `json:"dropMode"`
}

// RegistrationView 是报名名单的一行。
// contactQq / lastRankScreenshotUrl / seasonBadges / roster 属于报名资料，
// 只有提交者本人的 myRegistration 与后台接口会填充，公开列表一律为空值。
type RegistrationView struct {
	ID                    string              `json:"id"`
	Status                string              `json:"status"`
	WaitlistPos           int                 `json:"waitlistPos"`
	IsCheckedIn           bool                `json:"isCheckedIn"`
	CreatedAt             time.Time           `json:"createdAt"`
	Team                  *TeamBrief          `json:"team"`
	TeamSize              int                 `json:"teamSize"`
	TotalPoints           int                 `json:"totalPoints"`
	Rank                  int                 `json:"rank"`
	ContactQQ             string              `json:"contactQq"`
	LastRankScreenshotURL string              `json:"lastRankScreenshotUrl"`
	SeasonBadges          []string            `json:"seasonBadges"`
	Roster                []model.RosterEntry `json:"roster"`
}

// RegistrationInput 是报名表单提交的完整资料（POST /tournaments/:id/register 的 body）。
// Roster 为空时后端回落到队伍成员快照，因此旧客户端只传 teamId 依然能被正确校验。
type RegistrationInput struct {
	TeamID                string              `json:"teamId"`
	ContactQQ             string              `json:"contactQq"`
	LastRankScreenshotURL string              `json:"lastRankScreenshotUrl"`
	SeasonBadges          []string            `json:"seasonBadges"`
	Roster                []model.RosterEntry `json:"roster"`
}

type TournamentView struct {
	ID                  string            `json:"id"`
	Slug                string            `json:"slug"`
	Title               string            `json:"title"`
	Description         string            `json:"description"`
	CoverURL            string            `json:"coverUrl"`
	StartsAt            time.Time         `json:"startsAt"`
	CheckinOpensAt      time.Time         `json:"checkinOpensAt"`
	CheckinClosesAt     time.Time         `json:"checkinClosesAt"`
	MaxTeams            int               `json:"maxTeams"`
	Format              string            `json:"format"`
	Division            string            `json:"division"`
	MatchPointThreshold int               `json:"matchPointThreshold"`
	KillsCapPerMatch    int               `json:"killsCapPerMatch"`
	TotalMatches        int               `json:"totalMatches"`
	DropMap             string            `json:"dropMap"`
	DropMode            string            `json:"dropMode"`
	Status              string            `json:"status"`
	ConfirmedCount      int               `json:"confirmedCount"`
	WaitlistCount       int               `json:"waitlistCount"`
	RegisteredCount     int               `json:"registeredCount"`
	RoundsPlayed        int               `json:"roundsPlayed"`
	Champion            *TeamBrief        `json:"champion,omitempty"`
	RoomCodeUnlocked    bool              `json:"roomCodeUnlocked"`
	MyRegistration      *RegistrationView `json:"myRegistration,omitempty"`
	CreatedAt           time.Time         `json:"createdAt"`
}

// CreateTournament 管理员建赛。
func (s *Service) CreateTournament(adminID string, in CreateTournamentInput) (*TournamentView, error) {
	title := strings.TrimSpace(in.Title)
	if len([]rune(title)) < 4 || len([]rune(title)) > 60 {
		return nil, BadRequest("赛事标题需为 4-60 个字符")
	}
	startsAt := in.StartsAt.UTC()
	if startsAt.IsZero() {
		return nil, BadRequest("请选择开赛时间")
	}
	if startsAt.Before(time.Now().UTC().Add(10 * time.Minute)) {
		return nil, BadRequest("开赛时间至少需在 10 分钟之后")
	}
	maxTeams := in.MaxTeams
	if maxTeams == 0 {
		maxTeams = 20
	}
	if maxTeams < 2 || maxTeams > 20 {
		return nil, BadRequest("队伍上限需在 2-20 之间")
	}
	format := model.Format(in.Format)
	if in.Format == "" {
		format = model.FormatPoints
	}
	if format != model.FormatPoints && format != model.FormatMatchPoint {
		return nil, BadRequest("未知赛制")
	}
	totalMatches := in.TotalMatches
	if totalMatches == 0 {
		totalMatches = 6
	}
	if totalMatches < 1 || totalMatches > 20 {
		return nil, BadRequest("总局数需在 1-20 之间")
	}
	division, err := normalizeDivision(in.Division)
	if err != nil {
		return nil, err
	}
	threshold := in.MatchPointThreshold
	if format == model.FormatMatchPoint {
		if threshold == 0 {
			threshold = 50
		}
		if threshold < 10 || threshold > 200 {
			return nil, BadRequest("赛点门槛需在 10-200 之间")
		}
	}
	if in.KillsCapPerMatch < 0 || in.KillsCapPerMatch > 30 {
		return nil, BadRequest("单局击杀上限需在 0-30 之间（0 表示不封顶）")
	}
	custom := model.IntList(nil)
	if len(in.CustomPoints) > 0 {
		if len(in.CustomPoints) != 20 {
			return nil, BadRequest("自定义分表需要恰好 20 个名次分")
		}
		for _, p := range in.CustomPoints {
			if p < 0 || p > 100 {
				return nil, BadRequest("自定义名次分需在 0-100 之间")
			}
		}
		custom = model.IntList(in.CustomPoints)
	}

	tournament := &model.Tournament{
		ID:                  uuid.NewString(),
		Slug:                s.uniqueSlug(title),
		Title:               title,
		Description:         strings.TrimSpace(in.Description),
		CoverURL:            strings.TrimSpace(in.CoverURL),
		StartsAt:            startsAt,
		CheckinOpensAt:      startsAt.Add(-checkinLead),
		CheckinClosesAt:     startsAt.Add(-checkinCutoff),
		MaxTeams:            maxTeams,
		Format:              format,
		Division:            division,
		MatchPointThreshold: threshold,
		KillsCapPerMatch:    in.KillsCapPerMatch,
		TotalMatches:        totalMatches,
		CustomPoints:        custom,
		RoomCode:            strings.TrimSpace(in.RoomCode),
		DropMap:             defaultDropMap,
		Status:              model.TStatusRegistering,
		CreatedBy:           adminID,
	}
	if err := s.DB.Create(tournament).Error; err != nil {
		return nil, err
	}
	s.InvalidateTournaments(tournament.ID)
	view, _, err := s.TournamentDetail(tournament.ID, "")
	return view, err
}

func (s *Service) uniqueSlug(title string) string {
	base := slugify(title)
	if base == "" {
		base = "cup"
	}
	if len(base) > 48 {
		base = base[:48]
	}
	for i := 0; i < 8; i++ {
		var count int64
		candidate := fmt.Sprintf("%s-%04d", base, rand.Intn(9000)+1000)
		if err := s.DB.Model(&model.Tournament{}).Where("slug = ?", candidate).Count(&count).Error; err != nil {
			return candidate
		}
		if count == 0 {
			return candidate
		}
	}
	return fmt.Sprintf("%s-%d", base, time.Now().Unix())
}

func slugify(raw string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(raw) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			lastDash = false
		case r == '-' || r == '_' || r == ' ':
			if !lastDash && b.Len() > 0 {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}
	return strings.Trim(b.String(), "-")
}

// normalizeDivision 校验并归一化赛事组别；空值回落为默认的 challenger。
func normalizeDivision(raw string) (model.Division, error) {
	d := model.Division(strings.ToLower(strings.TrimSpace(raw)))
	if d == "" {
		return model.DivisionChallenger, nil
	}
	if !d.Valid() {
		return "", BadRequest("未知赛事组别：%s（可选 %s / %s / %s）",
			raw, model.DivisionElite, model.DivisionChallenger, model.DivisionRookie)
	}
	return d, nil
}

// divisionFilter 解析查询串里的组别过滤：空或 all 表示不筛选。
func divisionFilter(raw string) (model.Division, bool, error) {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" || v == "all" {
		return "", false, nil
	}
	d := model.Division(v)
	if !d.Valid() {
		return "", false, BadRequest("未知组别：%s（可选 all / %s / %s / %s）",
			raw, model.DivisionElite, model.DivisionChallenger, model.DivisionRookie)
	}
	return d, true, nil
}

// divisionOrDefault 给历史空值兜底，避免前端拿到空字符串。
func divisionOrDefault(d model.Division) string {
	if d == "" {
		return string(model.DivisionChallenger)
	}
	return string(d)
}

// UpdateTournament 管理员更新赛事：状态 / 组别 / 局数 / 房间码 / 基本信息 / 跳点参数。
//
// 所有字段都是可选的，只有出现了才写库；startsAt 变化会按同一套规则重算签到窗口，
// 否则改了开赛时间而签到窗口还停在旧时间，签到要么提前开、要么永远开不了。
func (s *Service) UpdateTournament(adminID, tournamentID string, patch TournamentPatch) (*TournamentView, error) {
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", tournamentID).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	updates := map[string]any{}
	if patch.Status != nil {
		next := model.TournamentStatus(*patch.Status)
		switch next {
		case model.TStatusRegistering, model.TStatusCheckin, model.TStatusOngoing, model.TStatusFinished, model.TStatusCancelled:
		default:
			return nil, BadRequest("未知赛事状态")
		}
		updates["status"] = next
		if next == model.TStatusCancelled {
			updates["champion_team_id"] = ""
		}
	}
	if patch.RoomCode != nil {
		updates["room_code"] = strings.TrimSpace(*patch.RoomCode)
	}
	if patch.Division != nil {
		division, err := normalizeDivision(*patch.Division)
		if err != nil {
			return nil, err
		}
		updates["division"] = division
	}
	if patch.TotalMatches != nil {
		if *patch.TotalMatches < 1 || *patch.TotalMatches > 20 {
			return nil, BadRequest("总局数需在 1-20 之间")
		}
		updates["total_matches"] = *patch.TotalMatches
	}
	if patch.MatchPointThreshold != nil {
		if *patch.MatchPointThreshold < 10 || *patch.MatchPointThreshold > 200 {
			return nil, BadRequest("赛点门槛需在 10-200 之间")
		}
		updates["match_point_threshold"] = *patch.MatchPointThreshold
	}
	if patch.Title != nil {
		title := strings.TrimSpace(*patch.Title)
		if len([]rune(title)) < 4 || len([]rune(title)) > 60 {
			return nil, BadRequest("赛事标题需为 4-60 个字符")
		}
		updates["title"] = title
	}
	if patch.Description != nil {
		updates["description"] = strings.TrimSpace(*patch.Description)
	}
	if patch.CoverURL != nil {
		updates["cover_url"] = strings.TrimSpace(*patch.CoverURL)
	}
	if patch.StartsAt != nil {
		startsAt := patch.StartsAt.UTC()
		if startsAt.IsZero() {
			return nil, BadRequest("请选择开赛时间")
		}
		updates["starts_at"] = startsAt
		updates["checkin_opens_at"] = startsAt.Add(-checkinLead)
		updates["checkin_closes_at"] = startsAt.Add(-checkinCutoff)
	}
	if patch.MaxTeams != nil {
		if *patch.MaxTeams < 2 || *patch.MaxTeams > 20 {
			return nil, BadRequest("队伍上限需在 2-20 之间")
		}
		updates["max_teams"] = *patch.MaxTeams
	}
	if patch.Format != nil {
		format := model.Format(strings.ToLower(strings.TrimSpace(*patch.Format)))
		if format != model.FormatPoints && format != model.FormatMatchPoint {
			return nil, BadRequest("未知赛制（可选 points / match_point）")
		}
		updates["format"] = format
	}
	if patch.KillsCapPerMatch != nil {
		if *patch.KillsCapPerMatch < 0 || *patch.KillsCapPerMatch > 30 {
			return nil, BadRequest("单局击杀上限需在 0-30 之间（0 表示不封顶）")
		}
		updates["kills_cap_per_match"] = *patch.KillsCapPerMatch
	}
	if patch.DropMap != nil {
		key, err := normalizeDropMap(*patch.DropMap)
		if err != nil {
			return nil, err
		}
		updates["drop_map"] = key
	}
	if patch.DropMode != nil {
		mode, err := normalizeDropMode(*patch.DropMode)
		if err != nil {
			return nil, err
		}
		updates["drop_mode"] = mode
		// 换模式等于换顺序：清掉旧顺序，下次打开跳点板按新模式重排。
		updates["drop_order"] = model.StringList{}
	}
	if len(updates) > 0 {
		if err := s.DB.Model(&t).Updates(updates).Error; err != nil {
			return nil, err
		}
	}
	// 状态 / 组别 / 局数 / 房间码都会改变列表与详情，创建与取消同走这一条失效路径。
	s.InvalidateTournaments(tournamentID)
	view, _, err := s.TournamentDetail(tournamentID, adminID)
	if err != nil {
		return nil, err
	}
	s.publish(tournamentID, "tournament", view)
	return view, nil
}

// deletableTournamentStatus 判断赛事是否允许硬删除。
// 只有 draft / registering 可以删：这两种状态还没有比赛记录与房间码，
// 删掉不会丢成绩；一旦进入 checkin 之后就必须走 cancelled，保留历史。
func deletableTournamentStatus(status model.TournamentStatus) bool {
	return status == model.TStatusDraft || status == model.TStatusRegistering
}

// DeleteTournament 硬删除赛事（admin / maintainer）。
//
// 之所以只允许 draft / registering：这两种状态下没有任何成绩，
// 事务里把报名、选点、观战一并清掉即可；checkin 之后删会连成绩一起抹掉，
// 积分榜的历史就断了，因此一律 409 并提示改用取消。
func (s *Service) DeleteTournament(actor *model.User, tournamentID string) error {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return err
	}
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return err
	}
	if !deletableTournamentStatus(t.Status) {
		return Conflict("只有 draft / registering 状态的赛事可以删除（当前 %s），其它状态请改为取消", t.Status)
	}

	// 先记下报名队伍，事务提交后同步名额系统。
	var teamIDs []string
	if err := s.DB.Model(&model.Registration{}).
		Where("tournament_id = ?", t.ID).Pluck("team_id", &teamIDs).Error; err != nil {
		return err
	}

	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.MatchResult{}).Error; err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.Match{}).Error; err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.Registration{}).Error; err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.DropPick{}).Error; err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.SpectatorApplication{}).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", t.ID).Delete(&model.Tournament{}).Error
	})
	if err != nil {
		return ErrFromDB(err, "删除赛事失败")
	}

	for _, teamID := range teamIDs {
		_, _ = s.Alloc.Remove(s.ctx(), t.ID, teamID)
	}
	s.InvalidateTournaments(t.ID)
	s.publish(t.ID, "tournament", map[string]any{"tournamentId": t.ID, "deleted": true})
	return nil
}

type countResult struct {
	TournamentID string
	Status       model.RegistrationStatus
	Total        int
}

func (s *Service) countsFor(tournamentIDs []string) (map[string][3]int, error) {
	out := map[string][3]int{}
	if len(tournamentIDs) == 0 {
		return out, nil
	}
	var rows []countResult
	err := s.DB.Model(&model.Registration{}).
		Select("tournament_id, status, COUNT(*) AS total").
		Where("tournament_id IN ?", tournamentIDs).
		Group("tournament_id, status").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		entry := out[row.TournamentID]
		switch row.Status {
		case model.RegConfirmed:
			entry[0] += row.Total
		case model.RegWaitlist:
			entry[1] += row.Total
		case model.RegPending:
			entry[2] += row.Total
		}
		out[row.TournamentID] = entry
	}
	return out, nil
}

// 赛事列表分页：默认 limit=50 / offset=0，与历史行为一致（旧前端不传参数）。
const (
	defaultTournamentLimit = 50
	maxTournamentLimit     = 50
	maxTournamentOffset    = 1000
)

// normalizeTournamentPage 归一化分页参数：limit 缺省/非法按 50，上限 50；offset 夹到 0-1000。
func normalizeTournamentPage(limit, offset int) (int, int) {
	if limit <= 0 {
		limit = defaultTournamentLimit
	}
	if limit > maxTournamentLimit {
		limit = maxTournamentLimit
	}
	if offset < 0 {
		offset = 0
	}
	if offset > maxTournamentOffset {
		offset = maxTournamentOffset
	}
	return limit, offset
}

// ListTournaments 按状态与组别列出赛事（空状态 = 全部非草稿赛事；空组别 / all = 不筛组别）。
// 保持旧签名：等价于分页的第一页。
func (s *Service) ListTournaments(status, division string) ([]*TournamentView, error) {
	return s.ListTournamentsPage(status, division, 0, 0)
}

// ListTournamentsPage 是带可选分页的赛事列表。
// 结果按「状态 + 组别 + limit + offset」缓存 5s；写操作通过 InvalidateTournaments 让版本号 +1。
func (s *Service) ListTournamentsPage(status, division string, limit, offset int) ([]*TournamentView, error) {
	limit, offset = normalizeTournamentPage(limit, offset)
	// 先 trim 再拼 key：key 与 SQL 必须用同一个值，否则 " registering " 和 "registering"
	// 会落到同一个 key 上（一个查不到数据、一个有数据），等于缓存投毒。
	status = strings.TrimSpace(status)
	filter, hasDivision, err := divisionFilter(division)
	if err != nil {
		return nil, err
	}

	cacheKey := ""
	if s.cacheOn() {
		cacheKey = s.listCacheKey(status, divisionLabel(division), limit, offset)
		var cached []*TournamentView
		if s.Cache.GetJSON(s.ctx(), cacheKey, &cached) {
			return cached, nil
		}
	}

	var tournaments []model.Tournament
	query := s.DB.Model(&model.Tournament{})
	if status == "" {
		query = query.Where("status NOT IN ?", []model.TournamentStatus{model.TStatusDraft, model.TStatusCancelled})
	} else {
		query = query.Where("status = ?", status)
	}
	if hasDivision {
		query = query.Where("division = ?", filter)
	}
	if err := query.Order("starts_at ASC").Limit(limit).Offset(offset).Find(&tournaments).Error; err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(tournaments))
	for i := range tournaments {
		ids = append(ids, tournaments[i].ID)
	}
	counts, err := s.countsFor(ids)
	if err != nil {
		return nil, err
	}
	champions, err := s.championBriefs(tournaments)
	if err != nil {
		return nil, err
	}
	rounds, err := s.roundsFor(ids)
	if err != nil {
		return nil, err
	}

	views := make([]*TournamentView, 0, len(tournaments))
	for i := range tournaments {
		t := &tournaments[i]
		c := counts[t.ID]
		views = append(views, &TournamentView{
			ID:                  t.ID,
			Slug:                t.Slug,
			Title:               t.Title,
			Description:         t.Description,
			CoverURL:            t.CoverURL,
			StartsAt:            t.StartsAt,
			CheckinOpensAt:      t.CheckinOpensAt,
			CheckinClosesAt:     t.CheckinClosesAt,
			MaxTeams:            t.MaxTeams,
			Format:              string(t.Format),
			Division:            divisionOrDefault(t.Division),
			MatchPointThreshold: t.MatchPointThreshold,
			KillsCapPerMatch:    t.KillsCapPerMatch,
			TotalMatches:        t.TotalMatches,
			DropMap:             dropMapKey(t.DropMap),
			DropMode:            string(dropModeOrDefault(t.DropMode)),
			Status:              string(t.Status),
			ConfirmedCount:      c[0],
			WaitlistCount:       c[1],
			RegisteredCount:     c[0] + c[1],
			RoundsPlayed:        rounds[t.ID],
			Champion:            champions[t.ID],
			CreatedAt:           t.CreatedAt,
		})
	}
	if cacheKey != "" {
		// 失败静默：缓存写不进去不影响本次响应。
		_ = s.Cache.SetJSON(s.ctx(), cacheKey, views, tournamentListTTL)
	}
	return views, nil
}

func (s *Service) championBriefs(tournaments []model.Tournament) (map[string]*TeamBrief, error) {
	out := map[string]*TeamBrief{}
	ids := make([]string, 0)
	for i := range tournaments {
		if tournaments[i].ChampionTeamID != "" {
			ids = append(ids, tournaments[i].ChampionTeamID)
		}
	}
	if len(ids) == 0 {
		return out, nil
	}
	var teams []model.Team
	if err := s.DB.Where("id IN ?", ids).Find(&teams).Error; err != nil {
		return nil, err
	}
	// 键必须是「赛事 ID」：调用方按 champions[t.ID] 取，这里按队伍 ID 存的话
	// 公开列表的 champion 会永远是 nil（同一个 bug 在 v11 之前就存在，只是冠军场次少）。
	byTeam := make(map[string]*TeamBrief, len(teams))
	for i := range teams {
		byTeam[teams[i].ID] = briefFromTeam(&teams[i])
	}
	for i := range tournaments {
		item := tournaments[i]
		if item.ChampionTeamID == "" {
			continue
		}
		// 队伍被删过就给 nil，与 TournamentDetail 的行为保持一致。
		out[item.ID] = byTeam[item.ChampionTeamID]
	}
	return out, nil
}

func (s *Service) roundsFor(tournamentIDs []string) (map[string]int, error) {
	out := map[string]int{}
	if len(tournamentIDs) == 0 {
		return out, nil
	}
	type roundsRow struct {
		TournamentID string
		Rounds       int
	}
	var rows []roundsRow
	err := s.DB.Table("match_results").
		Select("tournament_id, COUNT(DISTINCT match_id) AS rounds").
		Where("tournament_id IN ?", tournamentIDs).
		Group("tournament_id").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.TournamentID] = row.Rounds
	}
	return out, nil
}

// loadTournament 同时支持 UUID 与 slug 查询，便于前端使用可读 URL。
func (s *Service) loadTournament(identifier string) (*model.Tournament, error) {
	var t model.Tournament
	err := s.DB.Where("id::text = ? OR slug = ?", identifier, identifier).First(&t).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("赛事不存在")
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// tournamentDetailCache 是赛事详情缓存的载荷：公开视图 + 公开报名列表。
type tournamentDetailCache struct {
	Tournament    *TournamentView     `json:"tournament"`
	Registrations []*RegistrationView `json:"registrations"`
}

// TournamentDetail 返回赛事详情与报名列表。
//
// 只有匿名视图（viewerID == ""）走 2s 缓存：该视图不含 QQ / 段位截图 / 徽章 / 阵容，
// 也不含 myRegistration，属于纯公开数据。登录用户一律直查数据库，避免把私人报名资料写进共享缓存。
func (s *Service) TournamentDetail(tournamentID, viewerID string) (*TournamentView, []*RegistrationView, error) {
	if viewerID != "" || !s.cacheOn() {
		return s.tournamentDetail(tournamentID, viewerID)
	}
	key := cacheNSDetail + ":" + tournamentID
	var cached tournamentDetailCache
	if s.Cache.GetJSON(s.ctx(), key, &cached) {
		return cached.Tournament, cached.Registrations, nil
	}
	view, regs, err := s.tournamentDetail(tournamentID, "")
	if err != nil {
		return nil, nil, err
	}
	_ = s.Cache.SetJSON(s.ctx(), key, tournamentDetailCache{Tournament: view, Registrations: regs}, tournamentDetailTTL)
	return view, regs, nil
}

// tournamentDetail 是 TournamentDetail 的直查实现。
func (s *Service) tournamentDetail(tournamentID, viewerID string) (*TournamentView, []*RegistrationView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, nil, err
	}
	tournamentID = t.ID
	counts, err := s.countsFor([]string{t.ID})
	if err != nil {
		return nil, nil, err
	}
	rounds, err := s.roundsFor([]string{t.ID})
	if err != nil {
		return nil, nil, err
	}

	var registrations []model.Registration
	if err := s.DB.Preload("Team").Preload("Team.Members").
		Where("tournament_id = ?", t.ID).
		Order("CASE status WHEN 'confirmed' THEN 0 WHEN 'waitlist' THEN 1 ELSE 2 END, waitlist_pos ASC, created_at ASC").
		Find(&registrations).Error; err != nil {
		return nil, nil, err
	}

	standings, err := s.ComputeStandings(t.ID)
	if err != nil {
		return nil, nil, err
	}
	scoreByTeam := map[string]int{}
	rankByTeam := map[string]int{}
	if standings != nil {
		for _, row := range standings.Rows {
			scoreByTeam[row.TeamID] = row.TotalPoints
			rankByTeam[row.TeamID] = row.Rank
		}
	}

	views := make([]*RegistrationView, 0, len(registrations))
	myTeamIDs := map[string]bool{}
	if viewerID != "" {
		ids, err := s.userTeamIDs(viewerID)
		if err != nil {
			return nil, nil, err
		}
		for _, id := range ids {
			myTeamIDs[id] = true
		}
	}
	c := counts[t.ID]
	view := &TournamentView{
		ID:                  t.ID,
		Slug:                t.Slug,
		Title:               t.Title,
		Description:         t.Description,
		CoverURL:            t.CoverURL,
		StartsAt:            t.StartsAt,
		CheckinOpensAt:      t.CheckinOpensAt,
		CheckinClosesAt:     t.CheckinClosesAt,
		MaxTeams:            t.MaxTeams,
		Format:              string(t.Format),
		Division:            divisionOrDefault(t.Division),
		MatchPointThreshold: t.MatchPointThreshold,
		KillsCapPerMatch:    t.KillsCapPerMatch,
		TotalMatches:        t.TotalMatches,
		DropMap:             dropMapKey(t.DropMap),
		DropMode:            string(dropModeOrDefault(t.DropMode)),
		Status:              string(t.Status),
		ConfirmedCount:      c[0],
		WaitlistCount:       c[1],
		RegisteredCount:     c[0] + c[1],
		RoundsPlayed:        rounds[t.ID],
		RoomCodeUnlocked:    s.roomCodeUnlocked(t),
		CreatedAt:           t.CreatedAt,
	}
	if t.ChampionTeamID != "" {
		var team model.Team
		if err := s.DB.First(&team, "id = ?", t.ChampionTeamID).Error; err == nil {
			view.Champion = briefFromTeam(&team)
		}
	}

	for i := range registrations {
		reg := &registrations[i]
		rv := s.registrationView(reg, false)
		rv.TotalPoints = scoreByTeam[reg.TeamID]
		rv.Rank = rankByTeam[reg.TeamID]
		if myTeamIDs[reg.TeamID] {
			// 自己的报名才带 QQ / 段位截图 / 徽章 / 阵容，公开列表始终是空值。
			mine := s.registrationView(reg, true)
			mine.TotalPoints = rv.TotalPoints
			mine.Rank = rv.Rank
			view.MyRegistration = mine
		}
		views = append(views, rv)
	}
	return view, views, nil
}

func (s *Service) roomCodeUnlocked(t *model.Tournament) bool {
	now := time.Now().UTC()
	if t.Status == model.TStatusOngoing || t.Status == model.TStatusFinished {
		return true
	}
	if t.Status != model.TStatusCheckin {
		return false
	}
	return !now.Before(t.StartsAt.Add(-checkinCutoff))
}

func (s *Service) userTeamIDs(userID string) ([]string, error) {
	var ids []string
	err := s.DB.Model(&model.TeamMember{}).
		Where("user_id = ?", userID).
		Pluck("team_id", &ids).Error
	return ids, err
}

// registrationForUser 找到用户所在战队在某赛事的报名。
func (s *Service) registrationForUser(tournamentID, userID string) (*model.Registration, error) {
	teamIDs, err := s.userTeamIDs(userID)
	if err != nil || len(teamIDs) == 0 {
		return nil, err
	}
	// 一人一队是产品口径，但历史数据可能残留「同一人在多队」的关系。
	// 这里不能直接 First()：没有排序时命中的是哪一条由数据库决定，
	// 可能拿到「自己不是队长」的那支队，签到 / 退赛就会误判成 403。
	var regs []model.Registration
	if err := s.DB.Preload("Team").Preload("Team.Members").
		Where("tournament_id = ? AND team_id IN ?", tournamentID, teamIDs).
		Order("created_at ASC").
		Find(&regs).Error; err != nil {
		return nil, err
	}
	if len(regs) == 0 {
		return nil, nil
	}
	pick := 0
	for i := range regs {
		if regs[i].Team != nil && regs[i].Team.CaptainID == userID {
			pick = i
			break
		}
	}
	return &regs[pick], nil
}

const (
	maxRosterEntries     = 4
	maxSeasonBadges      = 12
	maxScreenshotURLSize = 512
)

// contactQQPattern 限定 QQ 为 5-12 位数字。
var contactQQPattern = regexp.MustCompile(`^[0-9]{5,12}$`)

// RegisterForTournament 是旧版报名入口：只带队伍号，报名资料全部回落到队伍成员快照。
// 新前端请走 RegisterForTournamentWithDetails。
func (s *Service) RegisterForTournament(user *model.User, tournamentID, teamID string) (*RegistrationView, error) {
	return s.RegisterForTournamentWithDetails(user, tournamentID, RegistrationInput{TeamID: teamID})
}

// RegisterForTournamentWithDetails 队长提交报名资料并为满编 3 人小队抢位。
// body 需带 contactQq / lastRankScreenshotUrl / seasonBadges / roster（roster 可为空）。
func (s *Service) RegisterForTournamentWithDetails(user *model.User, tournamentID string, in RegistrationInput) (*RegistrationView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	if t.Status != model.TStatusRegistering {
		return nil, Conflict("当前不在报名阶段")
	}
	if time.Now().UTC().After(t.StartsAt) {
		return nil, Conflict("赛事已开始，无法报名")
	}

	teamID := strings.TrimSpace(in.TeamID)
	if teamID == "" {
		return nil, BadRequest("请选择要报名的战队")
	}
	var team model.Team
	if err := s.DB.Preload("Members.User").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if err := AuthorizeTournamentRegistration(&team, user); err != nil {
		return nil, err
	}
	if countStarters(&team) < maxStartersPerTeam {
		return nil, BadRequest("报名需要 3 名主力到齐（当前 %d/3）", countStarters(&team))
	}

	// 观战 / 参赛互斥（正向）：队里只要有一人已通过本场观战，就不允许整队再报名。
	spectatorCount, err := s.approvedSpectatorsForTeams(t.ID, team.ID)
	if err != nil {
		return nil, err
	}
	if err := AuthorizeRegisterAsParticipant(spectatorCount); err != nil {
		return nil, err
	}

	contactQQ, err := normalizeContactQQ(in.ContactQQ)
	if err != nil {
		return nil, err
	}
	screenshotURL, err := normalizeRankScreenshotURL(in.LastRankScreenshotURL, "上赛季排位段位截图")
	if err != nil {
		return nil, err
	}
	roster, err := buildRegistrationRoster(in.Roster, &team)
	if err != nil {
		return nil, err
	}

	var existing int64
	if err := s.DB.Model(&model.Registration{}).
		Where("tournament_id = ? AND team_id = ?", t.ID, team.ID).
		Count(&existing).Error; err != nil {
		return nil, err
	}
	if existing > 0 {
		return nil, Conflict("该战队已报名本赛事")
	}

	outcome, err := s.Alloc.Reserve(s.ctx(), t.ID, team.ID, t.MaxTeams)
	if err != nil {
		return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
	}

	status := model.RegConfirmed
	if outcome.Status == lobby.StatusWaitlist {
		status = model.RegWaitlist
	}
	reg := &model.Registration{
		ID:                    uuid.NewString(),
		TournamentID:          t.ID,
		TeamID:                team.ID,
		Status:                status,
		WaitlistPos:           outcome.WaitlistPos,
		ContactQQ:             contactQQ,
		LastRankScreenshotURL: screenshotURL,
		SeasonBadges:          normalizeSeasonBadges(in.SeasonBadges),
		Roster:                roster,
	}
	if err := s.DB.Create(reg).Error; err != nil {
		_, _ = s.Alloc.Remove(s.ctx(), t.ID, team.ID)
		return nil, Conflict("报名失败：该战队可能已报名")
	}
	s.syncWaitlistPositions(t.ID)
	reg.Team = &team
	// 报名改变了人数/候补位次，列表与详情都要立刻可见。
	s.InvalidateTournaments(t.ID)

	// 报名结果通知：给队长（提交人）留一条站内消息，失败不影响报名。
	if status == model.RegWaitlist {
		s.notify(user.ID, NotifyWaitlist, "已进入候补",
			fmt.Sprintf("「%s」当前候补第 %d 位，有人退赛或未签到将自动递补。", t.Title, outcome.WaitlistPos),
			"/tournaments/"+t.ID)
	} else {
		s.notify(user.ID, NotifyRegistration, "报名成功",
			fmt.Sprintf("「%s」名额已确认，请在签到窗口内完成签到。", t.Title),
			"/tournaments/"+t.ID)
	}

	s.publish(t.ID, "registration", s.registrationView(reg, false))
	if view, _, err := s.TournamentDetail(t.ID, user.ID); err == nil {
		s.publish(t.ID, "tournament", view)
	}
	return s.registrationView(reg, true), nil
}

// normalizeContactQQ 校验并归一化联系 QQ：必填，5-12 位数字。
func normalizeContactQQ(raw string) (string, error) {
	qq := strings.TrimSpace(raw)
	if qq == "" {
		return "", BadRequest("请填写联系 QQ")
	}
	if !contactQQPattern.MatchString(qq) {
		return "", BadRequest("QQ 号需为 5-12 位数字")
	}
	return qq, nil
}

// normalizeRankScreenshotURL 校验段位截图链接：必填，支持 http(s) 或站内相对路径。
func normalizeRankScreenshotURL(raw, label string) (string, error) {
	url := strings.TrimSpace(raw)
	if url == "" {
		return "", BadRequest("请填写%s链接", label)
	}
	if len(url) > maxScreenshotURLSize {
		return "", BadRequest("%s链接最多 %d 个字符", label, maxScreenshotURLSize)
	}
	lower := strings.ToLower(url)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(url, "/") {
		return "", BadRequest("%s需为 http(s) 开头的图片链接", label)
	}
	return url, nil
}

// normalizeSeasonBadges 清洗赛季徽章：去空白、去重、限制条数。
func normalizeSeasonBadges(raw []string) model.StringList {
	out := make(model.StringList, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		badge := strings.TrimSpace(item)
		if badge == "" || seen[badge] {
			continue
		}
		seen[badge] = true
		out = append(out, badge)
		if len(out) >= maxSeasonBadges {
			break
		}
	}
	return out
}

// buildRegistrationRoster 校验提交的阵容；为空（或只有占位空行）时回落到队伍成员快照。
func buildRegistrationRoster(raw []model.RosterEntry, team *model.Team) ([]model.RosterEntry, error) {
	if len(raw) > maxRosterEntries {
		return nil, BadRequest("报名阵容最多 %d 人", maxRosterEntries)
	}
	roster := make([]model.RosterEntry, 0, maxRosterEntries)
	for _, item := range raw {
		entry := model.RosterEntry{
			Nickname:          strings.TrimSpace(item.Nickname),
			EAID:              strings.TrimSpace(item.EAID),
			RankTier:          strings.TrimSpace(item.RankTier),
			RankScreenshotURL: strings.TrimSpace(item.RankScreenshotURL),
		}
		if entry.Nickname == "" && entry.EAID == "" && entry.RankTier == "" && entry.RankScreenshotURL == "" {
			continue // 前端未填的占位行
		}
		if entry.Nickname == "" {
			return nil, BadRequest("阵容第 %d 位缺少昵称", len(roster)+1)
		}
		if len(entry.Nickname) > 64 || len(entry.EAID) > 64 || len(entry.RankTier) > 32 ||
			len(entry.RankScreenshotURL) > maxScreenshotURLSize {
			return nil, BadRequest("阵容第 %d 位的资料过长", len(roster)+1)
		}
		roster = append(roster, entry)
	}
	if len(roster) == 0 {
		return rosterFromTeamMembers(team), nil
	}
	return roster, nil
}

// rosterFromTeamMembers 用队伍成员快照（昵称 / EA ID / 段位 / 段位截图）填充报名阵容。
// 顺序按「队长 → 主力 → 替补」，最多 4 人。
func rosterFromTeamMembers(team *model.Team) []model.RosterEntry {
	roster := make([]model.RosterEntry, 0, maxRosterEntries)
	if team == nil {
		return roster
	}
	members := make([]model.TeamMember, len(team.Members))
	copy(members, team.Members)
	sort.SliceStable(members, func(i, j int) bool {
		return memberRosterOrder(members[i].Role) < memberRosterOrder(members[j].Role)
	})
	for i := range members {
		entry := model.RosterEntry{}
		if account := members[i].User; account != nil {
			entry.Nickname = account.Username
			entry.EAID = account.EAID
			entry.RankTier = account.RankTier
			entry.RankScreenshotURL = account.RankScreenshotURL
		}
		if entry.Nickname == "" && entry.EAID == "" {
			continue
		}
		roster = append(roster, entry)
		if len(roster) >= maxRosterEntries {
			break
		}
	}
	return roster
}

// memberRosterOrder 决定阵容快照顺序：队长最前，主力其次，替补最后。
func memberRosterOrder(role model.MemberRole) int {
	switch role {
	case model.MemberCaptain:
		return 0
	case model.MemberSub:
		return 2
	default:
		return 1
	}
}

// registrationView 组装报名视图。includePrivate 为 false 时隐去 QQ、段位截图、
// 赛季徽章与阵容等报名资料——公开名单与 SSE 广播都走这条路径。
func (s *Service) registrationView(reg *model.Registration, includePrivate bool) *RegistrationView {
	rv := &RegistrationView{
		ID:           reg.ID,
		Status:       string(reg.Status),
		WaitlistPos:  reg.WaitlistPos,
		IsCheckedIn:  reg.IsCheckedIn,
		CreatedAt:    reg.CreatedAt,
		Team:         briefFromTeam(reg.Team),
		SeasonBadges: []string{},
		Roster:       []model.RosterEntry{},
	}
	if reg.Team != nil {
		rv.TeamSize = len(reg.Team.Members)
	}
	if !includePrivate {
		return rv
	}
	rv.ContactQQ = reg.ContactQQ
	rv.LastRankScreenshotURL = reg.LastRankScreenshotURL
	if len(reg.SeasonBadges) > 0 {
		rv.SeasonBadges = append(rv.SeasonBadges, reg.SeasonBadges...)
	}
	if len(reg.Roster) > 0 {
		rv.Roster = append(rv.Roster, reg.Roster...)
	}
	return rv
}

// WithdrawFromTournament 队长退赛，触发候补自动递补。
func (s *Service) WithdrawFromTournament(user *model.User, tournamentID string) error {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return err
	}
	tournamentID = t.ID
	if t.Status == model.TStatusOngoing || t.Status == model.TStatusFinished {
		return Conflict("赛事已开始，无法退赛")
	}
	reg, err := s.registrationForUser(tournamentID, user.ID)
	if err != nil {
		return err
	}
	if reg == nil {
		return NotFound("你所在的战队没有报名本赛事")
	}
	if !isTeamCaptain(reg.Team, user.ID) {
		return Forbidden("仅队长可操作退赛")
	}

	promoted, allocErr := s.Alloc.Remove(s.ctx(), t.ID, reg.TeamID)
	if allocErr != nil && !errors.Is(allocErr, lobby.ErrNotRegistered) {
		return E(500, "allocator_error", "名额系统繁忙，请稍后重试")
	}
	if err := s.DB.Delete(reg).Error; err != nil {
		return err
	}
	if promoted != "" {
		s.markPromoted(t.ID, promoted, time.Now().UTC())
	}
	s.syncWaitlistPositions(t.ID)
	s.InvalidateTournaments(t.ID)
	s.publish(t.ID, "registration", map[string]any{"tournamentId": t.ID, "withdrawnTeamId": reg.TeamID})
	if view, _, err := s.TournamentDetail(t.ID, user.ID); err == nil {
		s.publish(t.ID, "tournament", view)
	}
	return nil
}

// CheckIn 队长为全队签到。
func (s *Service) CheckIn(user *model.User, tournamentID string) (*RegistrationView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	tournamentID = t.ID
	now := time.Now().UTC()
	if err := AuthorizeCheckinWindow(t, now); err != nil {
		return nil, err
	}
	reg, err := s.registrationForUser(tournamentID, user.ID)
	if err != nil {
		return nil, err
	}
	if err := AuthorizeCheckin(reg, user); err != nil {
		return nil, err
	}
	if reg.IsCheckedIn {
		return s.registrationView(reg, true), nil
	}
	if err := s.DB.Model(&model.Registration{}).Where("id = ?", reg.ID).
		Updates(map[string]any{"is_checked_in": true, "checked_in_at": now}).Error; err != nil {
		return nil, err
	}
	reg.IsCheckedIn = true
	reg.CheckedInAt = &now
	s.InvalidateTournaments(t.ID)
	s.publish(t.ID, "registration", s.registrationView(reg, false))
	if view, _, err := s.TournamentDetail(t.ID, user.ID); err == nil {
		s.publish(t.ID, "tournament", view)
	}
	return s.registrationView(reg, true), nil
}

// RoomCode 返回自定义房间密码；仅 CONFIRMED + CHECKED_IN 的队伍成员可见。
func (s *Service) RoomCode(user *model.User, tournamentID string) (string, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return "", err
	}
	tournamentID = t.ID
	// 管理员（裁判）可直接查看房间码，便于下发与排障。
	if user.Role == model.RoleAdmin {
		if strings.TrimSpace(t.RoomCode) == "" {
			return "", NotFound("房主尚未填写房间码")
		}
		return t.RoomCode, nil
	}
	reg, err := s.registrationForUser(tournamentID, user.ID)
	if err != nil {
		return "", err
	}
	// 已确认 + 已签到 + 已解锁，三条同时满足才给码。
	if err := AuthorizeRoomCode(reg, user, s.roomCodeUnlocked(t)); err != nil {
		return "", err
	}
	if strings.TrimSpace(t.RoomCode) == "" {
		return "", NotFound("房主尚未填写房间码")
	}
	return t.RoomCode, nil
}

// Registrations 返回赛事报名列表（公开信息）：QQ、段位截图、徽章与阵容一律留空。
func (s *Service) Registrations(tournamentID string) ([]*RegistrationView, error) {
	return s.registrations(tournamentID, false)
}

// registrations 组装报名列表。includePrivate 为 true 时附带 QQ / 段位截图 / 徽章 / 阵容，
// 只给后台报名名单（/api/admin/registrations）用。
func (s *Service) registrations(tournamentID string, includePrivate bool) ([]*RegistrationView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	tournamentID = t.ID
	var regs []model.Registration
	if err := s.DB.Preload("Team").Preload("Team.Members").
		Where("tournament_id = ?", tournamentID).
		Order("CASE status WHEN 'confirmed' THEN 0 WHEN 'waitlist' THEN 1 ELSE 2 END, waitlist_pos ASC, created_at ASC").
		Find(&regs).Error; err != nil {
		return nil, err
	}
	views := make([]*RegistrationView, 0, len(regs))
	standings, err := s.ComputeStandings(t.ID)
	if err != nil {
		return nil, err
	}
	scoreByTeam := map[string]int{}
	rankByTeam := map[string]int{}
	if standings != nil {
		for _, row := range standings.Rows {
			scoreByTeam[row.TeamID] = row.TotalPoints
			rankByTeam[row.TeamID] = row.Rank
		}
	}
	for i := range regs {
		view := s.registrationView(&regs[i], includePrivate)
		view.TotalPoints = scoreByTeam[regs[i].TeamID]
		view.Rank = rankByTeam[regs[i].TeamID]
		views = append(views, view)
	}
	// 已确认队伍按积分榜名次排序，候补按位次排序，便于裁判一眼看清阵容。
	sort.SliceStable(views, func(i, j int) bool {
		a, b := views[i], views[j]
		pa, pb := regPriority(a.Status), regPriority(b.Status)
		if pa != pb {
			return pa < pb
		}
		if a.Status == string(model.RegConfirmed) && b.Status == string(model.RegConfirmed) {
			ra, rb := a.Rank, b.Rank
			if ra == 0 {
				ra = 999
			}
			if rb == 0 {
				rb = 999
			}
			if ra != rb {
				return ra < rb
			}
		}
		if a.Status == string(model.RegWaitlist) && b.Status == string(model.RegWaitlist) &&
			a.WaitlistPos != b.WaitlistPos {
			return a.WaitlistPos < b.WaitlistPos
		}
		return a.CreatedAt.Before(b.CreatedAt)
	})
	return views, nil
}

func regPriority(status string) int {
	switch status {
	case string(model.RegConfirmed):
		return 0
	case string(model.RegWaitlist):
		return 1
	default:
		return 2
	}
}

func (s *Service) markPromoted(tournamentID, teamID string, now time.Time) {
	var reg model.Registration
	if err := s.DB.Where("tournament_id = ? AND team_id = ?", tournamentID, teamID).First(&reg).Error; err != nil {
		return
	}
	if reg.Status == model.RegConfirmed && reg.IsCheckedIn {
		return
	}
	// 只有真正从候补转正才发通知，重复递补不会刷屏。
	wasWaitlist := reg.Status != model.RegConfirmed
	if err := s.DB.Model(&reg).Updates(map[string]any{
		"status":        model.RegConfirmed,
		"waitlist_pos":  0,
		"promoted_at":   now,
		"is_checked_in": false,
		"checked_in_at": nil,
	}).Error; err != nil {
		return
	}
	reg.Status = model.RegConfirmed
	reg.WaitlistPos = 0
	reg.PromotedAt = &now
	reg.IsCheckedIn = false
	// 候补转正改变报名状态与人数，列表/详情缓存需失效。
	s.InvalidateTournaments(tournamentID)
	rv := s.registrationView(&reg, false)
	rv.Status = string(model.RegConfirmed)
	s.publish(tournamentID, "registration", rv)

	// 候补转正通知：递补成功后提醒队长尽快签到。
	if wasWaitlist {
		s.notify(s.teamCaptainID(teamID), NotifyPromoted, "候补转正",
			"有正选队伍退赛或未签到，你的队伍已自动递补进入正选，请尽快完成签到。",
			"/tournaments/"+tournamentID)
	}
}

func (s *Service) syncWaitlistPositions(tournamentID string) {
	snap, err := s.Alloc.Snapshot(s.ctx(), tournamentID)
	if err != nil || len(snap.Waitlist) == 0 {
		return
	}
	for i, teamID := range snap.Waitlist {
		s.DB.Model(&model.Registration{}).
			Where("tournament_id = ? AND team_id = ? AND status = ?", tournamentID, teamID, model.RegWaitlist).
			Update("waitlist_pos", i+1)
	}
}

// tournamentRules 生成该赛事的算分规则。
func tournamentRules(t *model.Tournament) scoring.Rules {
	rules := scoring.DefaultRules()
	if len(t.CustomPoints) == 20 {
		rules.PlacePoints = append([]int{}, t.CustomPoints...)
	}
	if t.KillsCapPerMatch > 0 {
		rules.KillCap = t.KillsCapPerMatch
	}
	return rules
}

// StandingsView 是前端实时积分榜的数据结构。
type StandingsView struct {
	TournamentID        string        `json:"tournamentId"`
	Status              string        `json:"status"`
	Format              string        `json:"format"`
	RoundsPlayed        int           `json:"roundsPlayed"`
	MatchPointThreshold int           `json:"matchPointThreshold"`
	TotalMatches        int           `json:"totalMatches"`
	Frozen              bool          `json:"frozen"`
	UpdatedAt           time.Time     `json:"updatedAt"`
	Champion            *TeamBrief    `json:"champion,omitempty"`
	Rows                []scoring.Row `json:"rows"`
}

// ComputeStandings 从数据库重新计算积分榜。
func (s *Service) ComputeStandings(tournamentID string) (*StandingsView, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	tournamentID = t.ID

	var regs []model.Registration
	if err := s.DB.Preload("Team").
		Where("tournament_id = ? AND status = ?", tournamentID, model.RegConfirmed).
		Find(&regs).Error; err != nil {
		return nil, err
	}

	type resultRow struct {
		MatchNumber int
		MapName     string
		TeamID      string
		Placement   int
		Kills       int
	}
	var rows []resultRow
	if err := s.DB.Table("match_results").
		Select("matches.match_number AS match_number, matches.map_name AS map_name, match_results.team_id AS team_id, match_results.placement AS placement, match_results.kills AS kills").
		Joins("JOIN matches ON matches.id = match_results.match_id").
		Where("match_results.tournament_id = ?", tournamentID).
		Order("matches.match_number ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	histories := make([]scoring.TeamHistory, 0, len(regs))
	indexByTeam := map[string]int{}
	for i := range regs {
		team := regs[i].Team
		if team == nil {
			continue
		}
		indexByTeam[team.ID] = len(histories)
		histories = append(histories, scoring.TeamHistory{
			TeamID:  team.ID,
			Name:    team.Name,
			Tag:     team.Tag,
			LogoURL: team.LogoURL,
		})
	}
	teamByID := map[string]*model.Team{}
	for i := range regs {
		if regs[i].Team != nil {
			teamByID[regs[i].TeamID] = regs[i].Team
		}
	}
	for _, row := range rows {
		idx, ok := indexByTeam[row.TeamID]
		if !ok {
			continue
		}
		histories[idx].Matches = append(histories[idx].Matches, scoring.TeamMatch{
			MatchNumber: row.MatchNumber,
			Placement:   row.Placement,
			Kills:       row.Kills,
			MapName:     row.MapName,
		})
	}

	maxMatches := t.TotalMatches
	if t.Format == model.FormatMatchPoint {
		maxMatches = 0
	}
	computed := scoring.Compute(histories, scoring.Options{
		Rules:               tournamentRules(t),
		Format:              scoring.Format(t.Format),
		MatchPointThreshold: t.MatchPointThreshold,
		MaxMatches:          maxMatches,
	})

	championID := t.ChampionTeamID
	if championID == "" {
		championID = computed.ChampionID
	}
	view := &StandingsView{
		TournamentID:        t.ID,
		Status:              string(t.Status),
		Format:              string(t.Format),
		RoundsPlayed:        computed.RoundsPlayed,
		MatchPointThreshold: t.MatchPointThreshold,
		TotalMatches:        t.TotalMatches,
		Frozen:              championID != "",
		UpdatedAt:           computed.UpdatedAt,
		Rows:                computed.Rows,
	}
	for i := range view.Rows {
		view.Rows[i].Champion = championID != "" && view.Rows[i].TeamID == championID
	}
	if championID != "" {
		for i := range view.Rows {
			if view.Rows[i].TeamID == championID {
				// 冠军强制置顶
				champ := view.Rows[i]
				view.Rows = append([]scoring.Row{champ}, append(view.Rows[:i], view.Rows[i+1:]...)...)
				break
			}
		}
		for i := range view.Rows {
			view.Rows[i].Rank = i + 1
		}
		if team := teamByID[championID]; team != nil {
			view.Champion = briefFromTeam(team)
		} else {
			var team model.Team
			if err := s.DB.First(&team, "id = ?", championID).Error; err == nil {
				view.Champion = briefFromTeam(&team)
			}
		}
	}
	return view, nil
}

// TournamentStandings 是单赛事积分榜的只读入口（缓存 2s）。
// ComputeStandings 保持无缓存：它也被录分、报名等写路径复用，必须是新鲜数据。
func (s *Service) TournamentStandings(tournamentID string) (*StandingsView, error) {
	if !s.cacheOn() {
		return s.ComputeStandings(tournamentID)
	}
	key := cacheNSStand + ":" + tournamentID
	var cached StandingsView
	if s.Cache.GetJSON(s.ctx(), key, &cached) {
		return &cached, nil
	}
	view, err := s.ComputeStandings(tournamentID)
	if err != nil {
		return nil, err
	}
	if view != nil {
		_ = s.Cache.SetJSON(s.ctx(), key, view, tournamentStandingsTTL)
	}
	return view, nil
}

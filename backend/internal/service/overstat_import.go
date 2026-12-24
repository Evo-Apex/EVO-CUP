package service

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 导入 Overstat 的 CSV（2026-12-16 维护者定的）：管理员在后台把一场比赛的 CSV 拖进来，
// 先看每个人加减多少、谁没对上账号，确认后写入。ELO、积分榜、每局战绩都从这里来。

const (
	minEloWeight = 0.5
	maxEloWeight = 2.0
	// overstatSkipTeam：管理员确认过「这支队没在网站报名」。
	overstatSkipTeam = "-"
)

// OverstatImportInput 是预览和确认共用的入参，两次传的内容一样。
type OverstatImportInput struct {
	// TournamentID 为空表示网站上没有这场，要填 Title、PlayedAt、EloWeight；
	// ImportID 是重新导入这样的一场（网站上有的赛事按 TournamentID 找旧的）。
	TournamentID string          `json:"tournamentId"`
	ImportID     string          `json:"importId"`
	Title        string          `json:"title"`
	PlayedAt     time.Time       `json:"playedAt"`
	EloWeight    float64         `json:"eloWeight"`
	Files        []overstat.File `json:"files"`
	AssumeFull   bool            `json:"assumeFull"`
	// Final：整场打完了，结算 ELO、定冠军；false 是边打边导，只更新积分榜。
	Final bool `json:"final"`
	// Teams：Overstat 队名 → 战队 ID（"-" 是没在网站报名）；Players：Overstat 编号 → 账号（"" 是先不绑）。
	// 没写到的由系统按名字去对。
	Teams   map[string]string `json:"teams"`
	Players map[string]string `json:"players"`
}

// OverstatMember 是可以绑的一个账号。
type OverstatMember struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// OverstatTeamOption 是本场已确认的一支队，Members 是它能上场的人。
type OverstatTeamOption struct {
	TeamID  string           `json:"teamId"`
	Name    string           `json:"name"`
	Tag     string           `json:"tag"`
	Members []OverstatMember `json:"members"`
}

// OverstatTeamRow 是预览里的一支队；TeamID 为空表示没对上，要管理员选。
type OverstatTeamRow struct {
	Name   string `json:"name"`
	Rank   int    `json:"rank"`
	Score  int    `json:"score"`
	Kills  int    `json:"kills"`
	TeamID string `json:"teamId"`
}

// OverstatPlayerRow 是预览、详情里的一名选手。Source：bound（以前绑过）/ name（按名字对上的）/ picked（管理员选的）/ none。
type OverstatPlayerRow struct {
	OverstatID string  `json:"overstatId"`
	Name       string  `json:"name"`
	Team       string  `json:"team"`
	UserID     string  `json:"userId"`
	UserName   string  `json:"userName"`
	Source     string  `json:"source"`
	Games      int     `json:"games"`
	Before     float64 `json:"before"`
	Delta      float64 `json:"delta"`
	After      float64 `json:"after"`
}

// OverstatPreview 是预览：Problem 不为空时文件本身有问题，别的都是空的；Blockers 不为空时还不能确认。
type OverstatPreview struct {
	Problem     *overstat.Problem    `json:"problem"`
	Title       string               `json:"title"`
	PlayedAt    time.Time            `json:"playedAt"`
	EloEnabled  bool                 `json:"eloEnabled"`
	EloWeight   float64              `json:"eloWeight"`
	Final       bool                 `json:"final"`
	Played      int                  `json:"played"`
	HasGames    bool                 `json:"hasGames"`
	Replaces    bool                 `json:"replaces"`
	Teams       []OverstatTeamRow    `json:"teams"`
	TeamOptions []OverstatTeamOption `json:"teamOptions"`
	Players     []OverstatPlayerRow  `json:"players"`
	Notes       []string             `json:"notes"`
	Blockers    []string             `json:"blockers"`
}

// overstatPlan 是一次导入算好的全部内容，预览只展示，确认才写库。
type overstatPlan struct {
	preview    *OverstatPreview
	tournament *model.Tournament
	record     *model.OverstatImport
	prior      map[string]model.OverstatPlayer
	binding    map[string]string // 这场每个人绑的账号，空字符串是不绑
	standings  bool              // 要不要更新积分榜
	options    map[string]OverstatTeamOption
}

// PreviewOverstatImport 只算不写。
func (s *Service) PreviewOverstatImport(actor *model.User, in OverstatImportInput) (*OverstatPreview, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	plan, err := s.planOverstatImport(in)
	if err != nil {
		return nil, err
	}
	return plan.preview, nil
}

func (s *Service) planOverstatImport(in OverstatImportInput) (*overstatPlan, error) {
	plan := &overstatPlan{preview: &OverstatPreview{Final: in.Final, Teams: []OverstatTeamRow{}, TeamOptions: []OverstatTeamOption{},
		Players: []OverstatPlayerRow{}, Notes: []string{}, Blockers: []string{}}, options: map[string]OverstatTeamOption{}}
	if err := s.openOverstatRecord(plan, in); err != nil {
		return nil, err
	}
	view := plan.preview
	view.Title, view.PlayedAt = plan.record.Title, plan.record.PlayedAt
	view.EloEnabled, view.EloWeight = plan.record.EloEnabled, plan.record.EloWeight

	match, notes, err := overstat.Parse(in.Files, in.AssumeFull)
	var problem *overstat.Problem
	if errors.As(err, &problem) {
		view.Problem = problem
		return plan, nil
	}
	if err != nil {
		return nil, err
	}
	plan.record.Data, plan.record.Final, plan.record.Fingerprint = match, in.Final, overstatFingerprint(match)
	view.Played, view.HasGames = match.Played, len(match.Games) > 0
	view.Notes = append(view.Notes, notes...)

	var same model.OverstatImport
	err = s.DB.Select("title").Where("fingerprint = ? AND id <> ?", plan.record.Fingerprint, plan.record.ID).First(&same).Error
	if err == nil {
		view.Blockers = append(view.Blockers, fmt.Sprintf("这份数据已经导入过了：《%s》", same.Title))
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	} else if used, err := epSourceTaken(s.DB, plan.record.Fingerprint, plan.record.TournamentID); err != nil {
		return nil, err
	} else if used {
		view.Blockers = append(view.Blockers, epSourceUsed)
	}
	if err := s.matchOverstatTeams(plan, in.Teams); err != nil {
		return nil, err
	}
	if err := s.matchOverstatPlayers(plan, in.Players); err != nil {
		return nil, err
	}
	s.describeOverstatStandings(plan)
	if plan.tournament != nil && (!plan.record.Final || !plan.standings) {
		if settled, err := hasEPSettlement(s.DB, plan.tournament.ID); err != nil {
			return nil, err
		} else if settled {
			view.Blockers = append(view.Blockers, epSourceIncomplete)
		}
	}
	return plan, s.previewOverstatElo(plan)
}

// openOverstatRecord 找到要写的那条记录（新的或要覆盖的），填好赛事、时间和 ELO 设置。
func (s *Service) openOverstatRecord(plan *overstatPlan, in OverstatImportInput) error {
	if len(in.Files) == 0 {
		return BadRequest("请先选择 CSV 文件")
	}
	record := &model.OverstatImport{}
	var err error
	if in.TournamentID != "" {
		t, loadErr := s.loadTournament(in.TournamentID)
		if loadErr != nil {
			return loadErr
		}
		switch t.Status {
		case model.TStatusCheckin, model.TStatusOngoing, model.TStatusFinished:
		default:
			return Conflict("报名截止以后才能导入赛果")
		}
		plan.tournament = t
		err = s.DB.Where("tournament_id = ?", t.ID).First(record).Error
	} else if in.ImportID != "" {
		if err = s.DB.First(record, "id = ? AND tournament_id IS NULL", in.ImportID).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("找不到要重新导入的那一场")
		}
	} else {
		err = gorm.ErrRecordNotFound
	}
	switch {
	case err == nil:
		plan.preview.Replaces = true
	case errors.Is(err, gorm.ErrRecordNotFound):
		record.ID = uuid.NewString()
	default:
		return err
	}
	plan.record = record
	if t := plan.tournament; t != nil {
		record.TournamentID, record.Title, record.PlayedAt = t.ID, t.Title, t.StartsAt
		record.EloEnabled, record.EloWeight = t.EloEnabled, eloWeightOrDefault(t.EloWeight)
		return nil
	}
	record.Title = strings.TrimSpace(in.Title)
	if n := len([]rune(record.Title)); n < 2 || n > 60 {
		return BadRequest("比赛名称需为 2-60 个字")
	}
	if in.PlayedAt.IsZero() || in.PlayedAt.After(time.Now().Add(24*time.Hour)) {
		return BadRequest("请选择比赛时间")
	}
	if record.EloWeight, err = normalizeEloWeight(in.EloWeight); err != nil {
		return err
	}
	record.PlayedAt, record.EloEnabled = in.PlayedAt.UTC(), true
	if !in.Final {
		return BadRequest("网站上没有的比赛，要等全部打完再导入")
	}
	return nil
}

// matchOverstatTeams 把 Overstat 的队名对到网站上已确认的队。
func (s *Service) matchOverstatTeams(plan *overstatPlan, picked map[string]string) error {
	match := plan.record.Data
	plan.record.Teams = map[string]string{}
	if plan.tournament != nil {
		var regs []model.Registration
		if err := s.DB.Preload("Team").Where("tournament_id = ? AND status = ?", plan.tournament.ID, model.RegConfirmed).
			Order("created_at").Find(&regs).Error; err != nil {
			return err
		}
		ids := make([]string, 0, len(regs))
		for i := range regs {
			if regs[i].Team != nil {
				ids = append(ids, regs[i].TeamID)
			}
		}
		lineups, err := s.loadMatchLineups(plan.tournament.ID, ids)
		if err != nil {
			return err
		}
		for i := range regs {
			team := regs[i].Team
			if team == nil {
				continue
			}
			option := OverstatTeamOption{TeamID: team.ID, Name: team.Name, Tag: team.Tag, Members: []OverstatMember{}}
			for _, member := range lineups[team.ID] {
				option.Members = append(option.Members, OverstatMember{UserID: member.UserID, Name: member.Name})
			}
			plan.options[team.ID] = option
			plan.preview.TeamOptions = append(plan.preview.TeamOptions, option)
		}
	}
	accounts, err := s.optionAccounts(plan.preview.TeamOptions)
	if err != nil {
		return err
	}
	lineup := map[string][]string{}
	for _, p := range match.Players {
		lineup[p.Team] = append(lineup[p.Team], p.Name)
	}
	taken := map[string]string{}
	var missing []string
	for rank, team := range match.Teams {
		choice, chosen := picked[team.Name]
		if _, ok := plan.options[choice]; chosen && !ok && choice != overstatSkipTeam {
			choice = ""
		}
		if !chosen {
			choice = guessOverstatTeam(team.Name, plan.preview.TeamOptions)
			if choice == "" {
				choice = guessOverstatTeamByPlayers(lineup[team.Name], accounts)
			}
			if choice != "" && taken[choice] != "" {
				choice = ""
			}
		}
		plan.preview.Teams = append(plan.preview.Teams, OverstatTeamRow{Name: team.Name, Rank: rank + 1, Score: team.Score, Kills: team.Kills, TeamID: choice})
		if len(plan.options) == 0 || choice == overstatSkipTeam {
			continue
		}
		if choice == "" {
			missing = append(missing, "「"+team.Name+"」")
			continue
		}
		if other := taken[choice]; other != "" {
			plan.preview.Blockers = append(plan.preview.Blockers, fmt.Sprintf("「%s」和「%s」选了同一支战队", other, team.Name))
			continue
		}
		taken[choice] = team.Name
		plan.record.Teams[team.Name] = choice
	}
	if len(missing) > 0 {
		names := strings.Join(missing[:min(len(missing), 3)], "")
		if len(missing) > 3 {
			names += "等"
		}
		plan.preview.Blockers = append(plan.preview.Blockers, fmt.Sprintf("%s %d 支队没对上报名的战队，在下面选一下", names, len(missing)))
	}
	return nil
}

// guessOverstatTeam 按队名、队标对：「PPL(Paper Plane)」这种写法，括号里外都算。只有唯一一支对得上才算。
func guessOverstatTeam(name string, options []OverstatTeamOption) string {
	want := overstatNames(name)
	found := ""
	for _, option := range options {
		hit := false
		for key := range overstatNames(option.Name, option.Tag) {
			hit = hit || want[key]
		}
		if hit {
			if found != "" {
				return ""
			}
			found = option.TeamID
		}
	}
	return found
}

// guessOverstatTeamByPlayers 队名对不上时看队员：有两个人以上对得上、而且只有一支队这样，才算。
// accounts：战队 ID → 能上场的账号。
func guessOverstatTeamByPlayers(players []string, accounts map[string][]model.User) string {
	found := ""
	for teamID, users := range accounts {
		hits := 0
		for _, name := range players {
			if guessOverstatUser(name, users, nil) != "" {
				hits++
			}
		}
		if hits >= 2 {
			if found != "" {
				return ""
			}
			found = teamID
		}
	}
	return found
}

func (s *Service) optionAccounts(options []OverstatTeamOption) (map[string][]model.User, error) {
	teams := map[string][]string{}
	ids := make([]string, 0, len(options)*4)
	for _, option := range options {
		for _, member := range option.Members {
			teams[member.UserID] = append(teams[member.UserID], option.TeamID)
			ids = append(ids, member.UserID)
		}
	}
	out := map[string][]model.User{}
	if len(ids) == 0 {
		return out, nil
	}
	var users []model.User
	if err := s.DB.Select("id, username, nickname, ea_id").Where("id IN ?", ids).Order("id").Find(&users).Error; err != nil {
		return nil, err
	}
	for _, user := range users {
		for _, teamID := range teams[user.ID] {
			out[teamID] = append(out[teamID], user)
		}
	}
	return out, nil
}

// overstatNames 返回比对用的名字：不分大小写、不看空格，括号里外各算一个。
func overstatNames(names ...string) map[string]bool {
	out := map[string]bool{}
	for _, name := range names {
		parts := strings.FieldsFunc(name, func(r rune) bool { return strings.ContainsRune("()（）[]【】", r) })
		for _, part := range append(parts, name) {
			if key := strings.ToLower(strings.Join(strings.Fields(part), "")); key != "" {
				out[key] = true
			}
		}
	}
	return out
}

// matchOverstatPlayers 决定每个人绑哪个账号：管理员选的 > 以前绑过的 > 按名字对上的。
func (s *Service) matchOverstatPlayers(plan *overstatPlan, picked map[string]string) error {
	match := plan.record.Data
	ids := make([]string, 0, len(match.Players))
	names := make([]string, 0, len(match.Players))
	for _, p := range match.Players {
		ids = append(ids, p.ID)
		names = append(names, strings.ToLower(strings.TrimSpace(p.Name)))
	}
	var known []model.OverstatPlayer
	if err := s.DB.Where("overstat_id IN ?", ids).Find(&known).Error; err != nil {
		return err
	}
	bound := map[string]string{}
	plan.prior = make(map[string]model.OverstatPlayer, len(known))
	for _, p := range known {
		plan.prior[p.OverstatID] = p
		bound[p.OverstatID] = p.UserID
	}
	// 名字一样的账号：EA ID、昵称、用户名都看，EA ID 优先。
	var users []model.User
	if err := s.DB.Select("id, username, nickname, ea_id").
		Where("lower(ea_id) IN ? OR lower(nickname) IN ? OR lower(username) IN ?", names, names, names).Find(&users).Error; err != nil {
		return err
	}
	inTeam := map[string]map[string]bool{}
	for _, option := range plan.options {
		inTeam[option.TeamID] = map[string]bool{}
		for _, member := range option.Members {
			inTeam[option.TeamID][member.UserID] = true
		}
	}
	plan.binding = map[string]string{}
	used := map[string]string{}
	source := map[string]string{}
	for _, p := range match.Players {
		choice, how := bound[p.ID], "bound"
		guess := ""
		if choice == "" && plan.prior[p.ID].BindingSource != "unbound" {
			guess = guessOverstatUser(p.Name, users, inTeam[plan.record.Teams[p.Team]])
		}
		if value, ok := picked[p.ID]; ok && value != bound[p.ID] {
			choice, how = value, "picked"
			if value == guess {
				how = "name"
			}
		} else if !ok && guess != "" && used[guess] == "" {
			choice, how = guess, "name"
		}
		if choice == "" {
			how = "none"
		} else if other := used[choice]; other != "" {
			plan.preview.Blockers = append(plan.preview.Blockers, fmt.Sprintf("%s 和 %s 选了同一个账号", other, p.Name))
		} else {
			used[choice] = p.Name
		}
		plan.binding[p.ID], source[p.ID] = choice, how
	}
	accounts := map[string]string{}
	if len(used) > 0 {
		full, err := s.fullOverstatUsers(used, ids)
		if err != nil {
			return err
		}
		for _, p := range match.Players {
			choice := plan.binding[p.ID]
			if choice == "" || bound[p.ID] == choice || !full[choice] {
				continue
			}
			if source[p.ID] == "name" {
				if _, chosen := picked[p.ID]; !chosen {
					plan.binding[p.ID], source[p.ID] = "", "none"
					continue
				}
			}
			plan.preview.Blockers = append(plan.preview.Blockers,
				fmt.Sprintf("%s 选的账号已经绑了 %d 个 Overstat 账号，换一个或者先解除", p.Name, MaxOverstatAccounts))
		}
		chosen := make([]string, 0, len(used))
		for id := range used {
			if _, err := uuid.Parse(id); err != nil {
				return BadRequest("选手绑定的账号不对")
			}
			chosen = append(chosen, id)
		}
		var rows []model.User
		if err := s.DB.Select("id, username, nickname").Where("id IN ?", chosen).Find(&rows).Error; err != nil {
			return err
		}
		for _, user := range rows {
			accounts[user.ID] = firstNonBlank(user.Nickname, user.Username)
		}
	}
	for _, p := range match.Players {
		userID := plan.binding[p.ID]
		if userID != "" && accounts[userID] == "" {
			return BadRequest("%s 绑定的账号已经不在了，请重新选择", p.Name)
		}
		plan.preview.Players = append(plan.preview.Players, OverstatPlayerRow{OverstatID: p.ID, Name: p.Name, Team: p.Team,
			UserID: userID, UserName: accounts[userID], Source: source[p.ID], Games: p.Games})
	}
	return nil
}

// guessOverstatUser 按名字找账号。知道他在哪支队时只在队里找；EA ID 对得上的优先。有几个人同名就不猜。
// fullOverstatUsers 找出已经绑满的账号；这场比赛里的编号不算，它们正在重新对。
func (s *Service) fullOverstatUsers(users map[string]string, matchIDs []string) (map[string]bool, error) {
	ids := make([]string, 0, len(users))
	for id := range users {
		if _, err := uuid.Parse(id); err == nil {
			ids = append(ids, id)
		}
	}
	full := map[string]bool{}
	if len(ids) == 0 {
		return full, nil
	}
	var rows []struct {
		UserID string
		N      int
	}
	if err := s.DB.Model(&model.OverstatPlayer{}).Select("user_id, COUNT(*) AS n").
		Where("user_id IN ? AND overstat_id NOT IN ?", ids, matchIDs).Group("user_id").Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		full[row.UserID] = row.N >= MaxOverstatAccounts
	}
	return full, nil
}

func guessOverstatUser(name string, users []model.User, team map[string]bool) string {
	want := strings.ToLower(strings.TrimSpace(name))
	for _, field := range []func(u *model.User) string{
		func(u *model.User) string { return u.EAID },
		func(u *model.User) string { return u.Nickname },
		func(u *model.User) string { return u.Username },
	} {
		found := ""
		for i := range users {
			if strings.ToLower(strings.TrimSpace(field(&users[i]))) != want || (team != nil && !team[users[i].ID]) {
				continue
			}
			if found != "" {
				return ""
			}
			found = users[i].ID
		}
		if found != "" {
			return found
		}
	}
	return ""
}

// describeOverstatStandings 决定要不要更新积分榜，并把要留意的写出来。
func (s *Service) describeOverstatStandings(plan *overstatPlan) {
	view, t, match := plan.preview, plan.tournament, plan.record.Data
	if t == nil {
		return
	}
	switch {
	case len(plan.options) == 0:
		view.Notes = append(view.Notes, "这场在网站上没有已确认的队伍，积分榜不会更新")
	case len(match.Games) == 0:
		view.Notes = append(view.Notes, "没有每一局的 CSV，积分榜不会更新")
	case len(plan.record.Teams) == 0:
		// 一支都没对上就不动积分榜，免得把手填的成绩清空
		view.Notes = append(view.Notes, "没有一支队在网站报名，积分榜不会更新")
	default:
		plan.standings = true
	}
	if !plan.standings && !view.Final {
		view.Blockers = append(view.Blockers, "边打边导只更新积分榜，需要每一局的 CSV")
	}
	if !t.EloEnabled && view.Final {
		view.Notes = append(view.Notes, "这场不计入 ELO")
	}
	if view.Final && t.Format == model.FormatPoints && t.TotalMatches != match.Played {
		view.Notes = append(view.Notes, fmt.Sprintf("网站上设的是 %d 局，CSV 里打了 %d 局", t.TotalMatches, match.Played))
	}
}

// previewOverstatElo 把这场放进时间线算一遍，填上每个人的加减分。
func (s *Service) previewOverstatElo(plan *overstatPlan) error {
	events, binding, err := loadEloTimeline(s.DB)
	if err != nil {
		return err
	}
	kept := events[:0]
	for _, event := range events {
		if event.ID != plan.record.ID {
			kept = append(kept, event)
		}
	}
	for id, userID := range plan.binding {
		binding[id] = userID
	}
	// 同一个账号选了两次时不算分，先让管理员改。
	if len(plan.preview.Blockers) > 0 {
		seen := map[string]bool{}
		for _, userID := range plan.binding {
			if userID != "" && seen[userID] {
				return nil
			}
			seen[userID] = true
		}
	}
	event, counted := importEvent(plan.record)
	if !counted {
		return nil
	}
	replay, err := replayElo(append(kept, event), binding)
	if err != nil {
		var app *AppError
		if errors.As(err, &app) {
			plan.preview.Blockers = append(plan.preview.Blockers, app.Message)
			return nil
		}
		return err
	}
	byID := map[string]eloChange{}
	later := map[int]bool{}
	for _, change := range replay.Changes {
		at := replay.Events[change.Event]
		if at.ID == event.ID {
			byID[change.OverstatID] = change
		} else if at.Match != nil && at.At.After(event.At) {
			later[change.Event] = true
		}
	}
	for i := range plan.preview.Players {
		row := &plan.preview.Players[i]
		change := byID[row.OverstatID]
		row.Before, row.Delta, row.After = change.Before, change.Delta, change.After.Rating
	}
	if len(later) > 0 {
		plan.preview.Notes = append(plan.preview.Notes, fmt.Sprintf("这场之后已经导入了 %d 场，它们的 ELO 会跟着重算", len(later)))
	}
	return nil
}

// ConfirmOverstatImport 重新算一遍并写库：记录、绑定、积分榜、ELO 在同一个事务里，失败就全部不写。
func (s *Service) ConfirmOverstatImport(actor *model.User, in OverstatImportInput) (*OverstatPreview, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	plan, err := s.planOverstatImport(in)
	if err != nil {
		return nil, err
	}
	if plan.preview.Problem != nil {
		return nil, BadRequest("%s", plan.preview.Problem.Error())
	}
	if len(plan.preview.Blockers) > 0 {
		return nil, Conflict("%s", strings.Join(plan.preview.Blockers, "；"))
	}
	now := time.Now().UTC()
	record := plan.record
	if !plan.preview.Replaces {
		record.CreatedBy, record.CreatedAt = actor.ID, now
	}
	record.UpdatedAt = now
	finalized := false
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error; err != nil {
			return err
		}
		// 新导入与覆盖都在锁内重查。旧赛果即便已被原场重导替换，也不能跨场发放。
		var count int64
		query := tx.Model(&model.OverstatImport{}).Where("fingerprint = ? AND id <> ?", record.Fingerprint, record.ID)
		settled := false
		if record.TournamentID != "" {
			current, paid, err := lockEPEvent(tx, record.TournamentID)
			if err != nil {
				return err
			}
			if paid && (!record.Final || !plan.standings) {
				return Conflict(epSourceIncomplete)
			}
			settled = paid
			plan.tournament = current
			query = query.Or("tournament_id = ? AND id <> ?", record.TournamentID, record.ID)
		}
		if err := query.Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return Conflict("这场刚刚已经被别人导入了，请刷新看看")
		}
		if used, err := epSourceTaken(tx, record.Fingerprint, record.TournamentID); err != nil {
			return err
		} else if used {
			return Conflict(epSourceUsed)
		}
		// 覆盖就是删掉旧的再建（编号不变）：用 Save 会把空的 tournament_id 写成空字符串，uuid 列不收。
		if err := tx.Delete(&model.OverstatImport{}, "id = ?", record.ID).Error; err != nil {
			return err
		}
		if err := tx.Create(record).Error; err != nil {
			return err
		}
		if err := saveOverstatPlayers(tx, plan, actor.ID, now); err != nil {
			return err
		}
		if plan.standings {
			if err := writeOverstatStandings(tx, plan, now); err != nil {
				return err
			}
		}
		if settled {
			// 有过发放的场次不能在提交和定冠军之间暴露为进行中，赛果核验失败则整笔回滚。
			view, err := (&Service{DB: tx}).ComputeStandings(record.TournamentID)
			if err != nil {
				return err
			}
			if err := finishOverstatStandings(tx, view, record); err != nil {
				return err
			}
			preview, err := previewEP(tx, record.TournamentID, nil, false)
			if err != nil {
				return err
			}
			if preview.sourceFingerprint == "" {
				return Conflict("重导未通过 EP 核验，保留原赛果：%s", strings.Join(preview.Issues, "；"))
			}
			finalized = true
		}
		return rebuildElo(tx)
	})
	if err != nil {
		return nil, ErrFromDB(err, "导入失败，什么都没有改")
	}
	toFinalize := record
	if finalized {
		toFinalize = nil
	}
	if err := s.afterOverstatChange(plan.tournament, plan.standings, toFinalize); err != nil {
		return nil, err
	}
	action := "导入"
	if plan.preview.Replaces {
		action = "重新导入"
	}
	s.RecordAudit(actor, "elo.import", "overstat_import", record.ID, fmt.Sprintf("%s《%s》：%d 队、%d 人、%d 局，系数 %g",
		action, record.Title, len(record.Data.Teams), len(record.Data.Players), record.Data.Played, record.EloWeight))
	return plan.preview, nil
}

// saveOverstatPlayers 记下这场每个人的编号、名字和绑定。
func saveOverstatPlayers(tx *gorm.DB, plan *overstatPlan, actorID string, now time.Time) error {
	// 管理员解绑后，同名导入不能再次把错误账号自动绑回去。
	sources := make(map[string]string, len(plan.preview.Players))
	ids := make([]string, 0, len(plan.preview.Players))
	for _, p := range plan.preview.Players {
		ids = append(ids, p.OverstatID)
		sources[p.OverstatID] = p.Source
	}
	var current []model.OverstatPlayer
	if err := tx.Where("overstat_id IN ?", ids).Find(&current).Error; err != nil {
		return err
	}
	for _, p := range current {
		old := plan.prior[p.OverstatID]
		if p.UserID != old.UserID || p.BindingSource != old.BindingSource {
			return Conflict("选手绑定已变更，请重新预览赛果")
		}
	}
	rows := make([]model.OverstatPlayer, 0, len(plan.record.Data.Players))
	for _, p := range plan.record.Data.Players {
		row := model.OverstatPlayer{OverstatID: p.ID, Name: p.Name, Team: p.Team, UserID: plan.binding[p.ID],
			Rating: scoring.EloInitRating, Best: scoring.EloInitRating, UpdatedAt: now}
		prev := plan.prior[p.ID]
		switch {
		case prev.UserID == row.UserID:
			row.BoundBy, row.BindingSource = prev.BoundBy, prev.BindingSource
		case row.UserID == "":
			row.BoundBy, row.BindingSource = actorID, "unbound"
		case sources[p.ID] == "name":
			row.BoundBy, row.BindingSource = actorID, "auto"
		default:
			row.BoundBy, row.BindingSource = actorID, "manual"
		}
		rows = append(rows, row)
	}
	return tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "overstat_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"name", "team", "user_id", "bound_by", "binding_source", "updated_at"}),
	}).Create(&rows).Error
}

// writeOverstatStandings 用每一局的数据整场替换网站上的对局、成绩和传奇。
func writeOverstatStandings(tx *gorm.DB, plan *overstatPlan, now time.Time) error {
	t, match := plan.tournament, plan.record.Data
	var old []model.Match
	if err := tx.Where("tournament_id = ?", t.ID).Find(&old).Error; err != nil {
		return err
	}
	maps := map[int]string{}
	for _, m := range old {
		maps[m.MatchNumber] = m.MapName // CSV 里没有地图，手填过的留着
	}
	if err := clearTournamentMatches(tx, t.ID); err != nil {
		return err
	}
	members := map[string]map[string]bool{}
	for id, option := range plan.options {
		members[id] = map[string]bool{}
		for _, member := range option.Members {
			members[id][member.UserID] = true
		}
	}
	rules := tournamentRules(t)
	for _, game := range match.Games {
		finished := now
		row := model.Match{ID: uuid.NewString(), TournamentID: t.ID, MatchNumber: game.Number, MapName: maps[game.Number],
			Status: model.MatchCompleted, FinishedAt: &finished, CreatedAt: now.Add(time.Duration(game.Number) * time.Millisecond)}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		results := make([]model.MatchResult, 0, len(game.Teams))
		for _, team := range game.Teams {
			if teamID := plan.record.Teams[team.Name]; teamID != "" {
				results = append(results, model.MatchResult{ID: uuid.NewString(), MatchID: row.ID, TournamentID: t.ID, TeamID: teamID,
					Placement: team.Placement, Kills: team.Kills, Points: rules.Points(team.Placement, team.Kills)})
			}
		}
		if len(results) > 0 {
			if err := tx.Create(&results).Error; err != nil {
				return err
			}
		}
		var picks []model.MatchLegendPick
		for _, player := range game.Players {
			teamID, userID := plan.record.Teams[player.Team], plan.binding[player.ID]
			legend, ok := legendFromOverstat(player.Legend)
			if ok && members[teamID][userID] {
				picks = append(picks, model.MatchLegendPick{ID: uuid.NewString(), MatchID: row.ID, TournamentID: t.ID,
					TeamID: teamID, UserID: userID, Legend: legend})
			}
		}
		if len(picks) > 0 {
			if err := tx.Create(&picks).Error; err != nil {
				return err
			}
		}
	}
	updates := map[string]any{"champion_team_id": "", "status": model.TStatusOngoing}
	if t.Format == model.FormatPoints && match.Played > t.TotalMatches {
		// 积分榜只算到总局数为止，加赛的局也要算进去。
		updates["total_matches"] = match.Played
	}
	return tx.Model(&model.Tournament{}).Where("id = ?", t.ID).Updates(updates).Error
}

func clearTournamentMatches(tx *gorm.DB, tournamentID string) error {
	for _, table := range []any{&model.MatchLegendPick{}, &model.MatchResult{}, &model.Match{}} {
		if err := tx.Where("tournament_id = ?", tournamentID).Delete(table).Error; err != nil {
			return err
		}
	}
	return nil
}

// legendFromOverstat 把 Overstat 的传奇名换成网站的编号：只差下划线（madmaggie / mad_maggie）。
func legendFromOverstat(name string) (string, bool) {
	want := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(name)), " ", "")
	for _, legend := range model.Legends() {
		if strings.ReplaceAll(legend.Key, "_", "") == strings.ReplaceAll(want, "_", "") && want != "" {
			return legend.Key, true
		}
	}
	return "", false
}

func finishOverstatStandings(tx *gorm.DB, view *StandingsView, record *model.OverstatImport) error {
	champion := ""
	if view.Champion != nil {
		champion = view.Champion.ID
	} else if len(view.Rows) > 0 && view.Rows[0].Rounds > 0 && len(record.Data.Teams) > 0 && record.Teams[record.Data.Teams[0].Name] == view.Rows[0].TeamID {
		// 积分制：Overstat 的第一名和网站的第一名是同一支队才定；对不上（例如第一名没在网站报名）就留空。
		champion = view.Rows[0].TeamID
	}
	return tx.Model(&model.Tournament{}).Where("id = ?", record.TournamentID).
		Updates(map[string]any{"status": model.TStatusFinished, "champion_team_id": champion}).Error
}

// afterOverstatChange 事务之后：按需定冠军和状态、清缓存、推送给正在看的页面。
func (s *Service) afterOverstatChange(t *model.Tournament, standings bool, record *model.OverstatImport) error {
	s.InvalidatePoints()
	if t == nil {
		return nil
	}
	s.InvalidateTournaments(t.ID)
	if !standings {
		return nil
	}
	view, err := s.ComputeStandings(t.ID)
	if err != nil {
		return err
	}
	if record != nil && record.Final {
		if err := finishOverstatStandings(s.DB, view, record); err != nil {
			return err
		}
		s.ReleaseMercenaryLoans(t.ID)
		s.InvalidateTournaments(t.ID)
		if view, err = s.ComputeStandings(t.ID); err != nil {
			return err
		}
	}
	s.publish(t.ID, "standings", view)
	if detail, _, err := s.TournamentDetail(t.ID, ""); err == nil {
		s.publishTournamentEvent(t.ID, "tournament", detail)
	}
	return nil
}

// overstatFingerprint 同一份数据不管文件名、先后，都得到同一个指纹。
func overstatFingerprint(match *overstat.Match) string {
	lines := make([]string, 0, len(match.Players))
	for _, p := range match.Players {
		lines = append(lines, fmt.Sprintf("%s|%s|%v", p.ID, p.Team, p.Stats))
	}
	sort.Strings(lines)
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return hex.EncodeToString(sum[:])
}

func eloWeightOrDefault(w float64) float64 {
	// 0 / 负数 = 没填过：默认普通比赛 1，不是阶梯下限。
	if w <= 0 {
		return 1
	}
	if w < minEloWeight {
		return minEloWeight
	}
	if w > maxEloWeight {
		return maxEloWeight
	}
	return w
}

// normalizeEloWeight 校验 ELO 系数：0.5-2.0（规则 v7.0 阶梯），0 当成没填按 1 算。
func normalizeEloWeight(w float64) (float64, error) {
	if w == 0 {
		return 1, nil
	}
	if w < minEloWeight || w > maxEloWeight {
		return 0, BadRequest("ELO 系数需在 %g-%g 之间", minEloWeight, maxEloWeight)
	}
	return scoring.RoundElo(w), nil
}

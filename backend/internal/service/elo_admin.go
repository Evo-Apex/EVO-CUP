package service

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 后台「ELO」页的其余部分：已导入的比赛、选手分数、绑定账号、手动改分。

const (
	maxEloAdjustment = 2000
	eloPlayersLimit  = 300
)

// OverstatImportView 是已导入的一场。
type OverstatImportView struct {
	ID           string    `json:"id"`
	TournamentID string    `json:"tournamentId"`
	Title        string    `json:"title"`
	PlayedAt     time.Time `json:"playedAt"`
	EloEnabled   bool      `json:"eloEnabled"`
	EloWeight    float64   `json:"eloWeight"`
	Final        bool      `json:"final"`
	Teams        int       `json:"teams"`
	Players      int       `json:"players"`
	Played       int       `json:"played"`
	HasGames     bool      `json:"hasGames"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

func overstatImportView(item *model.OverstatImport) OverstatImportView {
	view := OverstatImportView{ID: item.ID, TournamentID: item.TournamentID, Title: item.Title, PlayedAt: item.PlayedAt,
		EloEnabled: item.EloEnabled, EloWeight: item.EloWeight, Final: item.Final, UpdatedAt: item.UpdatedAt}
	if item.Data != nil {
		view.Teams, view.Players, view.Played, view.HasGames = len(item.Data.Teams), len(item.Data.Players), item.Data.Played, len(item.Data.Games) > 0
	}
	return view
}

// OverstatImports 按比赛时间从新到旧列出已导入的比赛。
func (s *Service) OverstatImports(actor *model.User) ([]OverstatImportView, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	var rows []model.OverstatImport
	if err := s.DB.Order("played_at DESC, created_at DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]OverstatImportView, 0, len(rows))
	for i := range rows {
		out = append(out, overstatImportView(&rows[i]))
	}
	return out, nil
}

func (s *Service) loadOverstatImport(id string) (*model.OverstatImport, error) {
	if _, err := uuid.Parse(id); err != nil {
		return nil, NotFound("找不到这场导入")
	}
	var item model.OverstatImport
	if err := s.DB.First(&item, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("找不到这场导入")
		}
		return nil, err
	}
	return &item, nil
}

// OverstatImportDetail 是一场导入里每个人的加减分，按加减分从高到低。
func (s *Service) OverstatImportDetail(actor *model.User, id string) (*OverstatImportView, []OverstatPlayerRow, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, nil, err
	}
	item, err := s.loadOverstatImport(id)
	if err != nil {
		return nil, nil, err
	}
	events, binding, err := loadEloTimeline(s.DB)
	if err != nil {
		return nil, nil, err
	}
	replay, err := replayElo(events, binding)
	if err != nil {
		return nil, nil, err
	}
	names, err := s.accountNames(binding)
	if err != nil {
		return nil, nil, err
	}
	changes := map[string]eloChange{}
	for _, change := range replay.Changes {
		if replay.Events[change.Event].ID == id {
			changes[change.OverstatID] = change
		}
	}
	rows := make([]OverstatPlayerRow, 0, len(item.Data.Players))
	for _, p := range item.Data.Players {
		change := changes[p.ID]
		row := OverstatPlayerRow{OverstatID: p.ID, Name: p.Name, Team: p.Team, UserID: binding[p.ID], UserName: names[binding[p.ID]],
			Source: "none", Games: p.Games, Before: change.Before, Delta: change.Delta, After: change.After.Rating}
		if row.UserID != "" {
			row.Source = "bound"
		}
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Delta > rows[j].Delta })
	view := overstatImportView(item)
	return &view, rows, nil
}

func (s *Service) accountNames(binding map[string]string) (map[string]string, error) {
	ids := make([]string, 0, len(binding))
	for _, id := range binding {
		if id != "" {
			ids = append(ids, id)
		}
	}
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	var users []model.User
	if err := s.DB.Select("id, username, nickname").Where("id IN ?", ids).Find(&users).Error; err != nil {
		return nil, err
	}
	for _, user := range users {
		out[user.ID] = firstNonBlank(user.Nickname, user.Username)
	}
	return out, nil
}

// DeleteOverstatImport 撤销一场导入：它写进去的对局、成绩、冠军一起去掉，后面的 ELO 重算。选手的绑定留着。
func (s *Service) DeleteOverstatImport(actor *model.User, id string) error {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return err
	}
	item, err := s.loadOverstatImport(id)
	if err != nil {
		return err
	}
	// 导入时更新过积分榜的才清：只算了 ELO 的那种，网站上的成绩是手填的，不动。
	standings := item.TournamentID != "" && item.Data != nil && len(item.Data.Games) > 0 && len(item.Teams) > 0
	var t *model.Tournament
	if item.TournamentID != "" {
		if t, err = s.loadTournament(item.TournamentID); err != nil {
			return err
		}
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error; err != nil {
			return err
		}
		if item.TournamentID != "" {
			if _, settled, err := lockEPEvent(tx, item.TournamentID); err != nil {
				return err
			} else if settled {
				return Conflict(epSourceLocked)
			}
		}
		result := tx.Delete(&model.OverstatImport{}, "id = ? AND updated_at = ?", item.ID, item.UpdatedAt)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return Conflict("导入记录已变更，请刷新后重试")
		}
		if standings {
			if err := clearTournamentMatches(tx, t.ID); err != nil {
				return err
			}
			if err := tx.Model(&model.Tournament{}).Where("id = ?", t.ID).
				Updates(map[string]any{"champion_team_id": "", "status": model.TStatusOngoing}).Error; err != nil {
				return err
			}
		}
		return rebuildElo(tx)
	})
	if err != nil {
		return ErrFromDB(err, "撤销失败，什么都没有改")
	}
	if err := s.afterOverstatChange(t, standings, nil); err != nil {
		return err
	}
	s.RecordAudit(actor, "elo.undo", "overstat_import", item.ID, "撤销导入《"+item.Title+"》")
	return nil
}

// EloLedger 导出某一场之前或之后的全部选手分数，格式和赛果图工具（graphics/）的「ELO_赛后.csv」一样，
// 可以直接当它的「赛前ELO.csv」用。id 为空时导出现在的分数。
func (s *Service) EloLedger(actor *model.User, id string, before bool) (string, []byte, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return "", nil, err
	}
	events, binding, err := loadEloTimeline(s.DB)
	if err != nil {
		return "", nil, err
	}
	full, err := replayElo(events, binding)
	if err != nil {
		return "", nil, err
	}
	cut := full.Events
	if id != "" {
		at := -1
		for i, event := range full.Events {
			if event.ID == id {
				at = i
			}
		}
		if at < 0 {
			return "", nil, NotFound("这场没有计入 ELO")
		}
		cut = full.Events[:at+1]
		if before {
			cut = full.Events[:at]
		}
	}
	replay, err := replayElo(cut, binding)
	if err != nil {
		return "", nil, err
	}
	var players []model.OverstatPlayer
	if err := s.DB.Find(&players).Error; err != nil {
		return "", nil, err
	}
	last := ""
	for _, event := range cut {
		if event.Match != nil {
			last = ledgerEventName(event.Title)
		}
	}
	type line struct {
		row    []string
		rating float64
	}
	lines := make([]line, 0, len(players))
	for _, p := range players {
		st := replay.States[eloKeyOf(binding, p.OverstatID)]
		if st == nil || st.Games == 0 {
			continue // 还没打过
		}
		lines = append(lines, line{[]string{p.OverstatID, p.Name, p.Team, fmt.Sprintf("%.2f", st.Rating),
			strconv.Itoa(st.Games), fmt.Sprintf("%.2f", st.Best), last}, st.Rating})
	}
	sort.SliceStable(lines, func(i, j int) bool {
		if lines[i].rating != lines[j].rating {
			return lines[i].rating > lines[j].rating
		}
		return lines[i].row[1] < lines[j].row[1]
	})
	var buf bytes.Buffer
	buf.WriteString("\ufeff")
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"选手编号", "选手", "战队", "分数", "累计局数", "最高分", "截至"})
	for _, l := range lines {
		_ = w.Write(l.row)
	}
	w.Flush()
	return last, buf.Bytes(), w.Error()
}

// ledgerEventName 把比赛名写成赛果图工具的「赛事名+届」：「训练赛 #1」→「训练赛1」。
// 它拿「截至」这一列和自己要出的那场比，一样就停下，防止同一场加两次分。
func ledgerEventName(title string) string {
	return strings.NewReplacer(" ", "", "\u3000", "", "#", "", "＃", "").Replace(title)
}

// EloPlayerView 是选手列表的一行：同一个账号的几个编号合在一起。
type EloPlayerView struct {
	OverstatIDs []string `json:"overstatIds"`
	Name        string   `json:"name"`
	Team        string   `json:"team"`
	UserID      string   `json:"userId"`
	UserName    string   `json:"userName"`
	Rating      float64  `json:"rating"`
	Games       int      `json:"games"`
}

// EloPlayers 按分数从高到低列出选手。q 搜名字、编号；搜的时候连没打过比赛的网站账号也列出来，方便改分和绑定。
func (s *Service) EloPlayers(actor *model.User, q string, unbound bool) ([]EloPlayerView, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	var players []model.OverstatPlayer
	if err := s.DB.Order("rating DESC, name").Find(&players).Error; err != nil {
		return nil, err
	}
	binding := make(map[string]string, len(players))
	for _, p := range players {
		binding[p.OverstatID] = p.UserID
	}
	names, err := s.accountNames(binding)
	if err != nil {
		return nil, err
	}
	out := make([]EloPlayerView, 0, len(players))
	at := map[string]int{}
	for _, p := range players {
		if i, ok := at[p.UserID]; ok && p.UserID != "" {
			out[i].OverstatIDs = append(out[i].OverstatIDs, p.OverstatID)
			continue
		}
		if p.UserID != "" {
			at[p.UserID] = len(out)
		}
		out = append(out, EloPlayerView{OverstatIDs: []string{p.OverstatID}, Name: p.Name, Team: p.Team, UserID: p.UserID,
			UserName: names[p.UserID], Rating: roundElo(p.Rating), Games: p.Games})
	}
	q = strings.ToLower(strings.TrimSpace(q))
	matched := map[string]bool{} // 按账号资料（EA ID 等）搜到的，名字里没有关键词也要留下
	if q != "" && !unbound {
		var users []model.User
		like := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(q) + "%"
		if err := s.DB.Select("id, username, nickname, elo_rating, elo_games").
			Where("lower(username) LIKE ? OR lower(nickname) LIKE ? OR lower(ea_id) LIKE ?", like, like, like).
			Order("username").Limit(50).Find(&users).Error; err != nil {
			return nil, err
		}
		for i := range users {
			if _, ok := at[users[i].ID]; !ok {
				rating, games := playerEloSnapshot(&users[i])
				name := firstNonBlank(users[i].Nickname, users[i].Username)
				out = append(out, EloPlayerView{OverstatIDs: []string{}, Name: name, UserID: users[i].ID, UserName: name, Rating: rating, Games: games})
			}
			matched[users[i].ID] = true
		}
	}
	kept := out[:0]
	for _, row := range out {
		if unbound && row.UserID != "" {
			continue
		}
		text := strings.ToLower(strings.Join(append([]string{row.Name, row.Team, row.UserName}, row.OverstatIDs...), "\n"))
		if q == "" || matched[row.UserID] || strings.Contains(text, q) {
			kept = append(kept, row)
		}
	}
	if len(kept) > eloPlayersLimit {
		kept = kept[:eloPlayersLimit]
	}
	return kept, nil
}

// BindOverstatPlayer 给一个 Overstat 编号绑账号（userID 为空是解绑），然后重算。
func (s *Service) BindOverstatPlayer(actor *model.User, overstatID, userID string, expectedUserID *string) error {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return err
	}
	var player model.OverstatPlayer
	if err := s.DB.First(&player, "overstat_id = ?", overstatID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("找不到这名选手")
		}
		return err
	}
	detail := fmt.Sprintf("%s（%s）解除绑定", player.Name, overstatID)
	if userID != "" {
		user, err := s.eloAccount(userID)
		if err != nil {
			return err
		}
		userID, detail = user.ID, fmt.Sprintf("%s（%s）绑定到 %s", player.Name, overstatID, user.Username)
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := lockOverstatBindings(tx); err != nil {
			return err
		}
		var current model.OverstatPlayer
		if err := tx.First(&current, "overstat_id = ?", overstatID).Error; err != nil {
			return err
		}
		if current.UserID != player.UserID || (expectedUserID != nil && *expectedUserID != current.UserID) {
			return Conflict("绑定已经变化，请刷新后重试")
		}
		if userID != "" {
			return bindOverstatAccount(tx, overstatID, current.Name, userID, actor.ID)
		}
		if err := tx.Model(&model.OverstatPlayer{}).Where("overstat_id = ?", overstatID).
			Updates(map[string]any{"user_id": nil, "bound_by": actor.ID, "binding_source": "unbound"}).Error; err != nil {
			return err
		}
		return rebuildElo(tx)
	})
	if err != nil {
		return ErrFromDB(err, "绑定失败")
	}
	s.InvalidatePoints()
	s.RecordAudit(actor, "elo.bind", "overstat_player", overstatID, detail)
	return nil
}

func (s *Service) eloAccount(userID string) (*model.User, error) {
	if _, err := uuid.Parse(userID); err != nil {
		return nil, BadRequest("账号不对")
	}
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("找不到这个账号")
		}
		return nil, err
	}
	return &user, nil
}

// EloAdjustmentInput 是手动改分：加减多少、为什么。
type EloAdjustmentInput struct {
	UserID     string  `json:"userId"`
	OverstatID string  `json:"overstatId"`
	Delta      float64 `json:"delta"`
	Reason     string  `json:"reason"`
}

// EloAdjustmentView 是一条改分记录。
type EloAdjustmentView struct {
	ID        string    `json:"id"`
	Player    string    `json:"player"`
	Delta     float64   `json:"delta"`
	Reason    string    `json:"reason"`
	Operator  string    `json:"operator"`
	CreatedAt time.Time `json:"createdAt"`
}

// AdjustElo 手动加减分。记成时间线上的一件事，之后重算也不会丢。
func (s *Service) AdjustElo(actor *model.User, in EloAdjustmentInput) error {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return err
	}
	row := model.EloAdjustment{ID: uuid.NewString(), Delta: scoring.RoundElo(in.Delta), Reason: strings.TrimSpace(in.Reason),
		CreatedBy: actor.ID, CreatedAt: time.Now().UTC()}
	if row.Delta == 0 || row.Delta < -maxEloAdjustment || row.Delta > maxEloAdjustment {
		return BadRequest("加减分需在 1-%d 之间", maxEloAdjustment)
	}
	if n := len([]rune(row.Reason)); n < 2 || n > 200 {
		return BadRequest("请写明原因（2-200 个字）")
	}
	who := ""
	if in.UserID != "" {
		user, err := s.eloAccount(in.UserID)
		if err != nil {
			return err
		}
		row.UserID, who = user.ID, firstNonBlank(user.Nickname, user.Username)
	} else {
		var player model.OverstatPlayer
		if err := s.DB.First(&player, "overstat_id = ?", in.OverstatID).Error; err != nil {
			return NotFound("找不到这名选手")
		}
		row.OverstatID, who = player.OverstatID, player.Name
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		return rebuildElo(tx)
	})
	if err != nil {
		return ErrFromDB(err, "改分失败")
	}
	s.InvalidatePoints()
	s.RecordAudit(actor, "elo.adjust", "elo_adjustment", row.ID, fmt.Sprintf("%s %+g：%s", who, row.Delta, row.Reason))
	return nil
}

// EloAdjustments 列出手动改分的记录，新的在前。
func (s *Service) EloAdjustments(actor *model.User) ([]EloAdjustmentView, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	var rows []model.EloAdjustment
	if err := s.DB.Order("created_at DESC").Limit(200).Find(&rows).Error; err != nil {
		return nil, err
	}
	people, guests := map[string]string{}, []string{}
	for _, row := range rows {
		people["u"+row.UserID], people["o"+row.CreatedBy] = row.UserID, row.CreatedBy
		guests = append(guests, row.OverstatID)
	}
	names, err := s.accountNames(people)
	if err != nil {
		return nil, err
	}
	var players []model.OverstatPlayer
	if len(guests) > 0 {
		if err := s.DB.Select("overstat_id, name").Where("overstat_id IN ?", guests).Find(&players).Error; err != nil {
			return nil, err
		}
	}
	byID := map[string]string{}
	for _, p := range players {
		byID[p.OverstatID] = p.Name
	}
	out := make([]EloAdjustmentView, 0, len(rows))
	for _, row := range rows {
		out = append(out, EloAdjustmentView{ID: row.ID, Player: firstNonBlank(names[row.UserID], byID[row.OverstatID]), Delta: row.Delta,
			Reason: row.Reason, Operator: names[row.CreatedBy], CreatedAt: row.CreatedAt})
	}
	return out, nil
}

// DeleteEloAdjustment 撤销一次手动改分。
func (s *Service) DeleteEloAdjustment(actor *model.User, id string) error {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return err
	}
	if _, err := uuid.Parse(id); err != nil {
		return NotFound("找不到这条记录")
	}
	var row model.EloAdjustment
	if err := s.DB.First(&row, "id = ?", id).Error; err != nil {
		return NotFound("找不到这条记录")
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Delete(&model.EloAdjustment{}, "id = ?", row.ID).Error; err != nil {
			return err
		}
		return rebuildElo(tx)
	})
	if err != nil {
		return ErrFromDB(err, "撤销失败")
	}
	s.InvalidatePoints()
	s.RecordAudit(actor, "elo.adjust_undo", "elo_adjustment", row.ID, fmt.Sprintf("撤销改分 %+g：%s", row.Delta, row.Reason))
	return nil
}

package service

import (
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 个人 ELO 永远是「从头算到尾」的结果：把导入过的比赛和手动改分按时间排好，
// 每个人从 2400 开始依次结算（2026-12-16 维护者定的）。
//
// 这样重导、撤销、补导以前的比赛、换绑账号，都只要重算一遍，不会把后面的分弄丢，
// 同一份数据算几次结果都一样。比赛一年也就几百场、每场几十人，重算一次很快。

// eloRebuildLock 让重算一次只跑一个（Postgres 事务级咨询锁）。
const eloRebuildLock = 20261216

// eloEvent 是时间线上的一件事：Match 不为空是一场比赛，否则是手动改分。
type eloEvent struct {
	ID           string
	TournamentID string
	Title        string
	At           time.Time
	Created      time.Time
	Weight       float64
	Match        *overstat.Match
	// 手动改分
	PlayerKey string
	Delta     float64
}

// eloState 是一名选手当前的分数。
type eloState struct {
	Rating float64
	Games  int
	Best   float64
}

// eloChange 是一名选手在一件事里的变化。
type eloChange struct {
	Event      int // 第几件事
	Key        string
	OverstatID string
	Name       string
	Team       string
	LobbyGames int
	Before     float64
	Delta      float64
	After      eloState
	Result     scoring.LobbyResult
}

type eloReplay struct {
	Events  []eloEvent
	States  map[string]*eloState
	Changes []eloChange
}

// eloUserKey / eloGuestKey：绑了账号的按账号算，没绑的按 Overstat 编号算。
func eloUserKey(userID string) string      { return "user:" + userID }
func eloGuestKey(overstatID string) string { return "overstat:" + overstatID }

func eloKeyOf(binding map[string]string, overstatID string) string {
	if userID := binding[overstatID]; userID != "" {
		return eloUserKey(userID)
	}
	return eloGuestKey(overstatID)
}

// replayElo 把全部事件按时间顺序算一遍。binding：Overstat 编号 → 账号。
func replayElo(events []eloEvent, binding map[string]string) (*eloReplay, error) {
	return replayFrom(events, binding, nil)
}

// replayFrom 从给定的分数（Overstat 编号 → 状态，nil 就是都从 2400 起）开始算。
func replayFrom(events []eloEvent, binding map[string]string, start map[string]*eloState) (*eloReplay, error) {
	ordered := append([]eloEvent(nil), events...)
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if !a.At.Equal(b.At) {
			return a.At.Before(b.At)
		}
		if !a.Created.Equal(b.Created) {
			return a.Created.Before(b.Created)
		}
		return a.ID < b.ID
	})
	out := &eloReplay{Events: ordered, States: map[string]*eloState{}}
	for id, st := range start {
		copied := *st
		out.States[eloKeyOf(binding, id)] = &copied
	}
	state := func(key string) *eloState {
		if out.States[key] == nil {
			out.States[key] = &eloState{Rating: scoring.EloInitRating, Best: scoring.EloInitRating}
		}
		return out.States[key]
	}
	for n := range ordered {
		event := &ordered[n]
		if event.Match == nil {
			st := state(event.PlayerKey)
			before := st.Rating
			// 不让分数掉到 0 以下：0 在别处表示「还没有分」。
			st.Rating = scoring.RoundElo(math.Max(1, before+event.Delta))
			st.Best = math.Max(st.Best, st.Rating)
			out.Changes = append(out.Changes, eloChange{Event: n, Key: event.PlayerKey, Before: before,
				Delta: scoring.RoundElo(st.Rating - before), After: *st})
			continue
		}
		players := event.Match.Players
		lobby := make([]scoring.LobbyPlayer, len(players))
		seen := make(map[string]string, len(players))
		for i := range players {
			key := eloKeyOf(binding, players[i].ID)
			if other, ok := seen[key]; ok {
				return nil, BadRequest("「%s」里 %s 和 %s 绑的是同一个账号", event.Title, other, players[i].Name)
			}
			seen[key] = players[i].Name
			lobby[i] = lobbyPlayerOf(&players[i], state(key))
		}
		results, err := scoring.RateLobby(lobby, scoring.EloFullLobby, event.Weight)
		if err != nil {
			return nil, BadRequest("「%s」算不了 ELO：%s", event.Title, err.Error())
		}
		for i := range players {
			key := eloKeyOf(binding, players[i].ID)
			st := state(key)
			before := st.Rating
			st.Rating = scoring.RoundElo(before + results[i].Delta)
			st.Games += players[i].Games
			st.Best = math.Max(st.Best, st.Rating)
			out.Changes = append(out.Changes, eloChange{Event: n, Key: key, OverstatID: players[i].ID, Name: players[i].Name,
				Team: players[i].Team, LobbyGames: players[i].Games, Before: before, Delta: results[i].Delta, After: *st, Result: results[i]})
		}
	}
	return out, nil
}

// lobbyPlayerOf 把全场合计换成每局平均，和 graphics/data.py 的 rate() 一致。
// 承伤、净伤害两列 v6.0.1 起也读进来：哪个缺了哪个是 nil，净伤害缺了
// 由结算端按 伤害 − 承伤 反算（Overstat 的 Dmg. Diff 列常常整列是 "-"）。
func lobbyPlayerOf(p *overstat.Player, st *eloState) scoring.LobbyPlayer {
	games := float64(max(p.Games, 1))
	player := scoring.LobbyPlayer{
		Team: p.Team, Rating: st.Rating, Games: st.Games,
		EverTop:  st.Games > 0 && st.Best >= scoring.EloInitRating,
		AvgPlace: p.Place, LobbyGames: p.Games,
		Kills: float64(p.Kills) / games, Damage: float64(p.Damage) / games, Assists: float64(p.Assists) / games,
		Knocks: float64(p.Knocks) / games, Survival: float64(p.Survival) / games, Revives: float64(p.Revives) / games,
	}
	if p.TeamKills > 0 {
		rate := math.Min(1, float64(p.Kills+p.Assists)/float64(p.TeamKills))
		player.Participation = &rate
	}
	if p.DamageTaken != nil {
		taken := float64(*p.DamageTaken) / games
		player.DmgTaken = &taken
	}
	if p.DmgDiff != nil {
		diff := float64(*p.DmgDiff) / games
		player.DamageDiff = &diff
	}
	return player
}

// importEvent 把一条导入变成时间线上的事件；不计入 ELO、还没打完的返回 false。
func importEvent(item *model.OverstatImport) (eloEvent, bool) {
	if !item.EloEnabled || !item.Final || item.Data == nil {
		return eloEvent{}, false
	}
	return eloEvent{ID: item.ID, TournamentID: item.TournamentID, Title: item.Title, At: item.PlayedAt,
		Created: item.CreatedAt, Weight: item.EloWeight, Match: item.Data}, true
}

// loadEloTimeline 读全部事件和绑定。
func loadEloTimeline(db *gorm.DB) ([]eloEvent, map[string]string, error) {
	var players []model.OverstatPlayer
	if err := db.Select("overstat_id, user_id").Find(&players).Error; err != nil {
		return nil, nil, err
	}
	binding := make(map[string]string, len(players))
	for _, p := range players {
		binding[p.OverstatID] = p.UserID
	}
	var imports []model.OverstatImport
	if err := db.Where("elo_enabled AND final").Find(&imports).Error; err != nil {
		return nil, nil, err
	}
	events := make([]eloEvent, 0, len(imports))
	for i := range imports {
		if event, ok := importEvent(&imports[i]); ok {
			events = append(events, event)
		}
	}
	var adjustments []model.EloAdjustment
	if err := db.Find(&adjustments).Error; err != nil {
		return nil, nil, err
	}
	for _, a := range adjustments {
		key := eloUserKey(a.UserID)
		if a.UserID == "" {
			key = eloKeyOf(binding, a.OverstatID)
		}
		events = append(events, eloEvent{ID: a.ID, Title: "手动调整：" + a.Reason, At: a.CreatedAt, Created: a.CreatedAt,
			PlayerKey: key, Delta: a.Delta})
	}
	return events, binding, nil
}

// rebuildElo 重算全部 ELO 并写回：选手账号上的分数、Overstat 选手的分数、变化记录。
// 必须在事务里调用；导入、撤销、改分、绑定之后都要调一次。
func rebuildElo(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error; err != nil {
		return err
	}
	events, binding, err := loadEloTimeline(tx)
	if err != nil {
		return err
	}
	replay, err := replayElo(events, binding)
	if err != nil {
		return err
	}

	if err := tx.Where("1 = 1").Delete(&model.EloHistory{}).Error; err != nil {
		return err
	}
	users := map[string]*eloState{}
	for key, st := range replay.States {
		if id, ok := cutEloUserKey(key); ok {
			users[id] = st
		}
	}
	ids := make([]string, 0, len(users))
	for id := range users {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	// 账号可能已经删掉：只给还在的写。
	var alive []string
	if len(ids) > 0 {
		if err := tx.Model(&model.User{}).Where("id IN ?", ids).Pluck("id", &alive).Error; err != nil {
			return err
		}
	}
	exists := make(map[string]bool, len(alive))
	for _, id := range alive {
		exists[id] = true
	}
	histories := make([]model.EloHistory, 0, len(replay.Changes))
	for _, change := range replay.Changes {
		userID, ok := cutEloUserKey(change.Key)
		if !ok || !exists[userID] {
			continue
		}
		event := replay.Events[change.Event]
		row := model.EloHistory{ID: uuid.NewString(), UserID: userID, Kind: "adjust", Title: event.Title,
			RatingBefore: change.Before, RatingAfter: change.After.Rating, Delta: change.Delta, CreatedAt: event.At}
		if event.Match != nil {
			row.Kind, row.ImportID, row.TournamentID = "match", event.ID, event.TournamentID
			row.PlacementScore, row.ExpectedScore, row.PerformanceScore = change.Result.Placement, change.Result.Expected, change.Result.Performance
			row.KFactor, row.StageWeight = change.Result.K, event.Weight
		}
		histories = append(histories, row)
	}
	if len(histories) > 0 {
		if err := tx.CreateInBatches(&histories, 200).Error; err != nil {
			return err
		}
	}

	// 时间线上没有的人回到起始分（例如他唯一一场被撤销了）。
	reset := tx.Model(&model.User{}).Where("elo_games <> 0 OR elo_rating <> ? OR elo_ever_top", scoring.EloInitRating)
	if len(alive) > 0 {
		reset = reset.Where("id NOT IN ?", alive)
	}
	if err := reset.Updates(map[string]any{"elo_rating": scoring.EloInitRating, "elo_games": 0, "elo_ever_top": false}).Error; err != nil {
		return err
	}
	for _, id := range alive {
		st := users[id]
		if err := tx.Model(&model.User{}).Where("id = ?", id).Updates(map[string]any{
			"elo_rating": st.Rating, "elo_games": st.Games, "elo_ever_top": st.Games > 0 && st.Best >= scoring.EloInitRating,
		}).Error; err != nil {
			return err
		}
	}
	for overstatID := range binding {
		st := replay.States[eloKeyOf(binding, overstatID)]
		if st == nil {
			st = &eloState{Rating: scoring.EloInitRating, Best: scoring.EloInitRating}
		}
		if err := tx.Model(&model.OverstatPlayer{}).Where("overstat_id = ?", overstatID).
			UpdateColumns(map[string]any{"rating": st.Rating, "games": st.Games, "best": st.Best}).Error; err != nil {
			return err
		}
	}
	return nil
}

func cutEloUserKey(key string) (string, bool) {
	const prefix = "user:"
	if len(key) <= len(prefix) || key[:len(prefix)] != prefix {
		return "", false
	}
	return key[len(prefix):], true
}

// MigrateEloToOverstat 启动时跑一次：清掉以前按局结算的 ELO，改成从 Overstat 的数据算。
// 旧记录的 kind 是空的，重算以后就没有了，所以第二次启动什么也不做。
func (s *Service) MigrateEloToOverstat() error {
	var legacy int64
	if err := s.DB.Model(&model.EloHistory{}).Where("kind = ''").Count(&legacy).Error; err != nil {
		return err
	}
	if legacy == 0 {
		return nil
	}
	if err := s.DB.Transaction(rebuildElo); err != nil {
		return fmt.Errorf("清理旧 ELO 失败：%w", err)
	}
	s.InvalidatePoints()
	return nil
}

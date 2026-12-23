package service

import (
	"log"
	"math/rand"
	"slices"
	"sort"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 落点：跳伞 / 随机跳点 / 选点（2026-12-16 维护者定的，代替原来的跳点板）。规则引擎在 landing_draft.go。
//
// 时间线：报名截止时抽签（随机跳点这时就出结果，选点只抽顺序）→ 开赛前 LandingLead 分钟开始选点
// → 开赛前 landingFinishLead 还没选完的，剩下的随机分。
// 没有单独的定时器：每次有人看、有人选，以及后台任务每 30 秒扫一遍时，都把进度推到现在。

const (
	landingFinishLead     = 10 * time.Minute
	defaultLandingLead    = 60 // 分钟
	defaultLandingSeconds = 60
)

// 能选的开始时间（开赛前几分钟）和每队时限（秒）。
var (
	landingLeads   = []int{30, 60, 90, 120}
	landingSeconds = []int{30, 60, 90}
)

// landingInput 是建赛和编辑时关于落点的几项；空的按默认。
type landingInput struct {
	Mode    string
	Maps    []string
	Order   string
	Lead    int
	Seconds int
}

// normalizeLanding 校验并补默认值（纯函数）。
func normalizeLanding(in landingInput) (landingInput, error) {
	if in.Mode == "" {
		in.Mode = model.LandingShip
	}
	if !slices.Contains([]string{model.LandingShip, model.LandingRandom, model.LandingDraft}, in.Mode) {
		return in, BadRequest("落点方式只能是跳伞、随机跳点或选点")
	}
	maps := make([]string, 0, len(in.Maps))
	for _, id := range in.Maps {
		if model.LandingMapByID(id) == nil {
			return in, BadRequest("没有这张地图的落点：%s", id)
		}
		if slices.Contains(maps, id) {
			return in, BadRequest("地图重复了")
		}
		maps = append(maps, id)
	}
	in.Maps = maps
	if in.Mode == model.LandingShip {
		in.Maps = []string{}
	} else if len(maps) == 0 {
		return in, BadRequest("请选择这场比赛打哪几张地图")
	}
	if in.Order == "" {
		in.Order = model.LandingOrderSnake
	}
	if in.Order != model.LandingOrderSnake && in.Order != model.LandingOrderElo {
		return in, BadRequest("选点顺序只能是抽签或按平均 ELO")
	}
	if in.Lead == 0 {
		in.Lead = defaultLandingLead
	}
	if in.Seconds == 0 {
		in.Seconds = defaultLandingSeconds
	}
	if !slices.Contains(landingLeads, in.Lead) || !slices.Contains(landingSeconds, in.Seconds) {
		return in, BadRequest("选点的开始时间或时限不对")
	}
	return in, nil
}

// landingOf 读赛事上的落点设置；以前建的赛事是空的，按跳伞算。
func landingOf(t *model.Tournament) landingInput {
	in, err := normalizeLanding(landingInput{Mode: t.LandingMode, Maps: t.LandingMaps, Order: t.LandingOrder, Lead: t.LandingLead, Seconds: t.LandingSeconds})
	if err != nil {
		return landingInput{Mode: model.LandingShip, Maps: []string{}, Order: model.LandingOrderSnake, Lead: defaultLandingLead, Seconds: defaultLandingSeconds}
	}
	return in
}

// landingPatch 把编辑里改到的几项合进现有设置，返回要写的列；没改到落点时返回 nil。
func landingPatch(t *model.Tournament, patch TournamentPatch, now time.Time) (map[string]any, error) {
	if patch.LandingMode == nil && patch.LandingMaps == nil && patch.LandingOrder == nil && patch.LandingLead == nil && patch.LandingSeconds == nil {
		return nil, nil
	}
	open := t.Status == model.TStatusDraft || (t.Status == model.TStatusRegistering && now.Before(effectiveRegistrationClose(t)))
	if !open {
		return nil, Conflict("报名已经截止，落点方式不能再改")
	}
	next := landingOf(t)
	if patch.LandingMode != nil {
		next.Mode = *patch.LandingMode
	}
	if patch.LandingMaps != nil {
		next.Maps = *patch.LandingMaps
	}
	if patch.LandingOrder != nil {
		next.Order = *patch.LandingOrder
	}
	if patch.LandingLead != nil {
		next.Lead = *patch.LandingLead
	}
	if patch.LandingSeconds != nil {
		next.Seconds = *patch.LandingSeconds
	}
	next, err := normalizeLanding(next)
	if err != nil {
		return nil, err
	}
	return map[string]any{"landing_mode": next.Mode, "landing_maps": model.StringList(next.Maps), "landing_order": next.Order,
		"landing_lead": next.Lead, "landing_seconds": next.Seconds}, nil
}

// LandingTeamView 是选点顺序里的一支队；Picks 是 地图编号 → 落点编号。
type LandingTeamView struct {
	TeamID  string `json:"teamId"`
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	LogoURL string `json:"logoUrl"`
	Away    bool   `json:"away"`
	// Miss 是轮到没选的次数（轮空）；满 landingMissLimit 系统代选。
	Miss  int               `json:"miss"`
	Picks map[string]string `json:"picks"`
	// Random 里是网站分的那几张图。
	Random []string `json:"random"`
}

// LandingView 是 GET /api/tournaments/:id/landing 的响应。
type LandingView struct {
	Mode string `json:"mode"`
	// Phase：open 还在报名 / scheduled 顺序已抽、等开始 / picking 正在选 / done 已经定了；跳伞的是 ship。
	Phase    string             `json:"phase"`
	Maps     []model.LandingMap `json:"maps"`
	Order    string             `json:"order"`
	Seconds  int                `json:"seconds"`
	DrawAt   time.Time          `json:"drawAt"`  // 抽签的时间（报名截止）
	StartAt  time.Time          `json:"startAt"` // 选点开始的时间
	Now      time.Time          `json:"now"`     // 服务器时间，倒计时按它校准
	Teams    []LandingTeamView  `json:"teams"`
	Current  string             `json:"current"`
	Makeup   bool               `json:"makeup"`
	TurnEnds *time.Time         `json:"turnEnds"`
	Upcoming []string           `json:"upcoming"` // 接下来轮到的队，含补选
	MyTeamID string             `json:"myTeamId"`
	// CanPick：现在能替当前这支队选（它的队长，或管理员、主办人）；CanReturn：我是队长、我的队被标成离开。
	CanPick   bool `json:"canPick"`
	CanReturn bool `json:"canReturn"`
	CanManage bool `json:"canManage"`
}

// landingBoard 是一次读取到的全部内容。
type landingBoard struct {
	tournament *model.Tournament
	setting    landingInput
	draft      *model.LandingProgress
	picks      []model.LandingPick
	teams      map[string]*model.Team
	confirmed  []string
	// prevCurrent / prevTurnAt 是本次读取「推进超时之前」的轮次归属（波 P16）：
	// 队长在倒计时边界提交时，POST 到达时轮次可能刚好被超时顺延或系统代选，
	// PickLanding 用这两值做宽限判定，不再把合法提交当成「还没轮到你们队」吞掉。
	prevCurrent string
	prevTurnAt  time.Time
}

func (b *landingBoard) startAt() time.Time {
	return b.tournament.StartsAt.Add(-time.Duration(b.setting.Lead) * time.Minute)
}

func (b *landingBoard) turn() time.Duration { return time.Duration(b.setting.Seconds) * time.Second }

func (b *landingBoard) picked(team, mapID string) bool {
	return slices.ContainsFunc(b.picks, func(p model.LandingPick) bool { return p.TeamID == team && p.Map == mapID })
}

// freeSpots 是这张图上还没人选的落点。
func (b *landingBoard) freeSpots(mapID string) []string {
	var free []string
	for _, spot := range model.LandingMapByID(mapID).Spots {
		if !slices.ContainsFunc(b.picks, func(p model.LandingPick) bool { return p.Map == mapID && p.Spot == spot.ID }) {
			free = append(free, spot.ID)
		}
	}
	return free
}

func (b *landingBoard) addPick(tx *gorm.DB, team, mapID, spot string, random bool, now time.Time) error {
	pick := model.LandingPick{ID: uuid.NewString(), TournamentID: b.tournament.ID, Map: mapID, TeamID: team, Spot: spot, Random: random, PickedAt: now}
	if err := tx.Create(&pick).Error; err != nil {
		return err
	}
	b.picks = append(b.picks, pick)
	return nil
}

// fillRandom 给还没有落点的队，从剩下的点里随机分。
func (b *landingBoard) fillRandom(tx *gorm.DB, now time.Time) error {
	teams := slices.Clone(b.confirmed)
	for _, mapID := range b.setting.Maps {
		rand.Shuffle(len(teams), func(i, j int) { teams[i], teams[j] = teams[j], teams[i] })
		free := b.freeSpots(mapID)
		rand.Shuffle(len(free), func(i, j int) { free[i], free[j] = free[j], free[i] })
		for _, team := range teams {
			if b.picked(team, mapID) {
				continue
			}
			if len(free) == 0 {
				return nil // 队伍比落点多：分完为止
			}
			if err := b.addPick(tx, team, mapID, free[0], true, now); err != nil {
				return err
			}
			free = free[1:]
		}
	}
	return nil
}

// autoAssign 系统替 team 选一个：它没选过的图里随机拿一个落点；只剩一个落点就是被动拿最后一个。
// 返回选了哪张图、哪个点。它没图可选了（都选过了）返回 false。
func (b *landingBoard) autoAssign(tx *gorm.DB, team string, now time.Time) (string, string, bool) {
	for _, mapID := range b.setting.Maps {
		if b.picked(team, mapID) {
			continue
		}
		free := b.freeSpots(mapID)
		if len(free) == 0 {
			continue
		}
		rand.Shuffle(len(free), func(i, j int) { free[i], free[j] = free[j], free[i] })
		if err := b.addPick(tx, team, mapID, free[0], true, now); err != nil {
			return "", "", false
		}
		return mapID, free[0], true
	}
	return "", "", false
}

// resolveAutoPicks 轮到就轮空满 landingMissLimit 次的队：不给窗口，系统直接代选，选完接着往下轮。
// 在 advanceLandingBoard 和 PickLanding 里调；纯函数引擎只管数轮空，落点在这里写。
func (s *Service) resolveAutoPicks(b *landingBoard, tx *gorm.DB, st *model.LandingState, now time.Time) {
	for st.Current != "" && !st.Makeup && st.Miss[st.Current] >= landingMissLimit {
		team := st.Current
		if mapID, spot, ok := b.autoAssign(tx, team, now); ok {
			s.notifyLandingAuto(b, team, mapID, spot)
		}
		finishLandingTurn(st, now)
	}
}

// notifyLandingAuto 告诉队长：轮到没选，轮空满三次了，系统替你们队选了。
func (s *Service) notifyLandingAuto(b *landingBoard, team, mapID, spot string) {
	t := b.teams[team]
	if t == nil || t.CaptainID == "" {
		return
	}
	mapName, spotName := mapID, spot
	if m := model.LandingMapByID(mapID); m != nil {
		mapName = m.Name
		for _, s := range m.Spots {
			if s.ID == spot {
				spotName = s.Name
			}
		}
	}
	s.notify(t.CaptainID, NotifyLanding, "系统替你们队选了落点",
		"轮到没选，轮空满三次了。"+mapName+" 自动选了「"+spotName+"」。",
		"/tournaments/"+b.tournament.ID+"#landing")
}

// withLanding 锁住这场比赛的落点，推进到现在，再执行 act（可以为空）。
func (s *Service) withLanding(identifier string, act func(tx *gorm.DB, b *landingBoard, now time.Time) error) (*landingBoard, error) {
	t, err := s.loadTournament(identifier)
	if err != nil {
		return nil, err
	}
	b := &landingBoard{tournament: t, setting: landingOf(t)}
	if b.setting.Mode == model.LandingShip {
		if act != nil {
			return nil, Conflict("这场比赛是跳伞，不用选点")
		}
		return b, nil
	}
	now := time.Now().UTC()
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?))", "landing:"+t.ID).Error; err != nil {
			return err
		}
		if b.confirmed, b.teams, err = s.confirmedLandingTeams(tx, t.ID); err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Order("picked_at, id").Find(&b.picks).Error; err != nil {
			return err
		}
		var draft model.LandingProgress
		if err := tx.Where("tournament_id = ?", t.ID).Limit(1).Find(&draft).Error; err != nil {
			return err
		}
		if draft.TournamentID != "" {
			b.draft = &draft
		}
		// 波 P16：记下推进前的轮次归属，PickLanding 的宽限判定要用。
		if b.draft != nil {
			b.prevCurrent = b.draft.State.Current
			b.prevTurnAt = b.draft.State.TurnAt
		}
		if err := s.advanceLandingBoard(tx, b, now); err != nil {
			return err
		}
		if act != nil {
			if err := act(tx, b, now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, ErrFromDB(err, "读取落点失败")
	}
	return b, nil
}

// advanceLandingBoard 到点抽签、到点开始、超时跳过、收尾随机分，都在这里。
func (s *Service) advanceLandingBoard(tx *gorm.DB, b *landingBoard, now time.Time) error {
	t := b.tournament
	live := t.Status == model.TStatusRegistering || t.Status == model.TStatusCheckin
	if !live || now.Before(effectiveRegistrationClose(t)) || len(b.confirmed) == 0 {
		return nil // 还在报名，或者比赛已经开始、结束：不再变
	}
	if b.draft == nil {
		order, err := s.drawLandingOrder(tx, b)
		if err != nil {
			return err
		}
		b.draft = &model.LandingProgress{TournamentID: t.ID, CreatedAt: now,
			State: newLandingState(order, len(b.setting.Maps), b.setting.Order == model.LandingOrderSnake)}
		if b.setting.Mode == model.LandingRandom {
			// 波 P32：随机跳点 = 游戏自己随机。网站不再抽签分点、不发
			// 「落点抽好」通知——报名截止只落一行进度记录。
			b.draft.FinishedAt = &now
		}
		if err := tx.Create(b.draft).Error; err != nil {
			return err
		}
		if b.setting.Mode != model.LandingRandom {
			s.notifyLandingDrawn(b)
		}
	}
	st := b.draft.State
	dirty := syncLandingTeams(st, b.confirmed, len(b.setting.Maps), now)
	if dirty {
		// 退赛的队把点让出来
		if err := tx.Where("tournament_id = ? AND team_id NOT IN ?", t.ID, b.confirmed).Delete(&model.LandingPick{}).Error; err != nil {
			return err
		}
		b.picks = slices.DeleteFunc(b.picks, func(p model.LandingPick) bool { return !slices.Contains(b.confirmed, p.TeamID) })
	}
	if b.draft.FinishedAt == nil && b.setting.Mode == model.LandingDraft {
		if start := b.startAt(); b.draft.StartedAt == nil && !now.Before(start) {
			b.draft.StartedAt, dirty = &start, true
			nextLandingTurn(st, start)
		}
		if b.draft.StartedAt != nil {
			before := st.TurnAt
			open := advanceLanding(st, now, b.turn())
			s.resolveAutoPicks(b, tx, st, now) // 轮到就轮空满三次的：系统代选
			if st.Current == "" {
				open = false
			}
			dirty = dirty || !st.TurnAt.Equal(before) || !open
			if !open || !now.Before(t.StartsAt.Add(-landingFinishLead)) {
				b.draft.FinishedAt, dirty = &now, true
				st.Current, st.Queue, st.Ready = "", nil, nil
			}
		}
	}
	if b.draft.FinishedAt != nil && b.setting.Mode == model.LandingDraft {
		if err := b.fillRandom(tx, now); err != nil { // 没来的、后来补进来的
			return err
		}
	}
	if dirty {
		return tx.Save(b.draft).Error
	}
	return nil
}

// drawLandingOrder 抽顺序：随机，或者按上场名单的平均 ELO 从高到低。
func (s *Service) drawLandingOrder(tx *gorm.DB, b *landingBoard) ([]string, error) {
	order := slices.Clone(b.confirmed)
	rand.Shuffle(len(order), func(i, j int) { order[i], order[j] = order[j], order[i] })
	if b.setting.Order != model.LandingOrderElo {
		return order, nil
	}
	var regs []model.Registration
	if err := tx.Where("tournament_id = ? AND status = ?", b.tournament.ID, model.RegConfirmed).Find(&regs).Error; err != nil {
		return nil, err
	}
	average := map[string]float64{}
	for _, reg := range regs {
		var ids []string
		for _, entry := range reg.Roster {
			if entry.UserID != "" {
				ids = append(ids, entry.UserID)
			}
		}
		var users []model.User
		if len(ids) > 0 {
			if err := tx.Select("id, elo_rating, elo_games").Where("id IN ?", ids).Find(&users).Error; err != nil {
				return nil, err
			}
		}
		average[reg.TeamID] = averageElo(users)
	}
	sort.SliceStable(order, func(i, j int) bool { return average[order[i]] > average[order[j]] }) // 同分的按抽签先后
	return order, nil
}

// confirmedLandingTeams 读已确认报名的战队，按报名先后。
func (s *Service) confirmedLandingTeams(tx *gorm.DB, tournamentID string) ([]string, map[string]*model.Team, error) {
	var regs []model.Registration
	if err := tx.Preload("Team").Where("tournament_id = ? AND status = ?", tournamentID, model.RegConfirmed).
		Order("created_at, id").Find(&regs).Error; err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(regs))
	teams := make(map[string]*model.Team, len(regs))
	for i := range regs {
		if regs[i].Team != nil {
			ids = append(ids, regs[i].TeamID)
			teams[regs[i].TeamID] = regs[i].Team
		}
	}
	return ids, teams, nil
}

// notifyLandingDrawn 抽签后告诉每支队的队长。
func (s *Service) notifyLandingDrawn(b *landingBoard) {
	title, body := "落点已经抽好", "「"+b.tournament.Title+"」的落点已经抽好，去赛事页看你们队跳哪里。"
	if b.setting.Mode == model.LandingDraft {
		start := b.startAt().In(time.FixedZone("CST", 8*3600)).Format("1 月 2 日 15:04")
		title, body = "选点顺序已经抽好", "「"+b.tournament.Title+"」"+start+"（北京时间）开始选点，到时请队长在赛事页上等着选。"
	}
	for _, team := range b.teams {
		s.notify(team.CaptainID, NotifyLanding, title, body, "/tournaments/"+b.tournament.ID+"#landing")
	}
}

// Landing 返回一场比赛的落点。
func (s *Service) Landing(identifier string, viewer *model.User) (*LandingView, error) {
	b, err := s.withLanding(identifier, nil)
	if err != nil {
		return nil, err
	}
	return s.landingView(b, viewer)
}

// PickLanding 替正在选的队选一个落点：它的队长，或管理员、主办人代选。
func (s *Service) PickLanding(user *model.User, identifier, mapID, spot string) (*LandingView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	b, err := s.withLanding(identifier, func(tx *gorm.DB, b *landingBoard, now time.Time) error {
		st, err := b.picking()
		if err != nil {
			return err
		}
		// 波 P16：谁在选。正常是 st.Current 那支的队长（或主办 / 管理员代选）；
		// 如果这次请求的超时推进把轮次刚推走，而请求方正是被推走那支、它还没选
		// 这张图、超时不超过一个轮次时限加 15 秒宽限，就认它——边界提交不再被吞。
		picker := st.Current
		current := b.teams[st.Current]
		if current == nil || current.CaptainID != user.ID {
			if AuthorizeTournamentManage(user, b.tournament) == nil {
				if current == nil {
					picker = b.prevCurrent // 极端竞态：当前队不在名单里，按推进前的算
				}
			} else {
				grace := b.turn() + 15*time.Second
				myTeams, _ := s.userTeamIDs(user.ID)
				ok := false
				for _, id := range myTeams {
					if id == st.Current || b.picked(id, mapID) {
						continue
					}
					// 两条宽限通道：① prevCurrent——本次请求自己触发超时推进时成立；
					// ② ExpiredTeam——轮询 / 定时任务先推了轮次，请求里的 prevCurrent
					// 已经是下一支，靠状态里持久化的刚超时那支认领。
					justHere := id == b.prevCurrent && now.Sub(b.prevTurnAt) <= grace
					justThere := id == st.ExpiredTeam && !st.ExpiredAt.IsZero() && now.Sub(st.ExpiredAt) <= grace
					if justHere || justThere {
						picker, ok = id, true
						break
					}
				}
				if !ok {
					return Forbidden("还没轮到你们队，或者你不是队长")
				}
			}
		}
		if picker == "" {
			return Conflict("选点已经结束")
		}
		if !slices.Contains(b.setting.Maps, mapID) || !model.LandingMapByID(mapID).HasSpot(spot) {
			return BadRequest("没有这个落点")
		}
		if b.picked(picker, mapID) {
			return Conflict("这张图已经选过了，请换一张图")
		}
		if !slices.Contains(b.freeSpots(mapID), spot) {
			return Conflict("这个落点刚被别的队选走了，请换一个")
		}
		if err := b.addPick(tx, picker, mapID, spot, false, now); err != nil {
			return err
		}
		if picker != st.Current {
			// 宽限路径：轮次已经推给下一支了，这次提交只落点、不再推轮次——
			// picker 顺延到的那一轮还会再选一张图，选完正常轮转。
			log.Printf("landing: %s grace pick for %s on %s/%s", b.tournament.ID, picker, mapID, spot)
		} else if !finishLandingTurn(st, now) {
			b.draft.FinishedAt = &now
			if err := b.fillRandom(tx, now); err != nil {
				return err
			}
		} else {
			s.resolveAutoPicks(b, tx, st, now)
			if st.Current == "" {
				b.draft.FinishedAt = &now
				if err := b.fillRandom(tx, now); err != nil {
					return err
				}
			}
		}
		return tx.Save(b.draft).Error
	})
	if err != nil {
		return nil, err
	}
	return s.publishLanding(b, user)
}

// publishLanding 渲染视图并广播（波 P16）：选点 / 回来 / 重抽之后各客户端的板子
// 立刻换新轮次，不再等 2 秒轮询——旧板子上连点会撞「还没轮到你们队」。
func (s *Service) publishLanding(b *landingBoard, viewer *model.User) (*LandingView, error) {
	view, err := s.landingView(b, viewer)
	if err != nil {
		return nil, err
	}
	s.publish(b.tournament.ID, "landing", view)
	return view, nil
}

// ReturnLanding 让被标成离开的队回来，等正在选的队选完就补选。
func (s *Service) ReturnLanding(user *model.User, identifier string) (*LandingView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	b, err := s.withLanding(identifier, func(tx *gorm.DB, b *landingBoard, _ time.Time) error {
		st, err := b.picking()
		if err != nil {
			return err
		}
		for _, team := range b.teams {
			if team.CaptainID == user.ID && returnLandingTeam(st, team.ID) {
				return tx.Save(b.draft).Error
			}
		}
		return Conflict("你们队没有被标成离开")
	})
	if err != nil {
		return nil, err
	}
	return s.publishLanding(b, user)
}

// ResetLanding 清空重来：重新抽签；选点的话已经到点就马上重新开始。
func (s *Service) ResetLanding(user *model.User, identifier string) (*LandingView, error) {
	t, err := s.loadTournament(identifier)
	if err != nil {
		return nil, err
	}
	if err := AuthorizeTournamentManage(user, t); err != nil {
		return nil, err
	}
	b, err := s.withLanding(t.ID, func(tx *gorm.DB, b *landingBoard, now time.Time) error {
		if b.draft == nil {
			return Conflict("还没抽签，报名截止后才会抽")
		}
		if t.Status != model.TStatusRegistering && t.Status != model.TStatusCheckin {
			return Conflict("比赛已经开始，落点不能再改")
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.LandingPick{}).Error; err != nil {
			return err
		}
		if err := tx.Where("tournament_id = ?", t.ID).Delete(&model.LandingProgress{}).Error; err != nil {
			return err
		}
		started := b.draft.StartedAt != nil
		b.picks, b.draft = nil, nil
		if err := s.advanceLandingBoard(tx, b, minTime(now, b.startAt().Add(-time.Second))); err != nil {
			return err
		}
		if started && b.draft != nil && b.draft.FinishedAt == nil {
			b.draft.StartedAt = &now // 从现在开始计时，不从原定的开始时间算
			nextLandingTurn(b.draft.State, now)
			return tx.Save(b.draft).Error
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.RecordAudit(user, "tournament.landing_reset", "tournament", t.ID, "重新抽落点："+t.Title)
	return s.publishLanding(b, user)
}

func minTime(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

// picking 返回进行中的选点；没开始、已经结束都拦下。
func (b *landingBoard) picking() (*model.LandingState, error) {
	if b.setting.Mode != model.LandingDraft {
		return nil, Conflict("这场比赛不用选点")
	}
	if b.draft == nil || b.draft.StartedAt == nil {
		return nil, Conflict("选点还没开始")
	}
	if b.draft.FinishedAt != nil || b.draft.State.Current == "" {
		return nil, Conflict("选点已经结束")
	}
	return b.draft.State, nil
}

func (s *Service) landingView(b *landingBoard, viewer *model.User) (*LandingView, error) {
	t := b.tournament
	view := &LandingView{Mode: b.setting.Mode, Phase: "ship", Maps: []model.LandingMap{}, Order: b.setting.Order, Seconds: b.setting.Seconds,
		DrawAt: effectiveRegistrationClose(t), StartAt: b.startAt(), Now: time.Now().UTC(), Teams: []LandingTeamView{}, Upcoming: []string{}}
	if b.setting.Mode == model.LandingShip {
		// 跳伞期没有选点板，但地图面板不能对着空 maps 硬渲染：把模板全图
		// 塞进 view 当预览，前端 MapStage 拿得到 spots，跳点图露脸不断链。
		for _, preview := range model.LandingMaps {
			view.Maps = append(view.Maps, preview)
		}
		return view, nil
	}
	for _, id := range b.setting.Maps {
		view.Maps = append(view.Maps, *model.LandingMapByID(id))
	}
	view.CanManage = viewer != nil && AuthorizeTournamentManage(viewer, t) == nil
	if viewer != nil {
		mine, err := s.userTeamIDs(viewer.ID)
		if err != nil {
			return nil, err
		}
		for _, id := range mine {
			if b.teams[id] != nil {
				view.MyTeamID = id
			}
		}
	}
	view.Phase = "open"
	if b.draft == nil {
		return view, nil
	}
	st := b.draft.State
	switch {
	case b.draft.FinishedAt != nil:
		view.Phase = "done"
	case b.draft.StartedAt != nil:
		view.Phase = "picking"
		ends := st.TurnAt.Add(b.turn())
		view.Current, view.Makeup, view.TurnEnds = st.Current, st.Makeup, &ends
		for _, id := range append(slices.Clone(st.Ready), st.Queue...) {
			if !slices.Contains(st.Away, id) {
				view.Upcoming = append(view.Upcoming, id)
			}
		}
		if viewer != nil {
			current := b.teams[st.Current]
			view.CanPick = view.CanManage || (current != nil && current.CaptainID == viewer.ID)
			my := b.teams[view.MyTeamID]
			view.CanReturn = my != nil && my.CaptainID == viewer.ID &&
				(slices.Contains(st.Away, my.ID) || (st.Miss[my.ID] > 0 && st.Current != my.ID && !slices.Contains(st.Ready, my.ID)))
		}
	default:
		view.Phase = "scheduled"
	}
	for _, id := range st.Order {
		team := b.teams[id]
		if team == nil {
			continue
		}
		row := LandingTeamView{TeamID: id, Name: team.Name, Tag: team.Tag, LogoURL: team.LogoURL, Picks: map[string]string{}, Random: []string{},
			Away: view.Phase == "picking" && slices.Contains(st.Away, id), Miss: st.Miss[id]}
		for _, mapID := range b.setting.Maps { // 按打图的顺序，每次返回都一样
			for _, pick := range b.picks {
				if pick.TeamID == id && pick.Map == mapID {
					row.Picks[mapID] = pick.Spot
					if pick.Random {
						row.Random = append(row.Random, mapID)
					}
				}
			}
		}
		view.Teams = append(view.Teams, row)
	}
	return view, nil
}

// tickLanding 由后台任务调用：没人打开页面时也按时抽签、推进选点。
func (s *Service) tickLanding(t *model.Tournament) {
	if landingOf(t).Mode == model.LandingShip {
		return
	}
	if _, err := s.withLanding(t.ID, nil); err != nil {
		log.Printf("jobs: landing %s: %v", t.ID, err)
	}
}

// deleteLanding 删掉赛事的落点（删赛事时用）。
func deleteLanding(tx *gorm.DB, tournamentID string) error {
	if err := tx.Where("tournament_id = ?", tournamentID).Delete(&model.LandingPick{}).Error; err != nil {
		return err
	}
	return tx.Where("tournament_id = ?", tournamentID).Delete(&model.LandingProgress{}).Error
}

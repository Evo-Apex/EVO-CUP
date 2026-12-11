package service

import (
	"math/rand"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	defaultDropMap = "worlds-edge"
	dropPOIMax     = 64

	dropPhasePicking  = "picking"
	dropPhaseComplete = "complete"
)

// dropMapNames 是跳点板支持的地图：key 入库，value 给前端显示。
var dropMapNames = map[string]string{
	"worlds-edge":  "World's Edge",
	"broken-moon":  "Broken Moon",
	"storm-point":  "Storm Point",
	"olympus":      "Olympus",
	"kings-canyon": "Kings Canyon",
	"edistrict":    "E-District",
}

// DropBoardTeam 是跳点板上的一行：第几个选、选了哪个点。
type DropBoardTeam struct {
	Order    int        `json:"order"`
	TeamID   string     `json:"teamId"`
	Name     string     `json:"name"`
	Tag      string     `json:"tag"`
	LogoURL  string     `json:"logoUrl"`
	POI      string     `json:"poi"`
	PickedAt *time.Time `json:"pickedAt"`
}

// DropBoard 是跳点板全量视图。
type DropBoard struct {
	TournamentID  string          `json:"tournamentId"`
	Map           string          `json:"map"`
	MapName       string          `json:"mapName"`
	Mode          string          `json:"mode"`
	ModeName      string          `json:"modeName"`
	Phase         string          `json:"phase"`
	CurrentOrder  int             `json:"currentOrder"`
	CurrentTeamID string          `json:"currentTeamId"`
	MyTeamID      string          `json:"myTeamId"`
	CanPick       bool            `json:"canPick"`
	Teams         []DropBoardTeam `json:"teams"`
}

// dropSeed 是排序用的单队输入：只含内存值，不碰数据库，便于单测。
type dropSeed struct {
	TeamID        string
	Name          string
	Tag           string
	LogoURL       string
	CaptainID     string
	Points        int // 当前总积分
	Rank          int // 当前名次（1 起；0 表示未知）
	LastPlacement int // 上一局名次（0 表示上一局没打）
	Seed          int // 报名先后下标，同分时的稳定兜底
}

// dropState 是一次读取的跳点板内部状态。
type dropState struct {
	tournament *model.Tournament
	mode       model.DropMode
	order      []string
	teams      map[string]*model.Team
	seeds      map[string]dropSeed
	picks      map[string]model.DropPick
}

// DropBoard 返回赛事的跳点板；首次访问按赛事当前模式生成选点顺序。
//
// modeHint 来自 ?mode= 查询串：仅用于「还没有任何选点」时切换模式，
// 一旦已经有队伍选了点就忽略它 —— 否则换个参数就能把别人的顺序洗掉。
func (s *Service) DropBoard(tournamentID, viewerID, modeHint string) (*DropBoard, error) {
	state, err := s.loadDropState(tournamentID, modeHint)
	if err != nil {
		return nil, err
	}
	return s.dropBoardForState(state, viewerID)
}

// dropBoardForState 组装视图（含我的战队与选点权限）。
func (s *Service) dropBoardForState(state *dropState, viewerID string) (*DropBoard, error) {
	myTeams := map[string]bool{}
	viewerID = strings.TrimSpace(viewerID)
	if viewerID != "" {
		ids, err := s.userTeamIDs(viewerID)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			myTeams[id] = true
		}
	}

	total := len(state.order)
	picked := len(state.picks)
	phase := dropPhasePicking
	currentOrder := 0
	currentTeamID := ""
	if total > 0 && picked >= total {
		phase = dropPhaseComplete
		currentOrder = total
	} else if picked < total {
		currentOrder = picked + 1
		currentTeamID = state.order[currentOrder-1]
	}

	mapKey := dropMapKey(state.tournament.DropMap)
	board := &DropBoard{
		TournamentID:  state.tournament.ID,
		Map:           mapKey,
		MapName:       dropMapNames[mapKey],
		Mode:          string(state.mode),
		ModeName:      state.mode.Label(),
		Phase:         phase,
		CurrentOrder:  currentOrder,
		CurrentTeamID: currentTeamID,
		Teams:         make([]DropBoardTeam, 0, total),
	}
	for i, teamID := range state.order {
		item := DropBoardTeam{Order: i + 1, TeamID: teamID}
		if team := state.teams[teamID]; team != nil {
			item.Name = team.Name
			item.Tag = team.Tag
			item.LogoURL = team.LogoURL
		}
		if pick, ok := state.picks[teamID]; ok {
			item.POI = pick.POI
			at := pick.PickedAt
			item.PickedAt = &at
		}
		board.Teams = append(board.Teams, item)
	}

	if viewerID != "" {
		for _, teamID := range state.order {
			if myTeams[teamID] {
				board.MyTeamID = teamID
				break
			}
		}
		if currentTeamID != "" {
			if team := state.teams[currentTeamID]; team != nil {
				board.CanPick = isTeamCaptain(team, viewerID)
			}
		}
	}
	return board, nil
}

// PickDropPOI 由当前顺位队伍的队长提交选点。
func (s *Service) PickDropPOI(user *model.User, tournamentID, poi, modeHint string) (*DropBoard, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	state, err := s.loadDropState(tournamentID, modeHint)
	if err != nil {
		return nil, err
	}
	board, err := s.dropBoardForState(state, user.ID)
	if err != nil {
		return nil, err
	}
	team := state.teams[board.CurrentTeamID]
	if err := AuthorizeDropPick(board.Phase, board.CurrentTeamID, board.MyTeamID, user.ID, team); err != nil {
		return nil, err
	}

	point := strings.TrimSpace(poi)
	if point == "" {
		return nil, BadRequest("请填写要跳的点位")
	}
	if utf8.RuneCountInString(point) > dropPOIMax {
		return nil, BadRequest("点位名最多 %d 个字符", dropPOIMax)
	}

	var taken int64
	if err := s.DB.Model(&model.DropPick{}).
		Where("tournament_id = ? AND LOWER(poi) = ?", state.tournament.ID, strings.ToLower(point)).
		Count(&taken).Error; err != nil {
		return nil, err
	}
	if taken > 0 {
		return nil, Conflict("该点位已被占用：%s", point)
	}

	pick := &model.DropPick{
		ID:           uuid.NewString(),
		TournamentID: state.tournament.ID,
		TeamID:       board.CurrentTeamID,
		POI:          point,
		PickOrder:    board.CurrentOrder,
		PickedAt:     time.Now().UTC(),
	}
	if err := s.DB.Create(pick).Error; err != nil {
		return nil, ErrFromDB(err, "选点失败")
	}
	state.picks[pick.TeamID] = *pick

	next, err := s.dropBoardForState(state, user.ID)
	if err != nil {
		return nil, err
	}
	s.publish(state.tournament.ID, "drop", next)
	return next, nil
}

// ResetDropBoard 清空选点与顺序（可选换地图 / 换模式），供管理员或主办人重开跳点板。
//
// 守卫从「必须是 staff」放宽为「staff 或本场主办人」：组织者要能维护自己赛事的跳点板，
// 但清空别人的选点是纯破坏性写操作，所以先按 identifier 载入赛事、拿到 CreatedBy 再判权，
// 任何写入都发生在鉴权之后。loadDropState 内部还会再读一次赛事（其余逻辑保持原样），
// 这里多的一次 load 只用于鉴权，换 slug / UUID 都能正确落到同一场赛事。
func (s *Service) ResetDropBoard(actor *model.User, tournamentID, mapKey, modeRaw string) (*DropBoard, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	if err := AuthorizeTournamentManage(actor, t); err != nil {
		return nil, err
	}
	state, err := s.loadDropState(t.ID, "")
	if err != nil {
		return nil, err
	}
	updates := map[string]any{"drop_order": model.StringList{}}
	if raw := strings.TrimSpace(mapKey); raw != "" {
		key, err := normalizeDropMap(raw)
		if err != nil {
			return nil, err
		}
		updates["drop_map"] = key
	}
	if raw := strings.TrimSpace(modeRaw); raw != "" {
		mode, err := normalizeDropMode(raw)
		if err != nil {
			return nil, err
		}
		updates["drop_mode"] = mode
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("tournament_id = ?", state.tournament.ID).
			Delete(&model.DropPick{}).Error; err != nil {
			return err
		}
		return tx.Model(&model.Tournament{}).Where("id = ?", state.tournament.ID).
			Updates(updates).Error
	})
	if err != nil {
		return nil, ErrFromDB(err, "重置跳点板失败")
	}

	// 顺序已清空：这里重新读取会立刻按（可能刚切换的）模式重新生成。
	board, err := s.DropBoard(state.tournament.ID, actor.ID, "")
	if err != nil {
		return nil, err
	}
	s.publish(state.tournament.ID, "drop", board)
	return board, nil
}

// loadDropState 读取赛事、确认队伍、选点顺序与已选点位。
// DropOrder 为空或与当前 confirmed 名单不一致时，会按赛事模式补齐缺失队伍并入库。
func (s *Service) loadDropState(identifier, modeHint string) (*dropState, error) {
	t, err := s.loadTournament(identifier)
	if err != nil {
		return nil, err
	}
	confirmed, teams, err := s.confirmedDropTeams(t.ID)
	if err != nil {
		return nil, err
	}

	var pickedCount int64
	if err := s.DB.Model(&model.DropPick{}).
		Where("tournament_id = ?", t.ID).Count(&pickedCount).Error; err != nil {
		return nil, err
	}

	mode, err := resolveDropMode(t.DropMode, modeHint, pickedCount == 0)
	if err != nil {
		return nil, err
	}
	if mode != dropModeOrDefault(t.DropMode) {
		// 只有「还没有任何选点」时才允许通过 query 切模式（见 DropBoard 注释）。
		if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).Updates(map[string]any{
			"drop_mode":  mode,
			"drop_order": model.StringList{},
		}).Error; err != nil {
			return nil, ErrFromDB(err, "切换选点模式失败")
		}
		t.DropMode = mode
		t.DropOrder = model.StringList{}
	}

	seeds, err := s.dropSeeds(t.ID, confirmed, teams)
	if err != nil {
		return nil, err
	}
	order, changed := s.reconcileDropOrder(t.DropOrder, seeds, mode)
	if changed {
		if err := s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
			Update("drop_order", model.StringList(order)).Error; err != nil {
			return nil, ErrFromDB(err, "初始化选点顺序失败")
		}
		t.DropOrder = model.StringList(order)
	}

	// 已不在确认名单里的队伍选点要清掉，否则点位被占却看不到人。
	if len(order) > 0 {
		if err := s.DB.Where("tournament_id = ? AND team_id NOT IN ?", t.ID, order).
			Delete(&model.DropPick{}).Error; err != nil {
			return nil, err
		}
	}

	var picks []model.DropPick
	if err := s.DB.Where("tournament_id = ?", t.ID).Find(&picks).Error; err != nil {
		return nil, err
	}
	pickMap := make(map[string]model.DropPick, len(picks))
	for i := range picks {
		pickMap[picks[i].TeamID] = picks[i]
	}
	seedMap := make(map[string]dropSeed, len(seeds))
	for _, seed := range seeds {
		seedMap[seed.TeamID] = seed
	}
	return &dropState{
		tournament: t,
		mode:       mode,
		order:      order,
		teams:      teams,
		seeds:      seedMap,
		picks:      pickMap,
	}, nil
}

// confirmedDropTeams 读取赛事的 confirmed 队伍（按报名先后），并返回队伍展示/队长信息。
func (s *Service) confirmedDropTeams(tournamentID string) ([]string, map[string]*model.Team, error) {
	type row struct {
		TeamID    string
		Name      string
		Tag       string
		LogoURL   string
		CaptainID string
	}
	var rows []row
	err := s.DB.Table("registrations").
		Select("registrations.team_id AS team_id, teams.name AS name, teams.tag AS tag, teams.logo_url AS logo_url, teams.captain_id AS captain_id").
		Joins("JOIN teams ON teams.id = registrations.team_id").
		Where("registrations.tournament_id = ? AND registrations.status = ?", tournamentID, model.RegConfirmed).
		Order("registrations.created_at ASC").
		Scan(&rows).Error
	if err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(rows))
	teams := make(map[string]*model.Team, len(rows))
	for _, item := range rows {
		ids = append(ids, item.TeamID)
		teams[item.TeamID] = &model.Team{
			ID:        item.TeamID,
			Name:      item.Name,
			Tag:       item.Tag,
			LogoURL:   item.LogoURL,
			CaptainID: item.CaptainID,
		}
	}
	return ids, teams, nil
}

// dropSeeds 组装排序输入：当前积分、当前名次（取自官方积分榜）与上一局名次。
//
// 积分榜复用 ComputeStandings，保证「弱者优先」用的分数与页面上看到的一致，
// 不另起一套算分口径。
func (s *Service) dropSeeds(tournamentID string, confirmed []string, teams map[string]*model.Team) ([]dropSeed, error) {
	seeds := make([]dropSeed, 0, len(confirmed))
	index := make(map[string]int, len(confirmed))
	for i, teamID := range confirmed {
		seed := dropSeed{TeamID: teamID, Seed: i, Rank: i + 1}
		if team := teams[teamID]; team != nil {
			seed.Name = team.Name
			seed.Tag = team.Tag
			seed.LogoURL = team.LogoURL
			seed.CaptainID = team.CaptainID
		}
		index[teamID] = len(seeds)
		seeds = append(seeds, seed)
	}
	if len(seeds) == 0 {
		return seeds, nil
	}

	standings, err := s.ComputeStandings(tournamentID)
	if err != nil {
		return nil, err
	}
	if standings != nil {
		for _, row := range standings.Rows {
			idx, ok := index[row.TeamID]
			if !ok {
				continue
			}
			seeds[idx].Points = row.TotalPoints
			seeds[idx].Rank = row.Rank
			seeds[idx].LastPlacement = row.LastPlacement
		}
	}

	// 上一局到底是谁打的：只有真的上场了，那一局的名次才有效。
	// 没上场的队伍按当前排名参与排序（见 algs 排序规则）。
	lastRound, err := s.lastDropRound(tournamentID)
	if err != nil {
		return nil, err
	}
	if lastRound <= 0 {
		for i := range seeds {
			seeds[i].LastPlacement = 0
		}
		return seeds, nil
	}
	var played []string
	if err := s.DB.Table("match_results").
		Joins("JOIN matches ON matches.id = match_results.match_id").
		Where("match_results.tournament_id = ? AND matches.match_number = ?", tournamentID, lastRound).
		Pluck("match_results.team_id", &played).Error; err != nil {
		return nil, err
	}
	playedSet := make(map[string]bool, len(played))
	for _, teamID := range played {
		playedSet[teamID] = true
	}
	for i := range seeds {
		if !playedSet[seeds[i].TeamID] {
			seeds[i].LastPlacement = 0
		}
	}
	return seeds, nil
}

// lastDropRound 返回最近一个「已有成绩」的局号，没有成绩时回 0。
func (s *Service) lastDropRound(tournamentID string) (int, error) {
	var lastRound int
	err := s.DB.Table("match_results").
		Joins("JOIN matches ON matches.id = match_results.match_id").
		Where("match_results.tournament_id = ?", tournamentID).
		Select("COALESCE(MAX(matches.match_number), 0)").
		Scan(&lastRound).Error
	return lastRound, err
}

// reconcileDropOrder 保留既有顺序中仍 confirmed 的队伍，把新增队伍按当前模式追加到末尾。
func (s *Service) reconcileDropOrder(raw model.StringList, seeds []dropSeed, mode model.DropMode) ([]string, bool) {
	confirmedSet := make(map[string]bool, len(seeds))
	for _, seed := range seeds {
		confirmedSet[seed.TeamID] = true
	}
	order := make([]string, 0, len(seeds))
	seen := make(map[string]bool, len(seeds))
	for _, id := range raw {
		if confirmedSet[id] && !seen[id] {
			order = append(order, id)
			seen[id] = true
		}
	}
	missing := make([]dropSeed, 0, len(seeds))
	for _, seed := range seeds {
		if !seen[seed.TeamID] {
			missing = append(missing, seed)
		}
	}
	for _, teamID := range orderDropSeeds(mode, missing) {
		order = append(order, teamID)
	}
	return order, !sameOrder(order, raw)
}

// orderDropSeeds 是三种模式的核心排序，纯函数、无数据库依赖（见 drop_mode_test.go）。
//
//   - random：随机打乱（只有这一种模式受随机源影响）
//   - weak：总积分升序 —— 分低的先选；同分按 seed（报名先后）、队名
//   - algs：上一局名次升序；没打上一局的按当前排名参与排序；同分按 seed、队名
func orderDropSeeds(mode model.DropMode, seeds []dropSeed) []string {
	ordered := make([]dropSeed, len(seeds))
	copy(ordered, seeds)
	switch mode {
	case model.DropModeALGS:
		sort.SliceStable(ordered, func(i, j int) bool {
			return algsLess(ordered[i], ordered[j])
		})
	case model.DropModeWeak:
		sort.SliceStable(ordered, func(i, j int) bool {
			return weakLess(ordered[i], ordered[j])
		})
	default:
		if len(ordered) > 1 {
			rand.Shuffle(len(ordered), func(i, j int) {
				ordered[i], ordered[j] = ordered[j], ordered[i]
			})
		}
	}
	out := make([]string, 0, len(ordered))
	for _, seed := range ordered {
		out = append(out, seed.TeamID)
	}
	return out
}

// algsLess 是「上局名次优先」的比较：上一局没打的用当前排名顶上。
func algsLess(a, b dropSeed) bool {
	ka, kb := algsKey(a), algsKey(b)
	if ka != kb {
		return ka < kb
	}
	return seedLess(a, b)
}

// algsKey 把「上一局名次 / 当前排名」压成一个可比值：
// 打了上一局就用名次，没打就用当前排名（已完赛的队名次一定不比当前排名差太远）。
func algsKey(seed dropSeed) int {
	if seed.LastPlacement > 0 {
		return seed.LastPlacement
	}
	if seed.Rank > 0 {
		return seed.Rank
	}
	return 1 << 20
}

// weakLess 是「弱者优先」的比较：总积分低的先选。
func weakLess(a, b dropSeed) bool {
	if a.Points != b.Points {
		return a.Points < b.Points
	}
	// 同分时名次更靠后的先选（名次相同再退到报名先后与队名）。
	if a.Rank != b.Rank {
		return a.Rank > b.Rank
	}
	return seedLess(a, b)
}

// seedLess 是同分兜底：报名先后 → 队名 → 队 ID，保证顺序在任何环境下都可复现。
func seedLess(a, b dropSeed) bool {
	if a.Seed != b.Seed {
		return a.Seed < b.Seed
	}
	if a.Name != b.Name {
		return a.Name < b.Name
	}
	return a.TeamID < b.TeamID
}

func sameOrder(a []string, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// dropModeOrDefault 给历史空值兜底：老数据没有 drop_mode，一律按随机处理。
func dropModeOrDefault(raw model.DropMode) model.DropMode {
	if raw.Valid() {
		return raw
	}
	return model.DropModeRandom
}

// normalizeDropMode 校验调用方传入的模式字符串。
func normalizeDropMode(raw string) (model.DropMode, error) {
	mode := model.DropMode(strings.ToLower(strings.TrimSpace(raw)))
	if mode == "" {
		return model.DropModeRandom, nil
	}
	if !mode.Valid() {
		return "", BadRequest("未知选点模式：%s（可选 %s / %s / %s）", raw,
			model.DropModeRandom, model.DropModeALGS, model.DropModeWeak)
	}
	return mode, nil
}

// resolveDropMode 决定本次请求实际使用的模式。
//
// hint 非空且与库里不同时，只有 allowSwitch（= 一个点都还没选）才生效；
// 否则一律以库里的模式为准，避免一个查询参数就把已有选点顺序洗掉。
func resolveDropMode(stored model.DropMode, hint string, allowSwitch bool) (model.DropMode, error) {
	current := dropModeOrDefault(stored)
	raw := strings.TrimSpace(hint)
	if raw == "" {
		return current, nil
	}
	mode, err := normalizeDropMode(raw)
	if err != nil {
		return "", err
	}
	if !allowSwitch {
		return current, nil
	}
	return mode, nil
}

// dropMapKey 给历史空值与未知值兜底，避免前端拿到空地图。
func dropMapKey(raw string) string {
	key := strings.ToLower(strings.TrimSpace(raw))
	if _, ok := dropMapNames[key]; ok {
		return key
	}
	return defaultDropMap
}

// normalizeDropMap 校验管理员传入的地图 key。
func normalizeDropMap(raw string) (string, error) {
	key := strings.ToLower(strings.TrimSpace(raw))
	if _, ok := dropMapNames[key]; ok {
		return key, nil
	}
	return "", BadRequest("未知地图：%s（可选 %s）", raw, strings.Join(dropMapKeys(), " / "))
}

func dropMapKeys() []string {
	keys := make([]string, 0, len(dropMapNames))
	for key := range dropMapNames {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

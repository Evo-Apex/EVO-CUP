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
	Phase         string          `json:"phase"`
	CurrentOrder  int             `json:"currentOrder"`
	CurrentTeamID string          `json:"currentTeamId"`
	MyTeamID      string          `json:"myTeamId"`
	CanPick       bool            `json:"canPick"`
	Teams         []DropBoardTeam `json:"teams"`
}

// dropState 是一次读取的跳点板内部状态。
type dropState struct {
	tournament *model.Tournament
	order      []string
	teams      map[string]*model.Team
	picks      map[string]model.DropPick
}

// DropBoard 返回赛事的跳点板；首次访问会读取 confirmed 队伍并随机打乱写入 DropOrder。
func (s *Service) DropBoard(tournamentID, viewerID string) (*DropBoard, error) {
	state, err := s.loadDropState(tournamentID)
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
func (s *Service) PickDropPOI(user *model.User, tournamentID, poi string) (*DropBoard, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	state, err := s.loadDropState(tournamentID)
	if err != nil {
		return nil, err
	}
	board, err := s.dropBoardForState(state, user.ID)
	if err != nil {
		return nil, err
	}
	if board.Phase != dropPhasePicking {
		return nil, Conflict("选点已经结束")
	}
	if board.CurrentTeamID == "" {
		return nil, Conflict("当前没有轮到任何队伍")
	}
	if board.CurrentTeamID != board.MyTeamID {
		return nil, Forbidden("还没轮到你队选点")
	}
	team := state.teams[board.CurrentTeamID]
	if team == nil || !isTeamCaptain(team, user.ID) {
		return nil, Forbidden("仅队长可选点")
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

// ResetDropBoard 清空选点与顺序（可选同时换地图），供管理员重开跳点板。
func (s *Service) ResetDropBoard(actor *model.User, tournamentID, mapKey string) (*DropBoard, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	state, err := s.loadDropState(tournamentID)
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

	// 顺序已清空：这里重新读取会立刻按 confirmed 队伍重新随机打乱。
	board, err := s.DropBoard(state.tournament.ID, actor.ID)
	if err != nil {
		return nil, err
	}
	s.publish(state.tournament.ID, "drop", board)
	return board, nil
}

// loadDropState 读取赛事、确认队伍、选点顺序与已选点位。
// DropOrder 为空或与当前 confirmed 名单不一致时，会补齐缺失队伍（随机打乱）并入库。
func (s *Service) loadDropState(identifier string) (*dropState, error) {
	t, err := s.loadTournament(identifier)
	if err != nil {
		return nil, err
	}
	confirmed, teams, err := s.confirmedDropTeams(t.ID)
	if err != nil {
		return nil, err
	}
	order, changed := reconcileDropOrder(t.DropOrder, confirmed)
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
	return &dropState{tournament: t, order: order, teams: teams, picks: pickMap}, nil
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

// reconcileDropOrder 保留既有顺序中仍 confirmed 的队伍，把新增队伍随机追加到末尾。
func reconcileDropOrder(raw model.StringList, confirmed []string) ([]string, bool) {
	confirmedSet := make(map[string]bool, len(confirmed))
	for _, id := range confirmed {
		confirmedSet[id] = true
	}
	order := make([]string, 0, len(confirmed))
	seen := make(map[string]bool, len(confirmed))
	for _, id := range raw {
		if confirmedSet[id] && !seen[id] {
			order = append(order, id)
			seen[id] = true
		}
	}
	missing := make([]string, 0, len(confirmed))
	for _, id := range confirmed {
		if !seen[id] {
			missing = append(missing, id)
		}
	}
	if len(missing) > 1 {
		rand.Shuffle(len(missing), func(i, j int) {
			missing[i], missing[j] = missing[j], missing[i]
		})
	}
	order = append(order, missing...)
	return order, !sameOrder(order, raw)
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

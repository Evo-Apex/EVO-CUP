package service

import (
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 雇佣兵关系（2026-12-15 维护者定的）：
//   - 队长邀请、选手同意后成立；选手要先在个人档案里打开「可接雇佣兵」才能被邀请；
//   - 一名选手同时最多是 3 支战队的雇佣兵，想再接就得先解除一个；
//   - 队长或选手都能单方面解除，但雇佣兵在这支队还没结束的赛事上场名单里时不能解除
//     （比赛结束或战队退赛以后才行）；
//   - 报名时队长可以从本队雇佣兵里挑人上场（赛事要允许雇佣兵，每队最多 2 名，见 rosterFromPlayers）。
//
// 和 MercenaryLoan（租借）的分工：关系是长期的，租借是某一场赛事的上场记录，赛事结束就归还。

// 雇佣兵关系的状态。
const (
	MercenaryContractPending   = "pending"   // 队长发了邀请，选手还没回
	MercenaryContractActive    = "active"    // 生效中
	MercenaryContractDeclined  = "declined"  // 选手拒绝
	MercenaryContractCancelled = "cancelled" // 队长撤回邀请
	MercenaryContractEnded     = "ended"     // 已解除
)

// MaxMercenaryTeams 是一名选手同时能当雇佣兵的战队数。
const MaxMercenaryTeams = 3

// 雇佣兵关系的通知类型。
const (
	NotifyMercenaryInvite   = "mercenary_invite"   // 战队邀请你当雇佣兵
	NotifyMercenaryContract = "mercenary_contract" // 关系有变化：接受、拒绝、解除
)

const (
	mercenaryMessageMax      = 200
	mercenaryCandidatesLimit = 50
	// mercenaryMarketMaxLimit 波 P102：佣兵市场分页上限。原写死 50 条
	// （elo DESC 截断），市场超过 50 人后低分段用户永远不显示、
	// 宽泛搜索词也搜不到——用户反馈「开了雇佣兵搜不到」实锤。
	// P102 抬到 200，但 200 仍是同一个错误：cap 一旦落在用户能看到的数据量
	// 中间，它就是功能限制而不是限制。波 P103：市场随用户增长（生产 414 人
	// 已被 200 截断），前端接了真分页（每页 50），cap 的唯一职责退化成
	// 「挡住 limit=999999 拖全表」的工程保险 → 5000。
	mercenaryMarketMaxLimit = 5000
)

// MercenaryContractView 是雇佣兵关系的一行（战队页、个人档案共用）。
type MercenaryContractView struct {
	ID          string     `json:"id"`
	Status      string     `json:"status"`
	TeamID      string     `json:"teamId"`
	TeamName    string     `json:"teamName"`
	TeamTag     string     `json:"teamTag"`
	TeamLogoURL string     `json:"teamLogoUrl"`
	UserID      string     `json:"userId"`
	Username    string     `json:"username"`
	Nickname    string     `json:"nickname"`
	RankTier    string     `json:"rankTier"`
	AvatarURL   string     `json:"avatarUrl"`
	EloRating   float64    `json:"eloRating"`
	EloGames    int        `json:"eloGames"`
	Message     string     `json:"message,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	RespondedAt *time.Time `json:"respondedAt,omitempty"`
	// LockedBy 不为空时双方都不能解除：雇佣兵在这支队还没结束的赛事上场名单里，值是赛事名。
	LockedBy string `json:"lockedBy,omitempty"`
	// HomeTeam 是他自己所在的战队（不是当雇佣兵的这支），没有战队时为空。
	HomeTeam *TeamBrief `json:"homeTeam,omitempty"`
}

// MercenaryCandidateView 是队长邀请雇佣兵时能挑的人。
type MercenaryCandidateView struct {
	UserID    string  `json:"userId"`
	Username  string  `json:"username"`
	Nickname  string  `json:"nickname"`
	RankTier  string  `json:"rankTier"`
	EloRating float64 `json:"eloRating"`
	// Teams 是他现在是几支战队的雇佣兵；满 3 支时邀请照样能发，他要先解除一个才能接受。
	Teams int `json:"teams"`
	// Invited 表示本队已经邀请过他、他还没回复。
	Invited bool `json:"invited"`
}

// MercenaryInviteInput 是队长邀请雇佣兵的请求体。
type MercenaryInviteInput struct {
	UserID  string `json:"userId"`
	Message string `json:"message"`
}

func teamHasMember(team *model.Team, userID string) bool {
	if team == nil {
		return false
	}
	for i := range team.Members {
		if team.Members[i].UserID == userID {
			return true
		}
	}
	return false
}

func (s *Service) mercenaryTeam(db *gorm.DB, teamID string) (*model.Team, error) {
	id := strings.TrimSpace(teamID)
	if id == "" {
		return nil, NotFound("战队不存在")
	}
	var team model.Team
	if err := db.Preload("Members").First(&team, "id = ?", id).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	return &team, nil
}

// mercenaryLocks 找出哪些人在这些队还没结束的赛事上场名单里：键是「队伍|选手」，值是赛事名。
// 报名还在（待审、正选、候补）且赛事没结束、没取消，就算「还在打」；退赛会删掉报名，自然解锁。
func mercenaryLocks(db *gorm.DB, teamIDs []string) (map[string]string, error) {
	out := map[string]string{}
	if len(teamIDs) == 0 {
		return out, nil
	}
	var regs []model.Registration
	if err := db.Preload("Tournament").
		Where("team_id IN ? AND status IN ?", teamIDs,
			[]model.RegistrationStatus{model.RegPending, model.RegConfirmed, model.RegWaitlist}).
		Where("tournament_id IN (?)", db.Session(&gorm.Session{NewDB: true}).Model(&model.Tournament{}).
			Select("id").Where("status NOT IN ?",
			[]model.TournamentStatus{model.TStatusFinished, model.TStatusCancelled})).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	for i := range regs {
		title := "一场赛事"
		if regs[i].Tournament != nil && strings.TrimSpace(regs[i].Tournament.Title) != "" {
			title = regs[i].Tournament.Title
		}
		for _, entry := range regs[i].Roster {
			id := strings.TrimSpace(entry.UserID)
			if id == "" {
				continue
			}
			key := regs[i].TeamID + "|" + id
			if _, ok := out[key]; !ok {
				out[key] = title
			}
		}
	}
	return out, nil
}

func mercenaryContractView(c *model.MercenaryContract) *MercenaryContractView {
	view := &MercenaryContractView{
		ID:          c.ID,
		Status:      c.Status,
		TeamID:      c.TeamID,
		UserID:      c.UserID,
		Message:     c.Message,
		CreatedAt:   c.CreatedAt,
		RespondedAt: c.RespondedAt,
	}
	if team := c.Team; team != nil {
		view.TeamName = team.Name
		view.TeamTag = team.Tag
		view.TeamLogoURL = team.LogoURL
	}
	if user := c.User; user != nil {
		view.Username = user.Username
		view.Nickname = user.Nickname
		view.RankTier = string(user.RankTier)
		view.AvatarURL = user.AvatarURL
		view.EloRating, view.EloGames = playerEloSnapshot(user)
	}
	return view
}

// mercenaryContractViews 把关系行转成视图，并给生效中的关系标上「正在比赛、不能解除」。
func (s *Service) mercenaryContractViews(rows []model.MercenaryContract) ([]*MercenaryContractView, error) {
	teamIDs := make([]string, 0, len(rows))
	userIDs := make([]string, 0, len(rows))
	seen := map[string]bool{}
	for i := range rows {
		userIDs = append(userIDs, rows[i].UserID)
		if rows[i].Status == MercenaryContractActive && !seen[rows[i].TeamID] {
			seen[rows[i].TeamID] = true
			teamIDs = append(teamIDs, rows[i].TeamID)
		}
	}
	locks, err := mercenaryLocks(s.DB, teamIDs)
	if err != nil {
		return nil, err
	}
	homes, err := s.teamByUserIDs(userIDs)
	if err != nil {
		return nil, err
	}
	out := make([]*MercenaryContractView, 0, len(rows))
	for i := range rows {
		view := mercenaryContractView(&rows[i])
		if home := homes[rows[i].UserID]; home != nil {
			view.HomeTeam = briefFromTeam(home)
		}
		if rows[i].Status == MercenaryContractActive {
			view.LockedBy = locks[rows[i].TeamID+"|"+rows[i].UserID]
		}
		out = append(out, view)
	}
	return out, nil
}

// TeamMercenaryContracts 列出一支队的雇佣兵：生效中的谁都能看，待回复的邀请只有队长和后台工作人员能看。
func (s *Service) TeamMercenaryContracts(actor *model.User, teamID string) ([]*MercenaryContractView, error) {
	team, err := s.mercenaryTeam(s.DB, teamID)
	if err != nil {
		return nil, err
	}
	statuses := []string{MercenaryContractActive}
	if actor != nil && (actor.ID == team.CaptainID || IsStaff(actor)) {
		statuses = append(statuses, MercenaryContractPending)
	}
	var rows []model.MercenaryContract
	if err := s.DB.Preload("User").Preload("Team").
		Where("team_id = ? AND status IN ?", team.ID, statuses).
		Order("created_at").Find(&rows).Error; err != nil {
		return nil, err
	}
	return s.mercenaryContractViews(rows)
}

// MyMercenaryContracts 列出我收到的邀请和我当雇佣兵的战队。
func (s *Service) MyMercenaryContracts(user *model.User) ([]*MercenaryContractView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	var rows []model.MercenaryContract
	if err := s.DB.Preload("User").Preload("Team").
		Where("user_id = ? AND status IN ?", user.ID,
			[]string{MercenaryContractPending, MercenaryContractActive}).
		Order("created_at").Find(&rows).Error; err != nil {
		return nil, err
	}
	return s.mercenaryContractViews(rows)
}

// MercenaryCandidates 列出队长能邀请的雇佣兵：打开了「可接雇佣兵」、不在本队、还不是本队雇佣兵的人。
//
// 波 P102：limit/offset 分页 + total——和 MercenaryMarket 同款 50 条截断教训。
// 波 P103：clamp 拆两段（缺省 50 / 超上限收到 5000），理由见 MercenaryMarket。
func (s *Service) MercenaryCandidates(actor *model.User, teamID, q string, limit, offset int) ([]*MercenaryCandidateView, int, error) {
	if actor == nil {
		return nil, 0, Unauthorized("请先登录")
	}
	team, err := s.mercenaryTeam(s.DB, teamID)
	if err != nil {
		return nil, 0, err
	}
	if team.CaptainID != actor.ID {
		return nil, 0, Forbidden("只有队长能邀请雇佣兵")
	}
	// 波 P103：clamp 拆成两段——旧写法「limit<=0 或 >上限 → 默认 50」在
	// cap 拆宽后是错的语义（limit=6000 会被打回 50 而不是收到上限）。
	// 现在：缺省 50，超上限收到上限。
	if limit <= 0 {
		limit = mercenaryCandidatesLimit
	}
	if limit > mercenaryMarketMaxLimit {
		limit = mercenaryMarketMaxLimit
	}
	if offset < 0 {
		offset = 0
	}
	scope := s.DB.Model(&model.User{}).
		Where("mercenary_available = ? AND id <> ?", true, actor.ID).
		Where("id NOT IN (?)", s.DB.Model(&model.TeamMember{}).Select("user_id").Where("team_id = ?", team.ID)).
		Where("id NOT IN (?)", s.DB.Model(&model.MercenaryContract{}).Select("user_id").
			Where("team_id = ? AND status = ?", team.ID, MercenaryContractActive))
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + keyword + "%"
		scope = scope.Where("username ILIKE ? OR nickname ILIKE ? OR ea_id ILIKE ?", like, like, like)
	}
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	query := s.DB.Model(&model.User{}).
		Where("mercenary_available = ? AND id <> ?", true, actor.ID).
		Where("id NOT IN (?)", s.DB.Model(&model.TeamMember{}).Select("user_id").Where("team_id = ?", team.ID)).
		Where("id NOT IN (?)", s.DB.Model(&model.MercenaryContract{}).Select("user_id").
			Where("team_id = ? AND status = ?", team.ID, MercenaryContractActive))
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + keyword + "%"
		query = query.Where("username ILIKE ? OR nickname ILIKE ? OR ea_id ILIKE ?", like, like, like)
	}
	var users []model.User
	if err := query.Order("elo_rating DESC, created_at").Limit(limit).Offset(offset).Find(&users).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]string, 0, len(users))
	for i := range users {
		ids = append(ids, users[i].ID)
	}
	teams := map[string]int{}
	invited := map[string]bool{}
	if len(ids) > 0 {
		var counts []struct {
			UserID string
			N      int
		}
		if err := s.DB.Model(&model.MercenaryContract{}).
			Select("user_id, COUNT(*) AS n").
			Where("user_id IN ? AND status = ?", ids, MercenaryContractActive).
			Group("user_id").Scan(&counts).Error; err != nil {
			return nil, 0, err
		}
		for _, row := range counts {
			teams[row.UserID] = row.N
		}
		var pending []string
		if err := s.DB.Model(&model.MercenaryContract{}).
			Where("team_id = ? AND user_id IN ? AND status = ?", team.ID, ids, MercenaryContractPending).
			Pluck("user_id", &pending).Error; err != nil {
			return nil, 0, err
		}
		for _, id := range pending {
			invited[id] = true
		}
	}
	out := make([]*MercenaryCandidateView, 0, len(users))
	for i := range users {
		user := &users[i]
		elo, _ := playerEloSnapshot(user)
		out = append(out, &MercenaryCandidateView{
			UserID:    user.ID,
			Username:  user.Username,
			Nickname:  user.Nickname,
			RankTier:  string(user.RankTier),
			EloRating: elo,
			Teams:     teams[user.ID],
			Invited:   invited[user.ID],
		})
	}
	return out, int(total), nil
}

// MercenaryMarketView 是佣兵市场的一行：打开了「可接雇佣兵」的活跃账号。
//
// 波 P105：不再排除有队的人——有战队的选手也能被雇（队长候选列表
// MercenaryCandidates 一直允许邀别队的人，只是市场橱窗窄）。TeamID/TeamName
// 带上当前所属战队，队长一眼看出挖的是谁队里的人。
type MercenaryMarketView struct {
	UserID        string  `json:"userId"`
	Username      string  `json:"username"`
	Nickname      string  `json:"nickname"`
	RankTier      string  `json:"rankTier"`
	RankTierLabel string  `json:"rankTierLabel"`
	EloRating     float64 `json:"eloRating"`
	Teams         int     `json:"teams"`
	AvatarURL     string  `json:"avatarUrl"`
	Bio           string  `json:"bio"`
	TeamID        string  `json:"teamId,omitempty"`
	TeamName      string  `json:"teamName,omitempty"`
}

// MercenaryMarket 列佣兵市场：mercenary_available 打开、不在任何战队队员表里的活跃账号。
//
// 公开只读口径和转会大厅一致：谁都能看；「邀请」动作在前端按队长身份
// 打到 POST /teams/:id/mercenaries，这里不做资格判定。
//
// 波 P102：limit/offset 分页 + total 总数。limit 缺省 mercenaryCandidatesLimit(50)、
// 上限 mercenaryMarketMaxLimit(200)——生产市场 592 用户截断在 50 的教训。
//
// 波 P103：上限拆到 5000（工程保险，非功能限制），clamp 拆两段——
// limit<=0 → 50、limit>上限 → 上限。旧写法 limit>上限 会整段打回 50，
// cap 拆宽后等于「前端要第 101 页就掉回 50 条」的隐形截断。
func (s *Service) MercenaryMarket(q string, limit, offset int) ([]*MercenaryMarketView, int, error) {
	if limit <= 0 {
		limit = mercenaryCandidatesLimit
	}
	if limit > mercenaryMarketMaxLimit {
		limit = mercenaryMarketMaxLimit
	}
	if offset < 0 {
		offset = 0
	}
	scope := s.DB.Model(&model.User{}).
		Where("mercenary_available = ?", true).
		Where("status = ?", "active")
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + keyword + "%"
		scope = scope.Where("username ILIKE ? OR nickname ILIKE ? OR ea_id ILIKE ?", like, like, like)
	}
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	query := s.DB.Model(&model.User{}).
		Where("mercenary_available = ?", true).
		Where("status = ?", "active")
	if keyword := strings.TrimSpace(q); keyword != "" {
		like := "%" + keyword + "%"
		query = query.Where("username ILIKE ? OR nickname ILIKE ? OR ea_id ILIKE ?", like, like, like)
	}
	var users []model.User
	if err := query.Order("elo_rating DESC, created_at").Limit(limit).Offset(offset).Find(&users).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]string, 0, len(users))
	for i := range users {
		ids = append(ids, users[i].ID)
	}
	teams := map[string]int{}
	memberTeams := map[string]*model.Team{}
	if len(ids) > 0 {
		var counts []struct {
			UserID string
			N      int
		}
		if err := s.DB.Model(&model.MercenaryContract{}).
			Select("user_id, COUNT(*) AS n").
			Where("user_id IN ? AND status = ?", ids, MercenaryContractActive).
			Group("user_id").Scan(&counts).Error; err != nil {
			return nil, 0, err
		}
		for _, row := range counts {
			teams[row.UserID] = row.N
		}
		// 波 P105：市场不再排除有队的人，批量带出当前所属战队给前端展示。
		mts, mErr := s.teamByUserIDs(ids)
		if mErr != nil {
			return nil, 0, mErr
		}
		memberTeams = mts
	}
	out := make([]*MercenaryMarketView, 0, len(users))
	for i := range users {
		user := &users[i]
		elo, _ := playerEloSnapshot(user)
		view := &MercenaryMarketView{
			UserID:        user.ID,
			Username:      user.Username,
			Nickname:      user.Nickname,
			RankTier:      string(user.RankTier),
			RankTierLabel: model.RankTier(user.RankTier).Label(),
			EloRating:     elo,
			Teams:         teams[user.ID],
			AvatarURL:     user.AvatarURL,
			Bio:           user.Bio,
		}
		if team := memberTeams[user.ID]; team != nil {
			view.TeamID = team.ID
			view.TeamName = team.Name
		}
		out = append(out, view)
	}
	return out, int(total), nil
}

// MercenaryOpenCount 是佣兵市场的开放人数：用户管理顶部数据栏用，
// 口径和 MercenaryMarket 完全一致（可接佣兵 + 活跃；波 P105 起含有队的人，
// 与市场总数对得上）。
func (s *Service) MercenaryOpenCount() (int64, error) {
	var n int64
	err := s.DB.Model(&model.User{}).
		Where("mercenary_available = ?", true).
		Where("status = ?", "active").
		Count(&n).Error
	return n, err
}
func (s *Service) InviteMercenary(actor *model.User, teamID string, in MercenaryInviteInput) (*MercenaryContractView, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	targetID := strings.TrimSpace(in.UserID)
	if targetID == "" {
		return nil, BadRequest("请选择要邀请的选手")
	}
	if targetID == actor.ID {
		return nil, BadRequest("不能邀请自己")
	}
	message := strings.TrimSpace(in.Message)
	if len([]rune(message)) > mercenaryMessageMax {
		return nil, BadRequest("留言最多 %d 个字", mercenaryMessageMax)
	}

	var contract model.MercenaryContract
	var team *model.Team
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		// 锁住战队这一行：同一个队长连点两次邀请，第二次要等第一次写完再查重。
		var locked model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&locked, "id = ?", strings.TrimSpace(teamID)).Error; err != nil {
			return NotFound("战队不存在")
		}
		loaded, err := s.mercenaryTeam(tx, locked.ID)
		if err != nil {
			return err
		}
		team = loaded
		if team.CaptainID != actor.ID {
			return Forbidden("只有队长能邀请雇佣兵")
		}
		if isTeamSuspended(team) {
			return Forbidden("战队已停用，不能邀请雇佣兵")
		}
		var target model.User
		if err := tx.First(&target, "id = ?", targetID).Error; err != nil {
			return NotFound("选手不存在")
		}
		if !target.MercenaryAvailable {
			return Conflict("对方没有打开「可接雇佣兵」")
		}
		if teamHasMember(team, target.ID) {
			return Conflict("对方已经是本队队员")
		}
		var existing int64
		if err := tx.Model(&model.MercenaryContract{}).
			Where("team_id = ? AND user_id = ? AND status IN ?", team.ID, target.ID,
				[]string{MercenaryContractPending, MercenaryContractActive}).
			Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return Conflict("已经邀请过对方，或对方已是本队雇佣兵")
		}
		contract = model.MercenaryContract{
			ID:        uuid.NewString(),
			TeamID:    team.ID,
			UserID:    target.ID,
			Status:    MercenaryContractPending,
			Message:   message,
			InvitedBy: actor.ID,
			CreatedAt: time.Now().UTC(),
		}
		return tx.Create(&contract).Error
	})
	if err != nil {
		return nil, err
	}
	s.notify(contract.UserID, NotifyMercenaryInvite, "战队邀请你当雇佣兵",
		fmt.Sprintf("%s 邀请你成为本队的雇佣兵，到个人档案里接受或拒绝。", team.Name), "/profile#mercenary")
	var row model.MercenaryContract
	if err := s.DB.Preload("User").Preload("Team").First(&row, "id = ?", contract.ID).Error; err != nil {
		return nil, err
	}
	return mercenaryContractView(&row), nil
}

// AcceptMercenaryContract 选手接受邀请：同时最多当 3 支战队的雇佣兵。
func (s *Service) AcceptMercenaryContract(actor *model.User, contractID string) error {
	if actor == nil {
		return Unauthorized("请先登录")
	}
	var team *model.Team
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		// 锁住选手这一行：两条邀请同时接受时，第二条要等第一条写完再数「已经几支」，才不会一起越过上限。
		var me model.User
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&me, "id = ?", actor.ID).Error; err != nil {
			return Unauthorized("请先登录")
		}
		var c model.MercenaryContract
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&c, "id = ?", strings.TrimSpace(contractID)).Error; err != nil {
			return NotFound("邀请不存在")
		}
		if c.UserID != actor.ID {
			return Forbidden("这条邀请不是发给你的")
		}
		if c.Status != MercenaryContractPending {
			return Conflict("这条邀请已经处理过了")
		}
		loaded, err := s.mercenaryTeam(tx, c.TeamID)
		if err != nil {
			return NotFound("战队已解散")
		}
		team = loaded
		if isTeamSuspended(team) {
			return Conflict("战队已停用，不能接受邀请")
		}
		if teamHasMember(team, actor.ID) {
			return Conflict("你已经是这支战队的队员")
		}
		var active int64
		if err := tx.Model(&model.MercenaryContract{}).
			Where("user_id = ? AND status = ?", actor.ID, MercenaryContractActive).
			Count(&active).Error; err != nil {
			return err
		}
		if active >= MaxMercenaryTeams {
			return Conflict("你已经是 %d 支战队的雇佣兵了，先解除一个再接受", MaxMercenaryTeams)
		}
		now := time.Now().UTC()
		return tx.Model(&model.MercenaryContract{}).Where("id = ?", c.ID).
			Updates(map[string]any{"status": MercenaryContractActive, "responded_at": now}).Error
	})
	if err != nil {
		return err
	}
	s.notify(team.CaptainID, NotifyMercenaryContract, "雇佣兵邀请已接受",
		fmt.Sprintf("%s 接受了邀请，成为 %s 的雇佣兵。", firstNonBlank(actor.Nickname, actor.Username), team.Name), "/teams/"+team.ID)
	return nil
}

// DeclineMercenaryContract 选手拒绝邀请。
func (s *Service) DeclineMercenaryContract(actor *model.User, contractID string) error {
	if actor == nil {
		return Unauthorized("请先登录")
	}
	var c model.MercenaryContract
	if err := s.DB.Preload("Team").First(&c, "id = ?", strings.TrimSpace(contractID)).Error; err != nil {
		return NotFound("邀请不存在")
	}
	if c.UserID != actor.ID {
		return Forbidden("这条邀请不是发给你的")
	}
	now := time.Now().UTC()
	res := s.DB.Model(&model.MercenaryContract{}).
		Where("id = ? AND status = ?", c.ID, MercenaryContractPending).
		Updates(map[string]any{"status": MercenaryContractDeclined, "responded_at": now})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return Conflict("这条邀请已经处理过了")
	}
	if c.Team != nil {
		s.notify(c.Team.CaptainID, NotifyMercenaryContract, "雇佣兵邀请被拒绝",
			fmt.Sprintf("%s 拒绝了 %s 的雇佣兵邀请。", firstNonBlank(actor.Nickname, actor.Username), c.Team.Name), "/teams/"+c.TeamID)
	}
	return nil
}

// EndMercenaryContract 解除雇佣兵关系：队长或选手本人都能单方面解除。
// 还没回复的邀请：队长解除算撤回，选手解除算拒绝。
// 生效中的关系：雇佣兵在这支队还没结束的赛事上场名单里时不能解除。
func (s *Service) EndMercenaryContract(actor *model.User, contractID string) error {
	if actor == nil {
		return Unauthorized("请先登录")
	}
	var (
		team      *model.Team
		c         model.MercenaryContract
		newStatus string
	)
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&c, "id = ?", strings.TrimSpace(contractID)).Error; err != nil {
			return NotFound("雇佣兵关系不存在")
		}
		loaded, err := s.mercenaryTeam(tx, c.TeamID)
		if err != nil {
			return err
		}
		team = loaded
		isPlayer := c.UserID == actor.ID
		isCaptain := team.CaptainID == actor.ID
		if !isPlayer && !isCaptain {
			return Forbidden("只有队长或雇佣兵本人能解除")
		}
		now := time.Now().UTC()
		updates := map[string]any{"ended_at": now, "ended_by": actor.ID}
		switch c.Status {
		case MercenaryContractPending:
			if isCaptain {
				newStatus = MercenaryContractCancelled
			} else {
				newStatus = MercenaryContractDeclined
				updates = map[string]any{"responded_at": now}
			}
		case MercenaryContractActive:
			locks, err := mercenaryLocks(tx, []string{team.ID})
			if err != nil {
				return err
			}
			if title := locks[team.ID+"|"+c.UserID]; title != "" {
				return Conflict("雇佣兵在「%s」的上场名单里，比赛结束或战队退赛以后才能解除", title)
			}
			newStatus = MercenaryContractEnded
		default:
			return Conflict("这段雇佣兵关系已经结束了")
		}
		updates["status"] = newStatus
		return tx.Model(&model.MercenaryContract{}).Where("id = ?", c.ID).Updates(updates).Error
	})
	if err != nil {
		return err
	}
	switch newStatus {
	case MercenaryContractEnded:
		if actor.ID == c.UserID {
			s.notify(team.CaptainID, NotifyMercenaryContract, "雇佣兵已解除关系",
				fmt.Sprintf("%s 解除了和 %s 的雇佣兵关系。", firstNonBlank(actor.Nickname, actor.Username), team.Name), "/teams/"+team.ID)
		} else {
			s.notify(c.UserID, NotifyMercenaryContract, "战队解除了雇佣兵关系",
				fmt.Sprintf("%s 解除了和你的雇佣兵关系。", team.Name), "/profile#mercenary")
		}
	case MercenaryContractDeclined:
		s.notify(team.CaptainID, NotifyMercenaryContract, "雇佣兵邀请被拒绝",
			fmt.Sprintf("%s 拒绝了 %s 的雇佣兵邀请。", firstNonBlank(actor.Nickname, actor.Username), team.Name), "/teams/"+team.ID)
	}
	return nil
}

// endMercenaryContractsOnJoin 在选手正式加入一支队时，结束他和这支队的雇佣兵关系：
// 成了队员就不再是这支队的雇佣兵，也不该再占 3 支的名额。
func endMercenaryContractsOnJoin(db *gorm.DB, teamID, userID string) error {
	now := time.Now().UTC()
	if err := db.Model(&model.MercenaryContract{}).
		Where("team_id = ? AND user_id = ? AND status = ?", teamID, userID, MercenaryContractActive).
		Updates(map[string]any{"status": MercenaryContractEnded, "ended_at": now, "ended_by": userID}).Error; err != nil {
		return err
	}
	return db.Model(&model.MercenaryContract{}).
		Where("team_id = ? AND user_id = ? AND status = ?", teamID, userID, MercenaryContractPending).
		Updates(map[string]any{"status": MercenaryContractCancelled, "ended_at": now, "ended_by": userID}).Error
}

// fillMercenaryCounts 给战队视图填上生效中的雇佣兵人数（一次查完，不逐队查）。
func (s *Service) fillMercenaryCounts(views []*TeamView) error {
	ids := make([]string, 0, len(views))
	for _, view := range views {
		if view != nil {
			ids = append(ids, view.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var rows []struct {
		TeamID string
		N      int
	}
	if err := s.DB.Model(&model.MercenaryContract{}).
		Select("team_id, COUNT(*) AS n").
		Where("team_id IN ? AND status = ?", ids, MercenaryContractActive).
		Group("team_id").Scan(&rows).Error; err != nil {
		return err
	}
	counts := make(map[string]int, len(rows))
	for _, row := range rows {
		counts[row.TeamID] = row.N
	}
	for _, view := range views {
		if view != nil {
			view.MercenaryCount = counts[view.ID]
		}
	}
	return nil
}

// checkRosterNotTaken 拦住「同一个人在同一场比赛给两支队上场」：
// 雇佣兵可以同时属于 3 支队，报名时要确认他没在这场别的队的阵容里（待审、正选、候补都算）。
func (s *Service) checkRosterNotTaken(tournamentID, teamID string, roster []model.RosterEntry) error {
	names := map[string]string{}
	for _, entry := range roster {
		if id := strings.TrimSpace(entry.UserID); id != "" {
			names[id] = entry.Nickname
		}
	}
	if len(names) == 0 {
		return nil
	}
	var regs []model.Registration
	if err := s.DB.Preload("Team").
		Where("tournament_id = ? AND team_id <> ? AND status IN ?", tournamentID, teamID,
			[]model.RegistrationStatus{model.RegPending, model.RegConfirmed, model.RegWaitlist}).
		Find(&regs).Error; err != nil {
		return err
	}
	if who, teamName, taken := rosterTakenBy(names, regs); taken {
		return Conflict("%s 已经在 %s 的报名阵容里，同一场比赛不能给两支队上场", who, teamName)
	}
	return nil
}

// rosterTakenBy 找出 names 里第一个已经在别的报名阵容里的人；抽成纯函数方便单测。
func rosterTakenBy(names map[string]string, regs []model.Registration) (who, teamName string, taken bool) {
	for i := range regs {
		for _, entry := range regs[i].Roster {
			id := strings.TrimSpace(entry.UserID)
			name, ok := names[id]
			if id == "" || !ok {
				continue
			}
			teamName = "别的战队"
			if regs[i].Team != nil && strings.TrimSpace(regs[i].Team.Name) != "" {
				teamName = regs[i].Team.Name
			}
			return firstNonBlank(name, "有一名选手"), teamName, true
		}
	}
	return "", "", false
}

// activeMercenaryUsers 返回一支队生效中的雇佣兵账号（报名选人用）。
func (s *Service) activeMercenaryUsers(teamID string) (map[string]*model.User, error) {
	var rows []model.MercenaryContract
	if err := s.DB.Preload("User").
		Where("team_id = ? AND status = ?", teamID, MercenaryContractActive).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[string]*model.User, len(rows))
	for i := range rows {
		if rows[i].User != nil {
			out[rows[i].UserID] = rows[i].User
		}
	}
	return out, nil
}

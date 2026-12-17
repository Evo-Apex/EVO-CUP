package service

import (
	"fmt"
	"log"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 雇佣兵租借：报名名单上的 mercenary=true 只说明「这个人是临时补位」，
// 但补位必须知道「为哪场赛事、进了哪支队、什么时候归还」，否则赛事结束后
// 这个人会一直挂在别人的队里，队长也不敢再招人。
//
// 所以租借落一张独立表（model.MercenaryLoan），三条规则：
//  1. 报名成功后按阵容里的雇佣兵建租借，不写 team_members、不占队伍名额；
//  2. 赛事进入 finished / cancelled 时释放该赛事全部租借并通知双方；
//  3. 列表只给三种人看：本队队长、雇佣兵本人、后台运营。
//
// 为什么不直接在 team_members 上打标记：成员表是「谁属于哪支队」的唯一事实，
// 往里写临时关系会把报名归属、观战互斥、队长判定全部弄脏；
// 租借是「一次性事件」，用带 created_at / released_at 的独立记录表达最不容易算错。

// 租借的状态取值。
//
// 状态不单独落列，而是由 released_at 推导：
// 两列并存时「status=active 但 released_at 有值」这类脏数据迟早会出现，
// 读侧每次都得判两次，还容易在后台列表里显示成「在借但已归还」。
const (
	MercenaryLoanActive   = "active"   // 在借
	MercenaryLoanReleased = "released" // 已归还
)

// NotifyMercenaryReleased 是「雇佣兵租借结束」的通知类型。
//
// 就近定义在本文件而不是并入 notification.go 的常量块：那个文件属于通知模块，
// 这个类型只被本文件写入（与 transfer.go 的 NotifyTransferOffer 同一约定）。
const NotifyMercenaryReleased = "mercenary_released"

const (
	// mercenaryLoanDefaultLimit 是「我的租借」默认返回条数。
	mercenaryLoanDefaultLimit = 50
	// mercenaryLoanMaxLimit 是单队列表上限：一场赛事最多 2 名雇佣兵 × 20 队 = 40 条，
	// 200 足够覆盖一支队历年参加过的全部租借，再往上翻页也只是徒增前端复杂度。
	mercenaryLoanMaxLimit = 200
	// mercenaryLoanAdminLimit 是后台流水的上限（与 transferAdminMaxLimit 同口径）。
	mercenaryLoanAdminLimit = 200
)

// MercenaryLoanView 是租借列表的一行。
//
// 字段刻意做成平的（teamName / tournamentTitle 而不是嵌套对象）：
// 列表只回答「谁、为哪场赛事、进了哪支队、还在不在借」，嵌套一层前端就要多写一层判空。
type MercenaryLoanView struct {
	ID              string     `json:"id"`
	TournamentID    string     `json:"tournamentId"`
	TournamentTitle string     `json:"tournamentTitle,omitempty"`
	TeamID          string     `json:"teamId"`
	TeamName        string     `json:"teamName,omitempty"`
	TeamTag         string     `json:"teamTag,omitempty"`
	UserID          string     `json:"userId"`
	Username        string     `json:"username,omitempty"`
	Nickname        string     `json:"nickname,omitempty"`
	EAID            string     `json:"eaId,omitempty"`
	Status          string     `json:"status"`
	CreatedAt       time.Time  `json:"createdAt"`
	ReleasedAt      *time.Time `json:"releasedAt,omitempty"`
}

// mercenaryLoanStatus 由 released_at 推导状态：有归还时间就是已归还。
func mercenaryLoanStatus(loan *model.MercenaryLoan) string {
	if loan == nil {
		return ""
	}
	if loan.ReleasedAt != nil {
		return MercenaryLoanReleased
	}
	return MercenaryLoanActive
}

// shouldReleaseMercenaryLoans 判断「赛事进入这个状态时，是否该归还全部雇佣兵」。
//
// 只有 finished / cancelled 是终点：draft / registering / checkin / ongoing
// 都还在赛程里，提前归还会让雇佣兵在比赛进行到一半时失去队伍。
func shouldReleaseMercenaryLoans(status model.TournamentStatus) bool {
	switch status {
	case model.TStatusFinished, model.TStatusCancelled:
		return true
	default:
		return false
	}
}

// mercenaryEndReason 是通知文案里的结束原因（「已结束」/「已取消」）。
func mercenaryEndReason(status model.TournamentStatus) string {
	if status == model.TStatusCancelled {
		return "已取消"
	}
	return "已结束"
}

// mercenaryKey 把阵容上的自由文本归一成匹配键。
//
// 阵容里的昵称 / EA ID 是队长手填的，前后空格与大小写都不稳定；
// 库里的 ea_id / nickname 也一样。统一按「去首尾空白 + 小写」比对，
// 才能让「Apex#1234」和「 apex#1234 」落到同一个人身上。
func mercenaryKey(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// mercenaryResolveRosterUser 把一条阵容记录解析成唯一的站内账号。
//
// 为什么可能解析不出：阵容里只有昵称与 EA ID 两个自由文本字段（见 model.RosterEntry），
// 队长完全可以把一个根本不在站内注册的人填进来（外站雇佣兵、打错字）。
// 那种情况不建租借 —— 租借要能通知到人、要能挂到某个账号上。
//
// 为什么会放弃而不是「挑一个」：昵称不唯一，两个账号同名时挑错一个，
// 就会把别人的账号挂进一支陌生战队的租借记录里；漏登记只是少一条补位记录。
func mercenaryResolveRosterUser(index map[string][]string, entry model.RosterEntry) (string, bool) {
	// 2026-12-15 起报名时从本队雇佣兵里勾人，阵容直接记着账号（只有服务端会写这个字段）。
	if id := strings.TrimSpace(entry.UserID); id != "" {
		return id, true
	}
	// EA ID 优先：昵称可以重名，EA ID 是玩家为了被认出来自己填的标识。
	for _, key := range []string{mercenaryKey(entry.EAID), mercenaryKey(entry.Nickname)} {
		if key == "" {
			continue
		}
		ids := index[key]
		if len(ids) == 1 {
			return ids[0], true
		}
	}
	return "", false
}

// mercenaryLoanTargets 决定「这次报名的阵容里，哪些人要建雇佣兵租借」。
//
// 抽成纯函数是为了不起数据库就能跑完整矩阵（见 mercenary_test.go）：
// 它同时管四件事，漏一件都会在线上留下脏租借 ——
//   - 只认 mercenary=true 的条目（普通队员不该有租借记录）；
//   - 解析不出账号的条目跳过（见 mercenaryResolveRosterUser）；
//   - 本队成员跳过：队里的人勾了雇佣兵，本质还是队员，不该再记一条「租借给自己」；
//   - 同一人只出一条：阵容允许 4 条，队长可能填两行同一个 EA ID。
func mercenaryLoanTargets(roster []model.RosterEntry, resolve func(model.RosterEntry) (string, bool), isMember func(string) bool) []string {
	out := make([]string, 0, len(roster))
	seen := make(map[string]bool, len(roster))
	for _, entry := range roster {
		if !entry.Mercenary {
			continue
		}
		userID, ok := resolve(entry)
		if !ok {
			continue
		}
		userID = strings.TrimSpace(userID)
		if userID == "" || seen[userID] {
			continue
		}
		if isMember != nil && isMember(userID) {
			continue
		}
		seen[userID] = true
		out = append(out, userID)
	}
	return out
}

// mercenaryRosterUserIndex 把阵容上的 EA ID / 昵称反查成「匹配键 → 候选人列表」。
//
// 一次查库而不是逐条查：阵容最多 4 条，逐条是一个来回 4 次的 N+1；
// 三个 IN 条件覆盖「EA ID / 昵称 / 用户名」三种填法（历史阵容常写站内用户名）。
//
// 值必须是切片：昵称不唯一，一个键对上两个人是正常数据，
// 由 mercenaryResolveRosterUser 决定「歧义就放弃」。
func (s *Service) mercenaryRosterUserIndex(roster []model.RosterEntry) (map[string][]string, error) {
	keys := make([]string, 0, len(roster)*2)
	seenKey := make(map[string]bool, len(roster)*2)
	for _, entry := range roster {
		if !entry.Mercenary {
			continue
		}
		for _, key := range []string{mercenaryKey(entry.EAID), mercenaryKey(entry.Nickname)} {
			if key == "" || seenKey[key] {
				continue
			}
			seenKey[key] = true
			keys = append(keys, key)
		}
	}
	out := make(map[string][]string, len(keys))
	if len(keys) == 0 {
		return out, nil
	}

	var users []model.User
	err := s.DB.Model(&model.User{}).
		Select("id, ea_id, nickname, username").
		Where("LOWER(TRIM(ea_id)) IN ? OR LOWER(TRIM(nickname)) IN ? OR LOWER(TRIM(username)) IN ?",
			keys, keys, keys).
		Find(&users).Error
	if err != nil {
		return nil, err
	}
	for i := range users {
		// 同一个人的三列可能是同一个值（昵称 == 用户名），写两次就会变成「两个候选」，
		// 于是 resolve 会把这个本来唯一的人判成歧义、静默丢掉一条租借。
		for _, key := range []string{
			mercenaryKey(users[i].EAID),
			mercenaryKey(users[i].Nickname),
			mercenaryKey(users[i].Username),
		} {
			if key == "" || !seenKey[key] {
				continue
			}
			if containsString(out[key], users[i].ID) {
				continue
			}
			out[key] = append(out[key], users[i].ID)
		}
	}
	return out, nil
}

// containsString 判断切片里是否已有该值。
func containsString(items []string, target string) bool {
	for _, item := range items {
		if item == target {
			return true
		}
	}
	return false
}

// registerMercenaryLoans 在报名成功后登记雇佣兵租借。
//
// 失败只记日志：报名已经落库，为了一条补位记录去回滚报名、把队长退回表单，
// 代价远大于「少一条租借」；而且租借是「可以补登记」的幂等数据
// （同一赛事同一个人只建一条在借，见 mercenaryLoansToCreate）。
func (s *Service) registerMercenaryLoans(t *model.Tournament, team *model.Team, roster []model.RosterEntry) {
	if s == nil || s.DB == nil || t == nil || team == nil {
		return
	}
	// 没启用雇佣兵的赛事不可能有 mercenary=true 的阵容（buildRegistrationRoster 会先拦住），
	// 这里再判一次是为了「开关被关掉后重新提交历史阵容」时不补建租借。
	if !t.MercenaryEnabled || len(roster) == 0 {
		return
	}
	index, err := s.mercenaryRosterUserIndex(roster)
	if err != nil {
		log.Printf("mercenary: build roster user index %s/%s: %v", t.ID, team.ID, err)
		return
	}
	members := make(map[string]bool, len(team.Members))
	for i := range team.Members {
		members[team.Members[i].UserID] = true
	}
	targets := mercenaryLoanTargets(roster,
		func(entry model.RosterEntry) (string, bool) { return mercenaryResolveRosterUser(index, entry) },
		func(userID string) bool { return members[userID] },
	)
	if len(targets) == 0 {
		return
	}

	// 一次读出本场已有的「在借」名单，而不是逐人 count：
	// 阵容最多 4 条，但一场赛事可能有 40 条租借，逐人查是典型的 N+1。
	var activeIDs []string
	if err := s.DB.Model(&model.MercenaryLoan{}).
		Where("tournament_id = ? AND released_at IS NULL", t.ID).
		Pluck("user_id", &activeIDs).Error; err != nil {
		log.Printf("mercenary: load active loan users %s: %v", t.ID, err)
		return
	}
	active := make(map[string]bool, len(activeIDs))
	for _, userID := range activeIDs {
		active[userID] = true
	}
	create := mercenaryLoansToCreate(targets, active)
	if len(create) == 0 {
		return
	}

	now := time.Now().UTC()
	loans := make([]model.MercenaryLoan, 0, len(create))
	for _, userID := range create {
		loans = append(loans, model.MercenaryLoan{
			ID:           uuid.NewString(),
			TournamentID: t.ID,
			TeamID:       team.ID,
			UserID:       userID,
			CreatedAt:    now,
		})
	}
	if err := s.DB.Create(&loans).Error; err != nil {
		// 失败只记日志：租借是补位记录，不值得为它回滚已经成功的报名
		// （见函数头的说明），列表接口的补扫也只按赛事状态补偿，不补建。
		log.Printf("mercenary: create loans %s/%s: %v", t.ID, team.ID, err)
	}
}

// mercenaryLoansToCreate 过滤掉「本场赛事已经有一条在借」的人。
//
// 抽成纯函数是为了能脱库断言幂等口径（见 mercenary_test.go）：
// 报名是「退赛再报名」就能重跑的一次动作，同一个人会被同一场比赛登记两次；
// 没有唯一索引兜底（表由 lead 建，本文件不改模型），这条过滤是唯一的幂等保证。
func mercenaryLoansToCreate(targets []string, active map[string]bool) []string {
	out := make([]string, 0, len(targets))
	for _, userID := range targets {
		if userID == "" || active[userID] {
			continue
		}
		out = append(out, userID)
	}
	return out
}

// ReleaseMercenaryLoans 释放某赛事全部「在借」的租借：写 released_at、通知雇佣兵与队长。
//
// 返回真正被释放的条数。幂等：只更新 released_at IS NULL 的行，
// 重复调用第二次一行都影响不到、也不会重复发通知（通知只在 RowsAffected==1 时发）。
//
// 为什么逐行更新而不是一条批量 UPDATE：批量更新只能拿到总数，
// 分不出「这一行是我释放的、还是并发路径刚释放的」，于是两条路径同时到达时
// 雇佣兵会收到两条一模一样「租借已结束」的通知。逐行的代价是一场赛事最多几十次往返，
// 而赛事结束是一次性事件，不值得为省这点往返去换重复通知。
func (s *Service) ReleaseMercenaryLoans(tournamentID string) int {
	if s == nil || s.DB == nil {
		return 0
	}
	tournamentID = strings.TrimSpace(tournamentID)
	if tournamentID == "" {
		return 0
	}

	var t model.Tournament
	if err := s.DB.Select("id, title, status").First(&t, "id = ?", tournamentID).Error; err != nil {
		return 0
	}
	var loans []model.MercenaryLoan
	if err := s.DB.Select("id, tournament_id, team_id, user_id").
		Where("tournament_id = ? AND released_at IS NULL", tournamentID).
		Order("created_at ASC").
		Find(&loans).Error; err != nil {
		log.Printf("mercenary: load unreleased loans %s: %v", tournamentID, err)
		return 0
	}
	if len(loans) == 0 {
		return 0
	}

	// 队长与队名、选手名都是通知文案要用的：批量取，别在循环里逐行查。
	teamIDs := make([]string, 0, len(loans))
	userIDs := make([]string, 0, len(loans))
	for i := range loans {
		teamIDs = append(teamIDs, loans[i].TeamID)
		userIDs = append(userIDs, loans[i].UserID)
	}
	teams, err := s.loadTeamsByIDs(teamIDs)
	if err != nil {
		log.Printf("mercenary: load teams for loans %s: %v", tournamentID, err)
	}
	captains := s.teamCaptainIDs(teamIDs)
	players := make(map[string]*model.User, len(userIDs))
	var loaded []model.User
	if err := s.DB.Select("id, username, nickname").
		Where("id IN ?", userIDs).Find(&loaded).Error; err != nil {
		log.Printf("mercenary: load users for loans %s: %v", tournamentID, err)
	}
	for i := range loaded {
		players[loaded[i].ID] = &loaded[i]
	}

	reason := mercenaryEndReason(t.Status)
	link := "/tournaments/" + t.ID
	released := 0
	now := time.Now().UTC()
	for i := range loans {
		loan := &loans[i]
		res := s.DB.Model(&model.MercenaryLoan{}).
			Where("id = ? AND released_at IS NULL", loan.ID).
			Update("released_at", now)
		if res.Error != nil {
			log.Printf("mercenary: release loan %s: %v", loan.ID, res.Error)
			continue
		}
		if res.RowsAffected == 0 {
			// 另一条路径刚刚释放过：不重复计数、也不重复通知。
			continue
		}
		released++

		teamName := "原队伍"
		if team := teams[loan.TeamID]; team != nil && strings.TrimSpace(team.Name) != "" {
			teamName = team.Name
		}
		s.notify(loan.UserID, NotifyMercenaryReleased, "雇佣兵租借已结束",
			fmt.Sprintf("「%s」%s，你在「%s」的临时补位已解除。", t.Title, reason, teamName),
			"/teams/"+loan.TeamID)

		captainID := captains[loan.TeamID]
		// 队长就是雇佣兵本人时只发一条：同一个人不需要收到两份同义通知。
		if captainID == "" || captainID == loan.UserID {
			continue
		}
		playerName := displayNickname(players[loan.UserID])
		if playerName == "" {
			playerName = "雇佣兵"
		}
		s.notify(captainID, NotifyMercenaryReleased, "雇佣兵已归还",
			fmt.Sprintf("「%s」%s，「%s」的雇佣兵 %s 已解除租借。", t.Title, reason, teamName, playerName),
			link)
	}
	return released
}

// mercenarySweepRow 是补扫时的一个赛事 ID 行。
type mercenarySweepRow struct {
	TournamentID string
}

// sweepEndedMercenaryLoans 补扫「赛事已到终点、但租借还没归还」的记录。
//
// 为什么要补扫而不是只靠事件：赛事结束有两条路径 —— 管理台切状态（UpdateTournament，
// 本文件已挂钩）与录分自动结束（match.go，不归本文件所有）。后者一旦漏挂钩子，
// 租借会永远停在「在借」，雇佣兵看起来一直挂在别人的队里，队长也不敢再招人。
// 补扫以「赛事状态」这条唯一事实为准做补偿：已经归还过时它只是一条空查询，
// 没归还过时它会补齐 released_at 与通知（与主路径互斥，不会重复通知）。
func (s *Service) sweepEndedMercenaryLoans() {
	if s == nil || s.DB == nil {
		return
	}
	var rows []mercenarySweepRow
	err := s.DB.Model(&model.MercenaryLoan{}).
		Select("DISTINCT mercenary_loans.tournament_id AS tournament_id").
		Joins("JOIN tournaments ON tournaments.id = mercenary_loans.tournament_id").
		Where("mercenary_loans.released_at IS NULL AND tournaments.status IN ?",
			[]model.TournamentStatus{model.TStatusFinished, model.TStatusCancelled}).
		Scan(&rows).Error
	if err != nil {
		// 补扫失败只记日志：它是补偿动作，不能让「看列表」变成 500。
		log.Printf("mercenary: sweep ended loans: %v", err)
		return
	}
	for _, row := range rows {
		s.ReleaseMercenaryLoans(row.TournamentID)
	}
}

// TeamMercenaryLoans 返回某支队的雇佣兵租借（在借在前），该队队长和后台工作人员可看。
//
// 为什么只有队长能看：租借记录里有「谁在你的队里临时补位」，
// 这条信息本身是战术安排（哪支队缺人、缺多久），队员看到只会去追问自己的位置。
func (s *Service) TeamMercenaryLoans(actor *model.User, teamID string) ([]*MercenaryLoanView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		return nil, BadRequest("缺少战队标识")
	}
	// 只取 id / captain_id：判权只需要队长是谁，不需要成员名单。
	var team model.Team
	if err := s.DB.Select("id, captain_id").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}
	if !isTeamCaptain(&team, actor.ID) && !IsStaff(actor) {
		return nil, Forbidden("仅队长可查看本队的雇佣兵租借")
	}
	s.sweepEndedMercenaryLoans()
	return s.mercenaryLoansOf(s.DB.Preload("User").Preload("Team").
		Where("team_id = ?", team.ID).
		// 「在借」排前面：队长打开这个页面的目的是「我队现在挂了几个雇佣兵」，
		// 已归还的历史压在下面才符合这个诉求（与转会收件箱 pending 优先同一取舍）。
		Order("CASE WHEN released_at IS NULL THEN 0 ELSE 1 END, created_at DESC").
		Limit(mercenaryLoanMaxLimit))
}

// MyMercenaryLoans 返回「我作为雇佣兵被租借过」的记录。
func (s *Service) MyMercenaryLoans(userID string) ([]*MercenaryLoanView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	s.sweepEndedMercenaryLoans()
	return s.mercenaryLoansOf(s.DB.Preload("User").Preload("Team").
		Where("user_id = ?", userID).
		// 与队长视图同一口径：正在借出的排在前面，已归还的历史在后。
		Order("CASE WHEN released_at IS NULL THEN 0 ELSE 1 END, created_at DESC").
		Limit(mercenaryLoanDefaultLimit))
}

// AdminMercenaryLoans 返回后台的全量租借流水（按创建时间倒序）。
//
// 只读接口不在服务层再判一次 staff：路由组已挂 adminOnly，
// 与 AdminTransfers 等既有只读接口同一约定。
func (s *Service) AdminMercenaryLoans(limit int) ([]*MercenaryLoanView, error) {
	if limit <= 0 {
		limit = mercenaryLoanDefaultLimit
	}
	if limit > mercenaryLoanAdminLimit {
		limit = mercenaryLoanAdminLimit
	}
	s.sweepEndedMercenaryLoans()
	return s.mercenaryLoansOf(s.DB.Preload("User").Preload("Team").
		Order("created_at DESC").Limit(limit))
}

// mercenaryLoansOf 执行列表查询并折叠成视图。
func (s *Service) mercenaryLoansOf(query *gorm.DB) ([]*MercenaryLoanView, error) {
	var loans []model.MercenaryLoan
	if err := query.Find(&loans).Error; err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(loans))
	for i := range loans {
		ids = append(ids, loans[i].TournamentID)
	}
	titles, err := s.tournamentTitles(ids)
	if err != nil {
		return nil, err
	}
	return mercenaryLoanViews(loans, titles), nil
}

// tournamentTitles 批量取赛事标题：列表要显示「为哪场赛事补位」，
// 逐行查赛事名是典型的 N+1（一场赛事最多 40 行租借）。
func (s *Service) tournamentTitles(tournamentIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(tournamentIDs))
	if len(tournamentIDs) == 0 {
		return out, nil
	}
	unique := make([]string, 0, len(tournamentIDs))
	seen := make(map[string]bool, len(tournamentIDs))
	for _, id := range tournamentIDs {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return out, nil
	}
	var rows []model.Tournament
	if err := s.DB.Select("id, title").Where("id IN ?", unique).Find(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		out[rows[i].ID] = rows[i].Title
	}
	return out, nil
}

// mercenaryLoanViews 把租借行折叠成对外视图；未预载的关联按空值处理。
func mercenaryLoanViews(loans []model.MercenaryLoan, titles map[string]string) []*MercenaryLoanView {
	views := make([]*MercenaryLoanView, 0, len(loans))
	for i := range loans {
		loan := &loans[i]
		view := &MercenaryLoanView{
			ID:              loan.ID,
			TournamentID:    loan.TournamentID,
			TournamentTitle: titles[loan.TournamentID],
			TeamID:          loan.TeamID,
			UserID:          loan.UserID,
			Status:          mercenaryLoanStatus(loan),
			CreatedAt:       loan.CreatedAt,
			ReleasedAt:      loan.ReleasedAt,
		}
		if loan.User != nil {
			view.Username = loan.User.Username
			view.Nickname = displayNickname(loan.User)
			view.EAID = loan.User.EAID
		}
		if loan.Team != nil {
			view.TeamName = loan.Team.Name
			view.TeamTag = loan.Team.Tag
		}
		views = append(views, view)
	}
	return views
}

// mercenaryTournamentLimit 是「某场赛事的租借」最多返回的条数。
//
// 一场赛事在借最多 2 名雇佣兵 × 20 队 = 40 条；但退赛重报、同一支队多次补位
// 都会留下历史行，200 与其它两个租借列表（我的 / 后台流水）同口径，
// 再往上翻也没有人看，只是把一次公开查询的响应撑大。
const mercenaryTournamentLimit = 200

// TournamentMercenaryView 是「某场赛事的雇佣兵租借」的一行。
//
// 为什么不复用 MercenaryLoanView：那一份是「我的租借 / 后台流水」，带着
// tournamentTitle 与 status —— 这个列表天然只属于一场赛事，赛事标题是重复信息；
// 状态也不再单独给，前端判 releasedAt 是否为空与别处同一口径（见 mercenaryLoanStatus），
// 多一个 status 字段就多一个会和 releasedAt 对不上的地方。
//
// 字段名仍与 MercenaryLoanView 保持一致（teamId / userId / eaId），前端才能同一套渲染。
type TournamentMercenaryView struct {
	ID         string     `json:"id"`
	TeamID     string     `json:"teamId"`
	TeamName   string     `json:"teamName,omitempty"`
	TeamTag    string     `json:"teamTag,omitempty"`
	UserID     string     `json:"userId"`
	Username   string     `json:"username,omitempty"`
	Nickname   string     `json:"nickname,omitempty"`
	EAID       string     `json:"eaId,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	ReleasedAt *time.Time `json:"releasedAt,omitempty"`
}

// mercenaryTournamentLess 是「某场赛事的租借列表」的排序规则，按重要性三级：
//
//  1. 未释放的排前面：这个页面要回答的是「本场现在挂了几个雇佣兵」，
//     已归还的是历史，压下去才符合这个诉求（与 TeamMercenaryLoans 同一取舍）；
//  2. 按队伍分组：同一支队的补位记录挨在一起，队长才看得出「这支队补了几个人」；
//     队名 → 队标 → teamId 逐级兜底，队名可以重复、队标也可以重复；
//  3. 组内按补位先后：先补的在前面，同毫秒时用 id 兜底，保证每次响应顺序稳定。
//
// 队伍或用户已被删除时队名为空串，会排在同组最前面：这些是脏数据（见
// AdminDeleteTeam 清理不到的历史），宁可显眼地露在顶部由运营发现，也不要藏。
func mercenaryTournamentLess(a, b *TournamentMercenaryView) bool {
	if (a.ReleasedAt == nil) != (b.ReleasedAt == nil) {
		return a.ReleasedAt == nil
	}
	if a.TeamName != b.TeamName {
		return a.TeamName < b.TeamName
	}
	if a.TeamTag != b.TeamTag {
		return a.TeamTag < b.TeamTag
	}
	if a.TeamID != b.TeamID {
		return a.TeamID < b.TeamID
	}
	if !a.CreatedAt.Equal(b.CreatedAt) {
		return a.CreatedAt.Before(b.CreatedAt)
	}
	return a.ID < b.ID
}

// mercenaryTournamentViews 把租借行折叠成赛事视图并按 mercenaryTournamentLess 排好。
//
// 抽成纯函数的原因与 mercenaryLoanTargets 一致：这段「折叠 + 排序」是赛事详情页
// 唯一会算错的地方，而它完全不需要数据库 —— 用两张 map 就能把「在借优先、
// 按队伍分组、队伍/用户被删过」三个矩阵在几毫秒内跑完（见 mercenary_test.go）。
//
// teams / users 里查不到的行一律按空值折叠，绝不在这里报错：
// 队伍被解散、账号被删除后，历史租借行仍然存在，列表不该整页 500。
func mercenaryTournamentViews(
	loans []model.MercenaryLoan,
	teams map[string]*model.Team,
	users map[string]*model.User,
) []*TournamentMercenaryView {
	views := make([]*TournamentMercenaryView, 0, len(loans))
	for i := range loans {
		loan := &loans[i]
		view := &TournamentMercenaryView{
			ID:         loan.ID,
			TeamID:     loan.TeamID,
			UserID:     loan.UserID,
			CreatedAt:  loan.CreatedAt,
			ReleasedAt: loan.ReleasedAt,
		}
		if team := teams[loan.TeamID]; team != nil {
			view.TeamName = team.Name
			view.TeamTag = team.Tag
		}
		if user := users[loan.UserID]; user != nil {
			view.Username = user.Username
			// 昵称留空时回落用户名：报名名单读的是 nickname，
			// 历史账号全是空串，直接渲染会出现一整列空白。
			view.Nickname = displayNickname(user)
			view.EAID = user.EAID
		}
		views = append(views, view)
	}
	sort.SliceStable(views, func(i, j int) bool {
		return mercenaryTournamentLess(views[i], views[j])
	})
	return views
}

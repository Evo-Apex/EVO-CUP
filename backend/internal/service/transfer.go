package service

import (
	"fmt"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 转会报价的状态取值。
//
// 用字符串列（model.TransferOffer.Status）而不是再加一套枚举类型：状态集合很小，
// 加状态时不必改模型、也不必迁移列；前端 types.ts 也只认这几个字符串。
const (
	TransferStatusPending  = "pending"  // 待选手处理
	TransferStatusAccepted = "accepted" // 选手已接受（已落 transfers 记录）
	TransferStatusDeclined = "declined" // 选手自己拒绝
	// TransferStatusCancelled 是「系统作废」：他接受了另一份报价，其余报价由后端收口。
	// 与 declined 分开记，队长才分得清「他不想来」和「他被别人先挖走了」。
	TransferStatusCancelled = "cancelled"
)

// 通知类型：转会相关。
//
// 就近定义在本文件而不是并入 notification.go 的常量块：那个文件属于通知模块，
// 转会的两个类型只被本文件写入，放一起会让并行改动互相踩（语义仍是全局唯一的字符串）。
const (
	NotifyTransferOffer    = "transfer_offer"    // 队长向选手发出转会邀请
	NotifyTransferAccepted = "transfer_accepted" // 选手接受转会，通知两支队的队长
)

const (
	transferPoolDefaultLimit = 20
	// 波 P102：50→200。前端传 limit=60 被 clamp 回 50，自由选手市场
	// 永远最多 50 人（用户反馈实锤）——和佣兵市场同款上限，统一 200。
	//
	// 波 P103：200→5000 拆 cap。生产 total=414 被 200 截断（前端还叠了
	// 一层「显示 60」）。与佣兵市场同一条理由：cap 落在可见数据量中间就
	// 变成功能限制。前端接真分页（每页 50）后，这里只留「挡住 limit=999999
	// 拖全表」的工程保险职责。
	transferPoolMaxLimit     = 5000
	transferHallDefaultLimit = 20
	transferHallMaxLimit     = 100
	// transferAdminMaxLimit 比大厅更宽：后台要能一次看够一段时间内的流水。
	transferAdminMaxLimit = 200
	// transferOfferMessageMax 与 TransferOffer.Message 的列宽（varchar 200）对齐。
	transferOfferMessageMax = 200
	// transferRecentHandled 是收件箱里保留的「已处理」条数：
	// 选手要能回看刚拒绝过谁，但没必要把全部历史都拉给前端。
	transferRecentHandled = 10
	// transferWindowDays / transferLimitPerWindow 是转会冷却口径：30 天内最多 2 次。
	//
	// 为什么要冷却：社区赛的战队只有 3 个主力位，没有冷却时「赛前临时换血」
	// 就是一套现成打法 —— 一个队长把人挖走、对方队长再把别人挖回来，
	// 同一批人一晚上能换三支队，报名名单与积分归属全部变成赛前博弈工具。
	// 30 天 / 2 次是「允许换一次环境、但不允许反复横跳」的最低门槛。
	transferWindowDays     = 30
	transferLimitPerWindow = 2
)

// TransferOfferInput 是 POST /api/transfers/offers 的入参。
type TransferOfferInput struct {
	UserID  string `json:"userId"`
	Message string `json:"message"`
}

// TransferCandidateView 是转会池里的一行（选手 + 他当前所在的战队）。
//
// 字段刻意做成平的（teamId / teamName 而不是嵌套 team 对象）：
// 转会池只需要展示「这人现在在哪支队」，前端不必为此再跑一次战队详情。
type TransferCandidateView struct {
	UserID        string `json:"userId"`
	Username      string `json:"username"`
	Nickname      string `json:"nickname"`
	EAID          string `json:"eaId"`
	RankTier      string `json:"rankTier"`
	RankTierLabel string `json:"rankTierLabel"`
	VerifyStatus  string `json:"verifyStatus"`
	AvatarURL     string `json:"avatarUrl"`
	TeamID        string `json:"teamId"`
	TeamName      string `json:"teamName"`
	// EloRating 是个人 ELO（没打过比赛的是起评分 2400），和选手名片、积分中心同一口径。
	EloRating float64 `json:"eloRating"`
	// TournamentsPlayed 是打过至少一局（结算过 ELO）的赛事数（2026-12-15 维护者定的口径）。
	TournamentsPlayed int `json:"tournamentsPlayed"`
}

// TransferPlayerView 是转会相关视图里的「选手卡片」。
//
// 字段对齐 frontend/src/lib/types.ts 里
// Pick<TeamMemberView, "userId" | "username" | "eaId" | "avatarUrl" | "rankTier">：
// 前端买的是同一份选手卡片组件，这里字段换名会让收件箱里出现一排空白。
type TransferPlayerView struct {
	UserID    string `json:"userId"`
	Username  string `json:"username"`
	Nickname  string `json:"nickname,omitempty"`
	EAID      string `json:"eaId"`
	AvatarURL string `json:"avatarUrl"`
	RankTier  string `json:"rankTier"`
}

// TransferOfferView 是一条转会邀请（收件箱里的一行）。
//
// 同时带 from/to 两个 TeamBrief 和两个 ID：前端拿 ID 做跳转（/teams/:id），
// 拿 brief 渲染队名队徽，两者都要，缺一个就得再补一次请求。
type TransferOfferView struct {
	ID         string              `json:"id"`
	UserID     string              `json:"userId"`
	FromTeamID string              `json:"fromTeamId"`
	ToTeamID   string              `json:"toTeamId"`
	Message    string              `json:"message"`
	Status     string              `json:"status"`
	User       *TransferPlayerView `json:"user,omitempty"`
	FromTeam   *TeamBrief          `json:"fromTeam"`
	ToTeam     *TeamBrief          `json:"toTeam"`
	CreatedAt  time.Time           `json:"createdAt"`
	HandledAt  *time.Time          `json:"handledAt,omitempty"`
}

// TransferView 是一条成功的转会记录（转会大厅 / 后台流水的一行）。
type TransferView struct {
	ID         string              `json:"id"`
	UserID     string              `json:"userId"`
	FromTeamID string              `json:"fromTeamId"`
	ToTeamID   string              `json:"toTeamId"`
	User       *TransferPlayerView `json:"user,omitempty"`
	FromTeam   *TeamBrief          `json:"fromTeam"`
	ToTeam     *TeamBrief          `json:"toTeam"`
	CreatedAt  time.Time           `json:"createdAt"`
}

// displayNickname 取展示用昵称：未填昵称时回落到站内用户名。
//
// 为什么要兜底：昵称是后加的选填字段，历史账号全是空串；
// 转会池 / 大厅直接渲染 nickname 会出现整列空白，看起来像数据丢了。
func displayNickname(user *model.User) string {
	if user == nil {
		return ""
	}
	if nickname := strings.TrimSpace(user.Nickname); nickname != "" {
		return nickname
	}
	return user.Username
}

// transferOfferFacts 是「队长能不能向某个选手发转会邀请」的全部判据。
//
// 抽成纯函数是为了不起数据库就能跑完整资格矩阵（见 transfer_test.go）：
// 转会涉及队长身份、对方是否开放、是否同队、是否重复报价
// 这几个条件，任何一个漏判都只会表现为「线上某个队长点了没反应」。
// 2026-12-15 起战队不限人数，也不再有「满员」；没有战队的自由身也能收转会邀请
// （入队申请停用了，转会邀请是入队的唯一入口）。
type transferOfferFacts struct {
	ActorID              string
	TargetID             string
	MyTeam               *model.Team // 发邀请的队长自己的战队（nil = 他还没队）
	TargetTeam           *model.Team // 目标当前所在战队（nil = 自由身）
	TargetOpenToTransfer bool
	PendingDuplicate     bool
}

// authorizeTransferOffer 按固定顺序判定报价资格，返回 nil 表示可以发。
//
// 顺序有讲究：先判「是不是人 / 是不是自己 / 是不是队长」（身份类错误返回 401/403/400），
// 再判「对方状态」（改不了但要解释清楚的 Conflict）。反过来的话，
// 一个普通队员点别人时会先看到「该玩家未开放转会」，完全误导。
func authorizeTransferOffer(f transferOfferFacts) error {
	if strings.TrimSpace(f.ActorID) == "" {
		return Unauthorized("请先登录")
	}
	if f.ActorID == f.TargetID {
		return BadRequest("不能把转会邀请发给自己")
	}
	if f.MyTeam == nil || !isTeamCaptain(f.MyTeam, f.ActorID) {
		return Forbidden("仅队长可发起转会")
	}
	// 停用闸门：入队只走邀请以后，转会是对外拉人的主要口子，停用队必须先断这一头。
	if isTeamSuspended(f.MyTeam) {
		return Conflict("战队已停用，暂停发出转会邀请")
	}
	// 波 O3：开关只治「在队被挖」。自由身（TargetTeam=nil）是入队不是转会，
	// 不该要求对方先在档案里翻开关——12-15 入队申请停用后，队长在市场里
	// 邀请自由身就是入队主入口；开关留给在队的人做「可被挖角」的 opt-in。
	if f.TargetTeam != nil && !f.TargetOpenToTransfer {
		return Conflict("该玩家当前未开放转会")
	}
	// 没有战队（TargetTeam == nil）的自由身照样能收：接受时不用从原队删人，
	// 转会记录的原战队留空，转会大厅显示「自由身」。
	if f.TargetTeam != nil && f.TargetTeam.ID == f.MyTeam.ID {
		return Conflict("该玩家已在你的战队中")
	}
	if f.PendingDuplicate {
		return Conflict("已发送过转会邀请，等待对方处理")
	}
	return nil
}

// teamByUserIDs 批量取「这些选手当前所在战队」。
//
// 返回 map 而不是按用户顺序的切片：一人一队是产品口径，但历史数据可能残留
// 跨队关系，调用方只需要「这个人属于哪支队」，多出来的一队丢掉即可。
//
// 没有用 Preload("Team")：model.TeamMember 上只有 User 关联，没有 Team 关联
// （模型不归本文件所有，不能为了这处读取去改它），所以分两次查再在内存里拼。
func (s *Service) teamByUserIDs(userIDs []string) (map[string]*model.Team, error) {
	out := make(map[string]*model.Team, len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	type membershipRow struct {
		UserID string
		TeamID string
	}
	var rows []membershipRow
	if err := s.DB.Model(&model.TeamMember{}).
		Select("user_id, team_id").Where("user_id IN ?", userIDs).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	teamIDs := make([]string, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		if seen[row.TeamID] {
			continue
		}
		seen[row.TeamID] = true
		teamIDs = append(teamIDs, row.TeamID)
	}
	teams := make(map[string]*model.Team, len(teamIDs))
	if len(teamIDs) > 0 {
		var found []model.Team
		if err := s.DB.Where("id IN ?", teamIDs).Find(&found).Error; err != nil {
			return nil, err
		}
		for i := range found {
			teams[found[i].ID] = &found[i]
		}
	}
	for _, row := range rows {
		if _, exists := out[row.UserID]; exists {
			continue
		}
		if team := teams[row.TeamID]; team != nil {
			out[row.UserID] = team
		}
	}
	return out, nil
}

// hasPendingTransferOffer 判断「这个队是否已经给这个人发过还没处理的转会邀请」。
func (s *Service) hasPendingTransferOffer(targetID, toTeamID string) (bool, error) {
	var count int64
	if err := s.DB.Model(&model.TransferOffer{}).
		Where("user_id = ? AND to_team_id = ? AND status = ?", targetID, toTeamID, TransferStatusPending).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

// transferWindowStart 是冷却窗口的起点：现在往前 30 天。
//
// 单抽一个纯函数而不是在两处各写一次 now.Add(-30*24h)：统计（recentTransferCount）
// 与单测的边界断言必须用同一个表达式，否则「正好 30 天前那次算不算」会各说各话。
func transferWindowStart(now time.Time) time.Time {
	return now.Add(-transferWindowDays * 24 * time.Hour)
}

// transferCooldownError 把「窗口内的成功转会次数」翻译成业务错误。
//
// 抽成纯函数是为了能不起数据库就跑完整矩阵（0 / 1 / 2 / 3 次，见 transfer_test.go）：
// 这个阈值是「接受转会」唯一的频率闸门，判成 > 还是 >= 只差一次，线上却是
// 「能换第二次」与「第二次就换不了」的区别。
func transferCooldownError(recent int) error {
	if recent < transferLimitPerWindow {
		return nil
	}
	return Conflict("30 天内最多转会 %d 次，请稍后再试", transferLimitPerWindow)
}

// recentTransferCount 统计该用户在上一次转会窗口内的成功转会条数。
//
// 只数 transfers（成功换队的流水），不数 transfer_offers：被拒绝、被作废的报价
// 没有真的换队，把它们算进冷却会让「被十个人挖过、一次都没去」的人反而被锁住。
func (s *Service) recentTransferCount(userID string, now time.Time) (int64, error) {
	var count int64
	err := s.DB.Model(&model.Transfer{}).
		Where("user_id = ? AND created_at >= ?", userID, transferWindowStart(now)).
		Count(&count).Error
	return count, err
}

// TransferPool 列出「已开放转会、且不在我队」的选手。
//
// 需要登录：池子里带 EA ID 与段位，属于选手资料；公开列出等于给爬虫一份
// 「全站可挖角名单」。队长和普通玩家看到的是同一份池子 —— 挖人是公开行为，
// 谁都可以先看看市场，只有发报价时才校验队长身份。
func (s *Service) TransferPool(actor *model.User, q, mode string, limit, offset int) ([]*TransferCandidateView, int, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, 0, Unauthorized("请先登录")
	}
	if limit <= 0 {
		limit = transferPoolDefaultLimit
	}
	if limit > transferPoolMaxLimit {
		limit = transferPoolMaxLimit
	}
	if offset < 0 {
		offset = 0
	}
	// 波 P104：市场分离。free（缺省）= 自由人市场——纯无队选手；
	// invite = 转会邀请——有战队且开了「接受转会」的选手。旧口径是
	// `open_to_transfer OR 无队` 一锅烩，有队的人混在自由人市场里。
	inviteMode := strings.EqualFold(strings.TrimSpace(mode), "invite")

	// 排除已在我队的人：队长自己的阵容不该出现在「可挖名单」里。
	myTeamIDs, err := s.userTeamIDs(actor.ID)
	if err != nil {
		return nil, 0, err
	}

	// 波 P102：查询抽 buildScope——Count 与 Find 各用一条链（gorm 链被
	// Count 的 statement 沾污后不可复用），limit/offset 分页 + total 总数。
	buildScope := func() *gorm.DB {
		query := s.DB.Model(&model.User{})
		if inviteMode {
			// 转会邀请：有队 + 开放转会。
			query = query.Where("open_to_transfer = ? AND id IN (?)", true,
				s.DB.Model(&model.TeamMember{}).Select("user_id"))
		} else {
			// 自由人市场：纯无队（不再混入开了转会的在队选手）。
			query = query.Where("id NOT IN (?)", s.DB.Model(&model.TeamMember{}).Select("user_id"))
		}
		if len(myTeamIDs) > 0 {
			query = query.Where("id NOT IN (?)", s.DB.Model(&model.TeamMember{}).
				Select("user_id").Where("team_id IN ?", myTeamIDs))
		}
		if keyword := strings.TrimSpace(q); keyword != "" {
			// 昵称 / 用户名 / EA ID 三路模糊匹配：队长多数只记得游戏里的名字，
			// 未必知道对方注册时的站内用户名，只按其中一列搜会出现「明明有这人却搜不到」。
			like := "%" + keyword + "%"
			query = query.Where("username ILIKE ? OR nickname ILIKE ? OR ea_id ILIKE ?", like, like, like)
		}
		return query
	}
	var total int64
	if err := buildScope().Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var users []model.User
	if err := buildScope().Order("updated_at DESC").Limit(limit).Offset(offset).Find(&users).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]string, 0, len(users))
	for i := range users {
		ids = append(ids, users[i].ID)
	}
	teams, err := s.teamByUserIDs(ids)
	if err != nil {
		return nil, 0, err
	}
	played, err := s.tournamentsPlayedByUserIDs(ids)
	if err != nil {
		return nil, 0, err
	}

	views := make([]*TransferCandidateView, 0, len(users))
	for i := range users {
		user := &users[i]
		view := &TransferCandidateView{
			UserID:        user.ID,
			Username:      user.Username,
			Nickname:      displayNickname(user),
			EAID:          user.EAID,
			RankTier:      string(user.RankTier),
			RankTierLabel: user.RankTier.Label(),
			VerifyStatus:  string(user.VerifyStatus),
			AvatarURL:     user.AvatarURL,
		}
		view.EloRating, _ = playerEloSnapshot(user)
		view.TournamentsPlayed = played[user.ID]
		if team := teams[user.ID]; team != nil {
			view.TeamID = team.ID
			view.TeamName = team.Name
		}
		views = append(views, view)
	}
	return views, int(total), nil
}

// tournamentsPlayedByUserIDs 批量数「这些选手打过几场赛事」。
//
// 按 elo_histories 去重 tournament_id：每录一局成绩就给上场的人记一行 ELO 历史，
// 成绩撤回时这些行跟着删，所以它就是「实际打过至少一局」的赛事集合。
// 只报名、没打过一局的赛事不算。
func (s *Service) tournamentsPlayedByUserIDs(userIDs []string) (map[string]int, error) {
	out := make(map[string]int, len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	type row struct {
		UserID string
		N      int
	}
	var rows []row
	if err := s.DB.Model(&model.EloHistory{}).
		Select("user_id, COUNT(DISTINCT import_id) AS n").
		Where("user_id IN ?", userIDs).
		Group("user_id").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.UserID] = r.N
	}
	return out, nil
}

// CreateTransferOffer 由队长向「已开放转会」的选手发出转会邀请。
//
// 转会是双向确认：队长报价，选手在收件箱里点接受才真正换队。
// 单向拉人（队长直接把别人拽进队）在社区赛里一定会被用来抢人，
// 所以入口只有报价，落库只写到 transfer_offers，不动 team_members。
func (s *Service) CreateTransferOffer(actor *model.User, in TransferOfferInput) (*TransferOfferView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	targetID := strings.TrimSpace(in.UserID)
	if targetID == "" {
		return nil, BadRequest("请选择要邀请的选手")
	}
	message := strings.TrimSpace(in.Message)
	if len([]rune(message)) > transferOfferMessageMax {
		return nil, BadRequest("转会留言最多 %d 字", transferOfferMessageMax)
	}

	var target model.User
	if err := s.DB.First(&target, "id = ?", targetID).Error; err != nil {
		return nil, NotFound("玩家不存在")
	}

	myTeam, err := s.userTeamOf(actor.ID)
	if err != nil {
		return nil, err
	}
	targetTeam, err := s.userTeamOf(target.ID)
	if err != nil {
		return nil, err
	}
	duplicate := false
	if myTeam != nil {
		if duplicate, err = s.hasPendingTransferOffer(target.ID, myTeam.ID); err != nil {
			return nil, err
		}
	}

	if err := authorizeTransferOffer(transferOfferFacts{
		ActorID:              actor.ID,
		TargetID:             target.ID,
		MyTeam:               myTeam,
		TargetTeam:           targetTeam,
		TargetOpenToTransfer: target.OpenToTransfer,
		PendingDuplicate:     duplicate,
	}); err != nil {
		return nil, err
	}

	// 到这里 myTeam 已非空（authorizeTransferOffer 判过）；targetTeam 为空 = 自由身。
	// 原队按「报价时」快照记下：他可能在被处理前自己退了队，
	// 那种情况会在接受时被「仍在原队」的删行条件挡住（见 AcceptTransferOffer）。
	fromTeamID := ""
	if targetTeam != nil {
		fromTeamID = targetTeam.ID
	}
	offer := &model.TransferOffer{
		ID:         uuid.NewString(),
		UserID:     target.ID,
		FromTeamID: fromTeamID,
		ToTeamID:   myTeam.ID,
		Message:    message,
		Status:     TransferStatusPending,
		CreatedAt:  time.Now().UTC(),
	}
	if err := s.DB.Create(offer).Error; err != nil {
		return nil, ErrFromDB(err, "发送转会邀请失败")
	}

	// 通知发给「被邀请的选手」而不是队长：这条报价是等他处理的待办。
	s.notify(target.ID, NotifyTransferOffer, "收到转会邀请",
		fmt.Sprintf("「%s」邀请你转会加入，可在转会收件箱里接受或拒绝。", myTeam.Name), "/transfers")

	offer.User = &target
	offer.ToTeam = myTeam
	offer.FromTeam = targetTeam
	return transferOfferView(offer), nil
}

// transferPlayerViewOf 把选手账号折叠成转会视图里的选手卡片；nil 账号回 nil。
func transferPlayerViewOf(user *model.User) *TransferPlayerView {
	if user == nil {
		return nil
	}
	return &TransferPlayerView{
		UserID:    user.ID,
		Username:  user.Username,
		Nickname:  displayNickname(user),
		EAID:      user.EAID,
		AvatarURL: user.AvatarURL,
		RankTier:  string(user.RankTier),
	}
}

// transferOfferView 把一条报价折叠成对外视图；未预载的关联按空值处理。
func transferOfferView(offer *model.TransferOffer) *TransferOfferView {
	if offer == nil {
		return nil
	}
	return &TransferOfferView{
		ID:         offer.ID,
		UserID:     offer.UserID,
		FromTeamID: offer.FromTeamID,
		ToTeamID:   offer.ToTeamID,
		Message:    offer.Message,
		Status:     offer.Status,
		User:       transferPlayerViewOf(offer.User),
		FromTeam:   briefFromTeam(offer.FromTeam),
		ToTeam:     briefFromTeam(offer.ToTeam),
		CreatedAt:  offer.CreatedAt,
		HandledAt:  offer.HandledAt,
	}
}

// MyTransferOffers 返回我的转会收件箱：待处理的在前，最近已处理的在后。
//
// 排序不用时间混排而是「pending 优先」：收件箱的第一诉求是「还有谁在挖我」，
// 混排会让一条上周的已拒绝报价压在今天的待处理报价上面。
func (s *Service) MyTransferOffers(userID string) ([]*TransferOfferView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	// 收件箱只需要「战队名 + 队长发的留言」，因此两个关联都预载，
	// 免得前端为了渲染一条报价再逐条查队名。
	base := func() *gorm.DB {
		return s.DB.Preload("User").Preload("FromTeam").Preload("ToTeam").
			Where("user_id = ?", userID)
	}

	pending := make([]model.TransferOffer, 0, 8)
	if err := base().Where("status = ?", TransferStatusPending).
		Order("created_at DESC").Find(&pending).Error; err != nil {
		return nil, err
	}
	handled := make([]model.TransferOffer, 0, transferRecentHandled)
	if err := base().Where("status <> ?", TransferStatusPending).
		Order("created_at DESC").Limit(transferRecentHandled).Find(&handled).Error; err != nil {
		return nil, err
	}
	views := make([]*TransferOfferView, 0, len(pending)+len(handled))
	for i := range pending {
		views = append(views, transferOfferView(&pending[i]))
	}
	for i := range handled {
		views = append(views, transferOfferView(&handled[i]))
	}
	return views, nil
}

// AcceptTransferOffer 由选手本人接受转会：换队 + 落转会记录 + 通知两位队长。
//
// 全部写操作在一个事务里，且先按固定顺序锁住两支队伍行：
//   - 不锁行的话，「对手队同时挖同一个人」会让两边都读到「新队还有空位」，
//     最后一个人占两个队的名额（team_members 的唯一索引会挡住，但报错会变成 500）；
//   - 事件顺序固定成「先出原队、再进新队」：中途失败整笔回滚，
//     不会出现「已经从 A 队退出但还没进 B 队」的空档状态被别的事务读到。
func (s *Service) AcceptTransferOffer(userID, offerID string) (*TransferView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var offer model.TransferOffer
	if err := s.DB.First(&offer, "id = ?", strings.TrimSpace(offerID)).Error; err != nil {
		return nil, NotFound("转会邀请不存在")
	}
	if offer.UserID != userID {
		return nil, Forbidden("这不是发给你的转会邀请")
	}
	if offer.Status != TransferStatusPending {
		return nil, Conflict("该转会邀请已处理")
	}
	// 冷却在事务之前判：30 天最多 2 次是「接受转会」的频率闸门，
	// 放在事务里判断行不通 —— 它要读的是本表的历史行，而本事务马上就会往里写一行，
	// 锁住 team 行也挡不住「同一个人同时接受两份报价」（那是两条不同的 team 行）。
	recent, err := s.recentTransferCount(userID, time.Now().UTC())
	if err != nil {
		return nil, ErrFromDB(err, "检查转会冷却失败")
	}
	if err := transferCooldownError(int(recent)); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	transfer := &model.Transfer{
		ID:         uuid.NewString(),
		UserID:     userID,
		FromTeamID: offer.FromTeamID,
		ToTeamID:   offer.ToTeamID,
		CreatedAt:  now,
	}
	var (
		fromCaptainID string
		toCaptainID   string
		fromTeamName  string
		toTeamName    string
	)

	err = s.DB.Transaction(func(tx *gorm.DB) error {
		teamIDs := []string{offer.ToTeamID}
		if offer.FromTeamID != "" && offer.FromTeamID != offer.ToTeamID {
			teamIDs = append(teamIDs, offer.FromTeamID)
		}
		var locked []model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id IN ?", teamIDs).Order("id").Find(&locked).Error; err != nil {
			return err
		}
		teams := make(map[string]*model.Team, len(locked))
		for i := range locked {
			teams[locked[i].ID] = &locked[i]
		}
		toTeam := teams[offer.ToTeamID]
		if toTeam == nil {
			return NotFound("受邀战队已解散")
		}
		// 邀请发出后战队才被停用的，接受这一头也要拦住。
		if isTeamSuspended(toTeam) {
			return Conflict("这支战队已停用，暂不能入队")
		}
		fromTeam := teams[offer.FromTeamID]

		if offer.FromTeamID != "" {
			// 「仍在原队」是删行条件而不是事先断言：
			// 选手可能在处理报价前已经自己退队 / 或被原队长踢了。
			result := tx.Where("team_id = ? AND user_id = ?", offer.FromTeamID, userID).
				Delete(&model.TeamMember{})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return Conflict("你已不在原战队，这条转会邀请已失效")
			}
		}

		if err := tx.Create(&model.TeamMember{
			ID:       uuid.NewString(),
			TeamID:   toTeam.ID,
			UserID:   userID,
			Role:     model.MemberMember,
			JoinedAt: now,
		}).Error; err != nil {
			return Conflict("加入新战队失败：你可能已加入其它战队")
		}
		if err := endMercenaryContractsOnJoin(tx, toTeam.ID, userID); err != nil {
			return err
		}
		if err := tx.Create(transfer).Error; err != nil {
			return err
		}
		if err := tx.Model(&model.TransferOffer{}).Where("id = ?", offer.ID).
			Updates(map[string]any{"status": TransferStatusAccepted, "handled_at": now}).Error; err != nil {
			return err
		}
		// 一人一队：其它还没处理的报价同时作废。不自动收口的话，
		// 他到了新队还能再点一次「接受」，于是同一份报价把同一个人搬两次队，
		// 队长那边看到的却是两条都有效。
		if err := tx.Model(&model.TransferOffer{}).
			Where("user_id = ? AND status = ? AND id <> ?", userID, TransferStatusPending, offer.ID).
			Updates(map[string]any{"status": TransferStatusCancelled, "handled_at": now}).Error; err != nil {
			return err
		}

		if fromTeam != nil {
			fromCaptainID = fromTeam.CaptainID
			fromTeamName = fromTeam.Name
		}
		toCaptainID = toTeam.CaptainID
		toTeamName = toTeam.Name
		return nil
	})
	if err != nil {
		return nil, ErrFromDB(err, "接受转会失败")
	}

	// 通知放在事务提交之后：notify 走 s.DB，写不进同一笔事务，
	// 放在事务里一旦回滚就会留下「转会成功」的假消息。
	var player model.User
	playerName := userID // 读不到用户时退回 userID，通知文案不至于是空的「已转会至」
	if err := s.DB.First(&player, "id = ?", userID).Error; err == nil {
		playerName = displayNickname(&player)
		transfer.User = &player
	}
	if fromCaptainID != "" && fromCaptainID != toCaptainID {
		s.notify(fromCaptainID, NotifyTransferAccepted, "队员转会离开",
			fmt.Sprintf("%s 已转会至「%s」，原阵容请及时补人。", playerName, toTeamName),
			"/teams/"+offer.FromTeamID)
	}
	s.notify(toCaptainID, NotifyTransferAccepted, "转会已完成",
		fmt.Sprintf("%s 已从「%s」转会加入你的战队。", playerName, fromTeamName),
		"/teams/"+offer.ToTeamID)

	// 关联只为出视图：FromTeam 可能为 nil（原队已解散），视图按空对象处理。
	if offer.FromTeamID != "" {
		var from model.Team
		if err := s.DB.First(&from, "id = ?", offer.FromTeamID).Error; err == nil {
			transfer.FromTeam = &from
		}
	}
	if team, err := s.teamByUserIDs([]string{userID}); err == nil {
		transfer.ToTeam = team[userID]
	}
	// 波 P35：转会动了两个队的阵容——一起失效。
	if offer.FromTeamID != "" {
		s.InvalidateTeams(offer.FromTeamID)
	}
	if offer.ToTeamID != "" {
		s.InvalidateTeams(offer.ToTeamID)
	}
	return transferViewOf(transfer), nil
}

// transferViewOf 把一条转会记录折叠成对外视图。
func transferViewOf(transfer *model.Transfer) *TransferView {
	if transfer == nil {
		return nil
	}
	view := &TransferView{
		ID:         transfer.ID,
		UserID:     transfer.UserID,
		FromTeamID: transfer.FromTeamID,
		ToTeamID:   transfer.ToTeamID,
		User:       transferPlayerViewOf(transfer.User),
		FromTeam:   briefFromTeam(transfer.FromTeam),
		ToTeam:     briefFromTeam(transfer.ToTeam),
		CreatedAt:  transfer.CreatedAt,
	}
	return view
}

// DeclineTransferOffer 由选手本人拒绝转会邀请。
func (s *Service) DeclineTransferOffer(userID, offerID string) error {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return Unauthorized("请先登录")
	}
	var offer model.TransferOffer
	if err := s.DB.First(&offer, "id = ?", strings.TrimSpace(offerID)).Error; err != nil {
		return NotFound("转会邀请不存在")
	}
	if offer.UserID != userID {
		return Forbidden("这不是发给你的转会邀请")
	}
	if offer.Status != TransferStatusPending {
		return Conflict("该转会邀请已处理")
	}
	// 带上 status 条件更新：两个人同时点「拒绝」时，第二次更新不到行，直接按已处理报错，
	// 而不是把一条「已接受」的报价改回 declined。
	result := s.DB.Model(&model.TransferOffer{}).
		Where("id = ? AND status = ?", offer.ID, TransferStatusPending).
		Updates(map[string]any{"status": TransferStatusDeclined, "handled_at": time.Now().UTC()})
	if result.Error != nil {
		return ErrFromDB(result.Error, "拒绝转会邀请失败")
	}
	if result.RowsAffected == 0 {
		return Conflict("该转会邀请已处理")
	}
	return nil
}

// TransferHall 是公开的转会大厅：最近成功的转会（选手 / 原队 / 新队 / 时间）。
//
// 只读 success 记录、不返回报价：大厅是「谁去了哪」的公示板，
// 把还在待处理的报价也放进来等于公开挖人进度，容易变成施压工具。
func (s *Service) TransferHall(limit int) ([]*TransferView, error) {
	return s.listTransfers(limit, transferHallDefaultLimit, transferHallMaxLimit)
}

// AdminTransfers 是后台的全量转会流水。
func (s *Service) AdminTransfers(limit int) ([]*TransferView, error) {
	return s.listTransfers(limit, transferHallDefaultLimit, transferAdminMaxLimit)
}

// listTransfers 是 TransferHall / AdminTransfers 的共用查询。
//
// 两处唯一的差别是条数上限，所以共用一个函数：分叉实现会让
// 「后台能看到的历史比大厅短」这种不一致悄悄长出来。
func (s *Service) listTransfers(limit, def, max int) ([]*TransferView, error) {
	if limit <= 0 {
		limit = def
	}
	if limit > max {
		limit = max
	}
	var transfers []model.Transfer
	if err := s.DB.Preload("User").Preload("FromTeam").Preload("ToTeam").
		Order("created_at DESC").Limit(limit).Find(&transfers).Error; err != nil {
		return nil, err
	}
	views := make([]*TransferView, 0, len(transfers))
	for i := range transfers {
		views = append(views, transferViewOf(&transfers[i]))
	}
	return views, nil
}

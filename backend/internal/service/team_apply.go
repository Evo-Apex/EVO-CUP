package service

import (
	"errors"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 本文件是 v22「申请制入队」与「战队审核」的业务用例：
//
//	POST   /api/teams/:id/applications         玩家提交入队申请
//	GET    /api/teams/:id/applications         队长看本队待审申请
//	PATCH  /api/teams/:id/applications/:appId  队长同意 / 拒绝
//	GET    /api/me/team-applications           我看自己提交过的申请
//	GET    /api/admin/team-applications        后台全量视角
//	POST   /api/admin/teams                    后台代建战队（初始 approved）
//	PATCH  /api/admin/teams/:id                后台改资料 / 改审核结论
//	DELETE /api/admin/teams/:id                后台硬删战队
//
// 为什么整条链路都要「审核」而不是发个邀请码：邀请码是单向凭据，
// 队长不知道谁在用、也拦不住凑数的人；申请则是双向可见、可拒绝、可留痕的，
// 而战队名/缩写要进记分表与直播画面，本身也必须先过赛事组这一关。
//
// 判定规则全部抽成纯函数（authorizeTeamApplication / authorizeTeamApplicationReview），
// 因为本仓库的单测不连 Postgres：资格矩阵与审核矩阵都能在几毫秒内断言完
// （见 team_apply_test.go）。

const (
	// 入队申请状态：pending → approved / rejected，处理过就不再变。
	teamApplicationPending  = "pending"
	teamApplicationApproved = "approved"
	teamApplicationRejected = "rejected"

	teamApplicationMessageMax = 200
	teamApplicationNoteMax    = 300
	teamVerifyNoteMax         = 300
	teamApplicationListLimit  = 50
	teamApplicationMaxLimit   = 200
	// teamApplicationPendingLimit 是同一玩家能同时挂着的待审申请上限。
	// 没有上限的话，一个人可以把全站战队的审批队列都刷一遍。
	teamApplicationPendingLimit = 3

	// 通知类型：前端按 type 选图标与文案，上线后不要再改值。
	NotifyTeamApplication = "team_application" // 入队申请有新进展（队长收到新申请 / 玩家收到处理结果）
	NotifyTeamVerify      = "team_verify"      // 战队审核结论
)

// TeamApplicationView 是入队申请的对外视图。
//
// 为什么不直接回 model.TeamApplication：那会把申请人的 User 关联整包带出网
// （邮箱、密码哈希都在里面）。队长侧只需要「这人是谁、什么段位、审核过没过」，
// 玩家侧只需要「我申请了哪支队、结果是什么」，两边共用这一份最小字段集。
type TeamApplicationView struct {
	ID            string     `json:"id"`
	TeamID        string     `json:"teamId"`
	Team          *TeamBrief `json:"team,omitempty"`
	UserID        string     `json:"userId"`
	Nickname      string     `json:"nickname"`
	EAID          string     `json:"eaId"`
	RankTier      string     `json:"rankTier"`
	RankTierLabel string     `json:"rankTierLabel"`
	VerifyStatus  string     `json:"verifyStatus"`
	Message       string     `json:"message"`
	// Note 是队长处理时留下的理由（拒绝时必看，通过时一般为空）。
	// 申请列表里要能回看「当时为什么被拒」，否则玩家只能去翻通知。
	Note      string     `json:"note"`
	Status    string     `json:"status"`
	HandledAt *time.Time `json:"handledAt,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
}

// teamApplicationView 把「申请行 + 申请人 + 战队」压成对外视图。
// applicant / team 允许为 nil：关联被删掉的历史数据不该让列表整个 500。
func teamApplicationView(app *model.TeamApplication, applicant *model.User, team *model.Team) *TeamApplicationView {
	if app == nil {
		return nil
	}
	view := &TeamApplicationView{
		ID:        app.ID,
		TeamID:    app.TeamID,
		Team:      briefFromTeam(team),
		UserID:    app.UserID,
		Message:   app.Message,
		Note:      app.Note,
		Status:    app.Status,
		HandledAt: app.HandledAt,
		CreatedAt: app.CreatedAt,
	}
	if applicant != nil {
		view.Nickname = displayNickname(applicant)
		view.EAID = applicant.EAID
		view.RankTier = string(applicant.RankTier)
		view.RankTierLabel = applicant.RankTier.Label()
		view.VerifyStatus = string(applicant.VerifyStatus)
	}
	return view
}

// ---------------------------------------------------------------------------
// 归一化与校验（纯函数）
// ---------------------------------------------------------------------------

// normalizeTeamApplicationMessage 归一申请留言：去首尾空白，最多 200 字。
//
// 留言是选填的：申请的核心信息是「谁想进哪支队」，留言只是给他一个
// 自我介绍的窗口，强制必填只会让所有人都写「1」。
func normalizeTeamApplicationMessage(raw string) (string, error) {
	message := strings.TrimSpace(raw)
	if len([]rune(message)) > teamApplicationMessageMax {
		return "", BadRequest("申请留言最多 %d 字", teamApplicationMessageMax)
	}
	return message, nil
}

// normalizeTeamApplicationNote 归一审核备注：去首尾空白，最多 300 字。
func normalizeTeamApplicationNote(raw string) (string, error) {
	note := strings.TrimSpace(raw)
	if len([]rune(note)) > teamApplicationNoteMax {
		return "", BadRequest("审核备注最多 %d 字", teamApplicationNoteMax)
	}
	return note, nil
}

// normalizeTeamApplicationAction 把前端/文档里各种写法归一到 approved / rejected。
//
// 同时接受动词（approve/reject）与过去式（approved/rejected）：
// 前端按钮传 approve，后台脚本按状态传 approved，两边都别为了对齐改代码。
func normalizeTeamApplicationAction(raw string) (string, error) {
	switch value := strings.ToLower(strings.TrimSpace(raw)); value {
	case "approve", "approved", "accept", "accepted", "pass":
		return teamApplicationApproved, nil
	case "reject", "rejected", "decline", "declined", "refuse":
		return teamApplicationRejected, nil
	case "":
		return "", BadRequest("请选择处理结果（approve / reject）")
	default:
		return "", BadRequest("未知处理结果：%s（可选 approve / reject）", raw)
	}
}

// teamApplicationStatusFilter 解析后台列表的状态过滤：空或 all 表示不筛选。
func teamApplicationStatusFilter(raw string) (string, bool, error) {
	switch value := strings.ToLower(strings.TrimSpace(raw)); value {
	case "", "all":
		return "", false, nil
	case teamApplicationPending, teamApplicationApproved, teamApplicationRejected:
		return value, true, nil
	default:
		return "", false, BadRequest("未知申请状态：%s（可选 all / pending / approved / rejected）", raw)
	}
}

// normalizeTeamVerifyStatus 归一战队审核状态（后台 PATCH 用）：非法值直接 400。
func normalizeTeamVerifyStatus(raw string) (model.VerifyStatus, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return "", BadRequest("请指定审核状态（none / pending / approved / rejected）")
	}
	status := model.VerifyStatus(value)
	if !status.Valid() {
		return "", BadRequest("未知审核状态：%s（可选 none / pending / approved / rejected）", raw)
	}
	return status, nil
}

// memberRoleForJoin 决定新人占主力还是替补位：主力位（最多 3）没满就进主力。
//
// 为什么不复用 team.go 的 memberRoleFor(total, starters)：那个函数按
// 「总人数 < 3」判主力，遇到「2 主力 + 1 替补」的满编队会把新人塞进替补 ——
// 而替补位已经被占了，结果是一队两个替补、主力位空着。这里只看主力位数。
func memberRoleForJoin(members []model.TeamMember) model.MemberRole {
	if countStarterMembers(members) < maxStartersPerTeam {
		return model.MemberMember
	}
	return model.MemberSub
}

// ---------------------------------------------------------------------------
// 申请资格 / 审核权限（纯函数，单测矩阵直接打这两个）
// ---------------------------------------------------------------------------

// teamApplyFacts 是「能不能提交入队申请」需要的全部事实，全部来自内存对象。
//
// 单独定义而不是在 ApplyToTeam 里写六个 if：资格矩阵是产品口径最密集的地方
// （登录 / 选手审核 / 一人一队 / 战队审核 / 满员 / 重复申请），
// 抽出来才能不起数据库把 6 条规则的全部组合跑一遍。
type teamApplyFacts struct {
	Applicant    *model.User // 申请人（含选手审核状态）
	Target       *model.Team // 想加入的战队（含 Members，人数取 len）
	CurrentTeam  *model.Team // 申请人当前所在战队；nil 表示自由身
	PendingCount int64       // 该用户对这支战队的待审申请数
}

// authorizeTeamApplication 判定申请入队的资格，返回 nil 表示可以提交。
//
// 判定顺序就是用户能理解的顺序：先身份（401）、再自己的审核状态（403）、
// 再自己的队籍（409）、最后才是目标战队的门槛（409）。
// 反过来的话，一个没队也没审核的人点「申请」，会先被告知「该战队尚未通过审核」，
// 而他根本改不了那件事。
func authorizeTeamApplication(f teamApplyFacts) error {
	if f.Applicant == nil || strings.TrimSpace(f.Applicant.ID) == "" {
		return Unauthorized("请先登录")
	}
	if f.Applicant.VerifyStatus != model.VerifyApproved {
		return Forbidden("请先完成选手资料审核")
	}
	if f.CurrentTeam != nil {
		return Conflict("你已加入「%s」，请先退出原战队再加入新队", f.CurrentTeam.Name)
	}
	if f.Target == nil {
		return NotFound("战队不存在")
	}
	if !isTeamApproved(f.Target) {
		return Conflict("该战队尚未通过审核")
	}
	// 停用闸门：申请制的主入口。放在「满员」之前 —— 停用是运营按下的、
	// 申请人自己改不了的处置，提示语该先说这一条，而不是让他去凑名额。
	if isTeamSuspended(f.Target) {
		return Conflict("战队已停用，暂不接受入队申请")
	}
	if len(f.Target.Members) >= maxMembersPerTeam {
		return Conflict("「%s」已满员（3 主力 + 1 替补）", f.Target.Name)
	}
	if f.PendingCount > 0 {
		return Conflict("你已经向该战队提交过申请，请等待队长处理")
	}
	return nil
}

// teamReviewFacts 是「能不能处理这条申请」需要的全部事实。
type teamReviewFacts struct {
	Actor       *model.User            // 操作人（队长）
	Team        *model.Team            // 申请所属战队（含 Members）
	Application *model.TeamApplication // 待处理的申请
	Action      string                 // 已归一：approved / rejected
}

// authorizeTeamApplicationReview 判定处理权限：只有本队队长、只能处理 pending。
//
// 「申请必须属于这支战队」这一条单独判，是因为路由是
// PATCH /api/teams/:id/applications/:appId —— 两个 id 都来自客户端，
// 只校验「你是队长」而不校验「这条申请属于你队」，A 队队长就能批掉 B 队的申请。
func authorizeTeamApplicationReview(f teamReviewFacts) error {
	if f.Actor == nil || strings.TrimSpace(f.Actor.ID) == "" {
		return Unauthorized("请先登录")
	}
	if f.Team == nil {
		return NotFound("战队不存在")
	}
	if !isTeamCaptain(f.Team, f.Actor.ID) {
		return Forbidden("仅队长可处理入队申请")
	}
	if f.Application == nil || f.Application.TeamID != f.Team.ID {
		return NotFound("申请不存在")
	}
	if f.Application.Status != teamApplicationPending {
		return Conflict("该申请已处理，不能重复处理")
	}
	if f.Action != teamApplicationApproved && f.Action != teamApplicationRejected {
		return BadRequest("未知处理结果：%s（可选 approve / reject）", f.Action)
	}
	return nil
}

// ---------------------------------------------------------------------------
// 玩家侧：申请 → 我的申请
// ---------------------------------------------------------------------------

// ApplyToTeam 提交入队申请。
//
// 同一 (team, user) 只允许一行（模型上有唯一索引），所以这里走「有就重置、没有就插入」：
// 被拒过的人再申请是正常需求，直接 Create 会撞唯一索引，
// 用户看到的却是「服务器开小差」而不是「申请已重新提交」。
func (s *Service) ApplyToTeam(user *model.User, teamID, message string) (*TeamApplicationView, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	id := strings.TrimSpace(teamID)
	if id == "" {
		return nil, NotFound("战队不存在")
	}
	msg, err := normalizeTeamApplicationMessage(message)
	if err != nil {
		return nil, err
	}

	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("战队不存在")
		}
		return nil, err
	}
	current, err := s.userTeamOf(user.ID)
	if err != nil {
		return nil, err
	}
	var pending int64
	if err := s.DB.Model(&model.TeamApplication{}).
		Where("team_id = ? AND user_id = ? AND status = ?", team.ID, user.ID, teamApplicationPending).
		Count(&pending).Error; err != nil {
		return nil, err
	}
	if err := authorizeTeamApplication(teamApplyFacts{
		Applicant:    user,
		Target:       &team,
		CurrentTeam:  current,
		PendingCount: pending,
	}); err != nil {
		return nil, err
	}

	// 全站待审上限：允许「同时接触几支队」，但不允许把审批队列当公告板刷。
	var pendingTotal int64
	if err := s.DB.Model(&model.TeamApplication{}).
		Where("user_id = ? AND status = ?", user.ID, teamApplicationPending).
		Count(&pendingTotal).Error; err != nil {
		return nil, err
	}
	if pendingTotal >= teamApplicationPendingLimit {
		return nil, Conflict("最多同时向 %d 支战队提交申请，请等其中一条有结果后再试", teamApplicationPendingLimit)
	}

	now := time.Now().UTC()
	saved := &model.TeamApplication{
		ID:        uuid.NewString(),
		TeamID:    team.ID,
		UserID:    user.ID,
		Message:   msg,
		Status:    teamApplicationPending,
		CreatedAt: now,
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var existing model.TeamApplication
		findErr := tx.Where("team_id = ? AND user_id = ?", team.ID, user.ID).First(&existing).Error
		switch {
		case findErr == nil:
			saved.ID = existing.ID
			saved.CreatedAt = now
			return tx.Model(&model.TeamApplication{}).Where("id = ?", existing.ID).Updates(map[string]any{
				"message":    msg,
				"note":       "",
				"status":     teamApplicationPending,
				"handled_at": nil,
				"handled_by": nil,
				"created_at": now,
			}).Error
		case errors.Is(findErr, gorm.ErrRecordNotFound):
			return tx.Create(saved).Error
		default:
			return findErr
		}
	})
	if err != nil {
		if _, ok := err.(*AppError); ok {
			return nil, err
		}
		if isTeamUniqueViolation(err) {
			// 并发下同一个人连点两次：唯一索引兜住，回一句能照做的话而不是 500。
			return nil, Conflict("你已经向该战队提交过申请，请等待队长处理")
		}
		return nil, ErrFromDB(err, "提交入队申请失败")
	}

	// 通知队长有人申请：申请制的价值就在双向可见，队长不该靠刷新页面发现。
	s.notify(team.CaptainID, NotifyTeamApplication, "新的入队申请",
		displayNickname(user)+" 申请加入「"+team.Name+"」", "/teams/"+team.ID)
	return teamApplicationView(saved, user, &team), nil
}

// MyTeamApplications 返回当前用户提交过的入队申请，按时间倒序。
func (s *Service) MyTeamApplications(userID string) ([]*TeamApplicationView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var apps []model.TeamApplication
	if err := s.DB.Preload("User").Preload("Team").
		Where("user_id = ?", userID).
		Order("created_at DESC").
		Limit(teamApplicationListLimit).
		Find(&apps).Error; err != nil {
		return nil, err
	}
	views := make([]*TeamApplicationView, 0, len(apps))
	for i := range apps {
		views = append(views, teamApplicationView(&apps[i], apps[i].User, apps[i].Team))
	}
	return views, nil
}

// TeamApplications 返回某支战队的待审申请（队长视角）。
//
// 只回 pending：已通过 / 已拒绝的记录是留痕用的，队长真正要处理的只有队列里这些；
// 混在一起返回会让队长在「已处理」里反复确认自己是不是漏了谁。
func (s *Service) TeamApplications(actor *model.User, teamID string) ([]*TeamApplicationView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	id := strings.TrimSpace(teamID)
	if id == "" {
		return nil, NotFound("战队不存在")
	}
	var team model.Team
	if err := s.DB.First(&team, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("战队不存在")
		}
		return nil, err
	}
	if !isTeamCaptain(&team, actor.ID) {
		return nil, Forbidden("仅队长可查看入队申请")
	}

	var apps []model.TeamApplication
	if err := s.DB.Preload("User").Preload("Team").
		Where("team_id = ? AND status = ?", team.ID, teamApplicationPending).
		Order("created_at ASC").
		Limit(teamApplicationMaxLimit).
		Find(&apps).Error; err != nil {
		return nil, err
	}
	views := make([]*TeamApplicationView, 0, len(apps))
	for i := range apps {
		views = append(views, teamApplicationView(&apps[i], apps[i].User, apps[i].Team))
	}
	return views, nil
}

// ---------------------------------------------------------------------------
// 队长审批：同意 → 入队（3 主力满则替补），拒绝 → 留痕
// ---------------------------------------------------------------------------

// ReviewTeamApplication 队长处理一条入队申请。
//
// 同意是一笔事务，里面做四件事，任何一步失败全部回滚：
//  1. 锁申请行并复核状态（队长连点 / 后台与队长同时处理，只允许一条生效）；
//  2. 复核申请人没有被别队收走（申请提交到同意之间可能隔了几小时）；
//  3. 锁战队行、重数名额，按主力位分配角色并插入 team_members；
//  4. 把这条申请标成 approved，并把此人其它队的待审申请一并作废。
//
// 第 4 步的作废不能省：留着别的队一条 pending，那边队长点「同意」时会撞
// 一人一队，而申请人自己也没法撤回 —— 只能由运营手工清数据。
func (s *Service) ReviewTeamApplication(actor *model.User, applicationID, action, note string) (*TeamApplicationView, error) {
	next, err := normalizeTeamApplicationAction(action)
	if err != nil {
		return nil, err
	}
	reviewNote, err := normalizeTeamApplicationNote(note)
	if err != nil {
		return nil, err
	}
	id := strings.TrimSpace(applicationID)
	if id == "" {
		return nil, BadRequest("缺少申请编号")
	}
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}

	var app model.TeamApplication
	if err := s.DB.First(&app, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("申请不存在")
		}
		return nil, err
	}
	var team model.Team
	if err := s.DB.Preload("Members").First(&team, "id = ?", app.TeamID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("战队不存在")
		}
		return nil, err
	}
	if err := authorizeTeamApplicationReview(teamReviewFacts{
		Actor:       actor,
		Team:        &team,
		Application: &app,
		Action:      next,
	}); err != nil {
		return nil, err
	}

	var applicant model.User
	if err := s.DB.First(&applicant, "id = ?", app.UserID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("申请人不存在")
		}
		return nil, err
	}
	// 队友是「已审核选手」这件事在申请时校验过一次，但审批可能隔了几天：
	// 审核被撤销后仍然同意入队，会让一支队伍里混进未核对 EA ID 的人。
	if next == teamApplicationApproved && applicant.VerifyStatus != model.VerifyApproved {
		return nil, Conflict("该选手的赛事资料审核已失效，请让他重新提交后再同意")
	}
	// 停用闸门（只拦「通过」路径）：通过 = 把人写进 team_members，是与申请同级的
	// 对外入队口子；而拒绝/驳回不拦 —— 停用中的队也要能清审批队列，
	// 否则待审申请会把队列越积越多，恢复后一次性涌进来。
	if next == teamApplicationApproved && isTeamSuspended(&team) {
		return nil, Conflict("战队已停用，暂停通过入队申请（驳回不受限）")
	}

	now := time.Now().UTC()
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var locked model.TeamApplication
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&locked, "id = ?", app.ID).Error; err != nil {
			return NotFound("申请不存在")
		}
		if locked.Status != teamApplicationPending {
			return Conflict("该申请已处理，不能重复处理")
		}

		if next == teamApplicationRejected {
			return tx.Model(&model.TeamApplication{}).Where("id = ?", locked.ID).
				Updates(map[string]any{
					"status":     teamApplicationRejected,
					"note":       reviewNote,
					"handled_at": now,
					"handled_by": actor.ID,
				}).Error
		}

		var joined int64
		if err := tx.Model(&model.TeamMember{}).Where("user_id = ?", locked.UserID).Count(&joined).Error; err != nil {
			return err
		}
		if joined > 0 {
			return Conflict("该玩家已加入其它战队，无法再同意")
		}
		var lockedTeam model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&lockedTeam, "id = ?", locked.TeamID).Error; err != nil {
			return NotFound("战队不存在")
		}
		var members []model.TeamMember
		if err := tx.Where("team_id = ?", lockedTeam.ID).Find(&members).Error; err != nil {
			return err
		}
		if len(members) >= maxMembersPerTeam {
			return Conflict("「%s」已满员（3 主力 + 1 替补）", lockedTeam.Name)
		}
		if err := tx.Create(&model.TeamMember{
			ID:       uuid.NewString(),
			TeamID:   lockedTeam.ID,
			UserID:   locked.UserID,
			Role:     memberRoleForJoin(members),
			JoinedAt: now,
		}).Error; err != nil {
			return err
		}
		if err := tx.Model(&model.TeamApplication{}).Where("id = ?", locked.ID).
			Updates(map[string]any{
				"status":     teamApplicationApproved,
				"note":       reviewNote,
				"handled_at": now,
				"handled_by": actor.ID,
			}).Error; err != nil {
			return err
		}
		return tx.Model(&model.TeamApplication{}).
			Where("user_id = ? AND status = ? AND id <> ?", locked.UserID, teamApplicationPending, locked.ID).
			Updates(map[string]any{
				"status":     teamApplicationRejected,
				"note":       "已加入其它战队，申请自动作废",
				"handled_at": now,
				"handled_by": actor.ID,
			}).Error
	})
	if err != nil {
		if _, ok := err.(*AppError); ok {
			return nil, err
		}
		return nil, ErrFromDB(err, "处理入队申请失败")
	}

	// 结果通知：申请人一定要知道结果，否则他只会看到申请列表永远停在 pending。
	// 拒绝理由同时落在申请行的 Note 上，玩家也能在「我的申请」里回看。
	switch next {
	case teamApplicationApproved:
		s.notify(applicant.ID, NotifyTeamApplication, "入队申请已通过",
			"你加入「"+team.Name+"」的申请已通过，战队页已经能看到你。", "/teams/"+team.ID)
		s.notify(team.CaptainID, NotifyTeamApplication, "新队员已入队",
			displayNickname(&applicant)+" 已加入「"+team.Name+"」", "/teams/"+team.ID)
	default:
		reason := reviewNote
		if reason == "" {
			reason = "队长未填写理由"
		}
		s.notify(applicant.ID, NotifyTeamApplication, "入队申请未通过",
			"「"+team.Name+"」拒绝了你的入队申请："+reason, "/teams")
	}

	updated := app
	updated.Status = next
	updated.Note = reviewNote
	updated.HandledAt = &now
	updated.HandledBy = actor.ID
	return teamApplicationView(&updated, &applicant, &team), nil
}

// ---------------------------------------------------------------------------
// 后台：申请全量视角 + 战队 CRUD
// ---------------------------------------------------------------------------

// AdminTeamApplications 按状态列出全站入队申请；status 为空或 all 时返回全部。
// 与 AdminTournamentApplications 一样，staff 门槛由路由层 adminOnly 保证。
func (s *Service) AdminTeamApplications(status string, limit int) ([]*TeamApplicationView, error) {
	filter, hasFilter, err := teamApplicationStatusFilter(status)
	if err != nil {
		return nil, err
	}
	query := s.DB.Model(&model.TeamApplication{}).Preload("User").Preload("Team")
	if hasFilter {
		query = query.Where("status = ?", filter)
	}
	var apps []model.TeamApplication
	if err := query.Order("created_at DESC").
		Limit(normalizeAdminLimit(limit)).
		Find(&apps).Error; err != nil {
		return nil, err
	}
	views := make([]*TeamApplicationView, 0, len(apps))
	for i := range apps {
		views = append(views, teamApplicationView(&apps[i], apps[i].User, apps[i].Team))
	}
	return views, nil
}

// AdminTeamCreateInput 是 POST /api/admin/teams 的入参：staff 代建战队。
//
// 为什么要有「代建」：线下报名表收上来的队伍通常只有队长 EA ID，
// 让运营手动登录队长账号去建队既不现实也不安全。代建出来的队直接 approved，
// 因为它的队名缩写已经由运营核对过了。
type AdminTeamCreateInput struct {
	CaptainID   string `json:"captainId"`
	Name        string `json:"name"`
	Tag         string `json:"tag"`
	LogoURL     string `json:"logoUrl"`
	Description string `json:"description"`
}

// AdminTeamPatch 是 PATCH /api/admin/teams/:id 的入参。
//
// 全字段指针是 PATCH 语义的硬要求：值语义分不清「没传」与「传了空串」，
// 而运营经常要做的正是「把驳回理由清空」「把队徽清掉」。
type AdminTeamPatch struct {
	Name         *string `json:"name"`
	Tag          *string `json:"tag"`
	LogoURL      *string `json:"logoUrl"`
	Description  *string `json:"description"`
	VerifyStatus *string `json:"verifyStatus"`
	VerifyNote   *string `json:"verifyNote"`
}

// CreateTeamByAdmin 由 staff 代建一支战队，队长必须是存在且没队的账号。
//
// 与 CreateTeam 的区别有三处，都是「审核已经由运营完成」带来的：
//  1. 不要求队长是 approved（运营在现场已经核对过真人）；
//  2. 初始状态直接 approved，并记下 verified_by / verified_at；
//  3. 允许指定队长，而不是把创建者自己当队长。
func (s *Service) CreateTeamByAdmin(actor *model.User, in AdminTeamCreateInput) (*TeamView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	captainID := strings.TrimSpace(in.CaptainID)
	if captainID == "" {
		return nil, BadRequest("请选择队长账号")
	}
	name, err := normalizeTeamName(in.Name)
	if err != nil {
		return nil, err
	}
	tag, err := normalizeTeamTag(in.Tag)
	if err != nil {
		return nil, err
	}
	logo, err := normalizeTeamLogoURL(in.LogoURL)
	if err != nil {
		return nil, err
	}
	description, err := normalizeTeamDescription(in.Description)
	if err != nil {
		return nil, err
	}

	var captain model.User
	if err := s.DB.First(&captain, "id = ?", captainID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("队长账号不存在")
		}
		return nil, err
	}
	// 一人一队：代建出来的队伍如果让一个已有队的人当队长，等于绕开了这条硬口径。
	if current, err := s.userTeamOf(captain.ID); err != nil {
		return nil, err
	} else if current != nil {
		return nil, Conflict("该玩家已在「%s」战队中，请先让他退出", current.Name)
	}

	var count int64
	if err := s.DB.Model(&model.Team{}).Where("LOWER(name) = ?", strings.ToLower(name)).Count(&count).Error; err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, Conflict("战队名称已被占用")
	}

	now := time.Now().UTC()
	team := &model.Team{
		ID:           uuid.NewString(),
		Name:         name,
		Tag:          tag,
		LogoURL:      logo,
		Description:  description,
		CaptainID:    captain.ID,
		VerifyStatus: model.VerifyApproved,
		VerifiedAt:   &now,
		VerifiedBy:   actor.ID,
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		code, err := s.generateInviteCode(tx)
		if err != nil {
			return err
		}
		team.InviteCode = code
		if err := tx.Create(team).Error; err != nil {
			return err
		}
		return tx.Create(&model.TeamMember{
			ID:       uuid.NewString(),
			TeamID:   team.ID,
			UserID:   captain.ID,
			Role:     model.MemberCaptain,
			JoinedAt: now,
		}).Error
	})
	if err != nil {
		if isTeamUniqueViolation(err) {
			return nil, Conflict("战队名称或标签已被占用")
		}
		return nil, ErrFromDB(err, "代建战队失败")
	}
	s.notify(captain.ID, NotifyTeamVerify, "战队已创建",
		"赛事组已为你创建「"+team.Name+"」，你现在是队长，可以邀请队员并报名参赛。", "/teams/"+team.ID)
	return s.TeamDetail(team.ID, actor.ID)
}

// adminTeamPatchColumns 把后台 patch 折叠成「真正要写的列」（纯函数，可脱库断言）。
//
// 与 teamUpdateColumns 的区别：多了 verifyStatus / verifyNote 两个审核字段，
// 而且审核结论一旦变化就要顺带写 verified_at / verified_by 或把它们清空 ——
// 留着旧的 verified_at 会让前端把一支被驳回的队显示成「已认证」。
//
// 第二个返回值表示「审核结论是否变化」，调用方据此决定要不要给队长发通知。
func adminTeamPatchColumns(team *model.Team, patch AdminTeamPatch, actorID string, now time.Time) (map[string]any, bool, error) {
	if team == nil {
		return nil, false, NotFound("战队不存在")
	}
	columns := make(map[string]any, 8)
	verifyChanged := false

	if patch.Name != nil {
		name, err := normalizeTeamName(*patch.Name)
		if err != nil {
			return nil, false, err
		}
		if name != team.Name {
			columns["name"] = name
		}
	}
	if patch.Tag != nil {
		tag, err := normalizeTeamTag(*patch.Tag)
		if err != nil {
			return nil, false, err
		}
		if tag != team.Tag {
			columns["tag"] = tag
		}
	}
	if patch.LogoURL != nil {
		logo, err := normalizeTeamLogoURL(*patch.LogoURL)
		if err != nil {
			return nil, false, err
		}
		if logo != team.LogoURL {
			columns["logo_url"] = logo
		}
	}
	if patch.Description != nil {
		description, err := normalizeTeamDescription(*patch.Description)
		if err != nil {
			return nil, false, err
		}
		if description != team.Description {
			columns["description"] = description
		}
	}
	if patch.VerifyNote != nil {
		note := strings.TrimSpace(*patch.VerifyNote)
		if len([]rune(note)) > teamVerifyNoteMax {
			return nil, false, BadRequest("审核备注最多 %d 字", teamVerifyNoteMax)
		}
		if note != team.VerifyNote {
			columns["verify_note"] = note
		}
	}
	if patch.VerifyStatus != nil {
		status, err := normalizeTeamVerifyStatus(*patch.VerifyStatus)
		if err != nil {
			return nil, false, err
		}
		if status != team.VerifyStatus {
			columns["verify_status"] = status
			verifyChanged = true
			if status == model.VerifyApproved {
				columns["verified_at"] = now
				columns["verified_by"] = actorID
			} else {
				columns["verified_at"] = nil
				columns["verified_by"] = nil
			}
		}
	}
	if len(columns) == 0 {
		return nil, false, nil
	}
	return columns, verifyChanged, nil
}

// UpdateTeamByAdmin 后台修改战队资料 / 审核结论。
//
// 与 UpdateTeam（队长改资料）共用同一套字段校验，但权限来源不同：
// 队长只认 captain_id，后台认 staff。审核结论变化时给队长发一条通知，
// 否则队长只会发现「报名按钮忽然能点了」，不知道是审核通过了还是被改了规则。
func (s *Service) UpdateTeamByAdmin(actor *model.User, teamID string, patch AdminTeamPatch) (*TeamView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(teamID)
	if id == "" {
		return nil, NotFound("战队不存在")
	}
	var team model.Team
	if err := s.DB.First(&team, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("战队不存在")
		}
		return nil, err
	}
	now := time.Now().UTC()
	columns, verifyChanged, err := adminTeamPatchColumns(&team, patch, actor.ID, now)
	if err != nil {
		return nil, err
	}
	if len(columns) == 0 {
		return s.TeamDetail(team.ID, actor.ID)
	}

	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var locked model.Team
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&locked, "id = ?", team.ID).Error; err != nil {
			return NotFound("战队不存在")
		}
		// 锁内重算：进事务前可能有另一个运营刚改过同一个字段，也可能刚有人抢走了这个名字。
		columns, _, err := adminTeamPatchColumns(&locked, patch, actor.ID, now)
		if err != nil {
			return err
		}
		if len(columns) == 0 {
			return nil
		}
		if name, ok := columns["name"].(string); ok {
			taken, err := teamNameTaken(tx, name, locked.ID)
			if err != nil {
				return err
			}
			if taken {
				return Conflict("战队名称已被占用")
			}
		}
		if tag, ok := columns["tag"].(string); ok {
			taken, err := teamTagTaken(tx, tag, locked.ID)
			if err != nil {
				return err
			}
			if taken {
				return Conflict("战队标签已被占用")
			}
		}
		return tx.Model(&model.Team{}).Where("id = ?", locked.ID).Updates(columns).Error
	})
	if err != nil {
		if _, ok := err.(*AppError); ok {
			return nil, err
		}
		if isTeamUniqueViolation(err) {
			return nil, Conflict("战队名称或标签已被占用")
		}
		return nil, ErrFromDB(err, "更新战队失败")
	}

	if verifyChanged {
		var fresh model.Team
		if err := s.DB.First(&fresh, "id = ?", team.ID).Error; err == nil {
			s.notifyTeamVerify(&fresh)
		}
	}
	return s.TeamDetail(team.ID, actor.ID)
}

// notifyTeamVerify 把审核结论写给战队队长。
//
// 只写队长而不是全队：审核结论是可操作的（补齐资料 / 重新提交），
// 队长才是那个要动手的人；全队挨个收通知只会变成骚扰。
func (s *Service) notifyTeamVerify(team *model.Team) {
	if team == nil {
		return
	}
	switch team.VerifyStatus {
	case model.VerifyApproved:
		s.notify(team.CaptainID, NotifyTeamVerify, "战队审核已通过",
			"「"+team.Name+"」已通过赛事组审核，现在可以报名参赛了。", "/teams/"+team.ID)
	case model.VerifyRejected:
		reason := strings.TrimSpace(team.VerifyNote)
		if reason == "" {
			reason = "赛事组未填写理由"
		}
		s.notify(team.CaptainID, NotifyTeamVerify, "战队审核未通过",
			"「"+team.Name+"」未通过审核："+reason, "/teams/"+team.ID)
	case model.VerifyPending:
		s.notify(team.CaptainID, NotifyTeamVerify, "战队资料待审核",
			"「"+team.Name+"」的资料已重新进入待审核队列，通过后才能报名。", "/teams/"+team.ID)
	}
}

// DeleteTeamByAdmin 硬删一支战队，并清掉所有指向它的关系行。
//
// 顺序固定为「先子表后主表」：这些外键在 model 里没挂级联删除
// （models.go 不归本文件所有），漏删任何一张都会在 DELETE teams 时
// 被数据库以 23503 外键冲突顶回来，运营看到的只是「服务器开小差」。
// 报名与成绩一并删除 —— 战队解散后它们失去了归属主体，留着只会让积分榜算出幽灵队。
func (s *Service) DeleteTeamByAdmin(actor *model.User, teamID string) error {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return err
	}
	id := strings.TrimSpace(teamID)
	if id == "" {
		return NotFound("战队不存在")
	}
	var team model.Team
	if err := s.DB.First(&team, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("战队不存在")
		}
		return err
	}

	err := s.DB.Transaction(func(tx *gorm.DB) error {
		cleanups := []struct {
			label string
			model any
			where string
			args  []any
		}{
			// 成员与申请：只以 team_id 关联，直接删。
			{"战队成员", &model.TeamMember{}, "team_id = ?", []any{team.ID}},
			{"入队申请", &model.TeamApplication{}, "team_id = ?", []any{team.ID}},
			// 转会报价同时挂了「从哪来」和「到哪去」两列，两个方向都要清。
			{"转会报价", &model.TransferOffer{}, "from_team_id = ? OR to_team_id = ?", []any{team.ID, team.ID}},
			{"转会记录", &model.Transfer{}, "from_team_id = ? OR to_team_id = ?", []any{team.ID, team.ID}},
			{"赛事报名", &model.Registration{}, "team_id = ?", []any{team.ID}},
			{"跳点选择", &model.DropPick{}, "team_id = ?", []any{team.ID}},
			{"单局成绩", &model.MatchResult{}, "team_id = ?", []any{team.ID}},
		}
		for _, item := range cleanups {
			if err := tx.Where(item.where, item.args...).Delete(item.model).Error; err != nil {
				return E(500, "internal", "清理%s失败：%v", item.label, err)
			}
		}
		return tx.Where("id = ?", team.ID).Delete(&model.Team{}).Error
	})
	if err != nil {
		return ErrFromDB(err, "删除战队失败")
	}
	// 战队没了，队长要能收到一句准信，否则他的战队页只是安静地变空。
	s.notify(team.CaptainID, NotifyTeamVerify, "战队已解散",
		"「"+team.Name+"」已被赛事组解散，相关报名与成绩一并清除。", "/teams")
	return nil
}

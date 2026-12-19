package service

import (
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 社区办赛申请（TournamentApplication）的业务用例：
//   POST   /api/tournament-applications     玩家提交申请
//   GET    /api/me/tournament-applications  我看自己的申请
//   GET    /api/admin/tournament-applications?status=  后台待审列表
//   PATCH  /api/admin/tournament-applications/:id      通过 / 拒绝（通过自动落地 draft 赛事）

const (
	applicationTitleMax        = 120
	applicationTitleMin        = 4
	applicationDescMax         = 2000
	applicationContactMax      = 160
	applicationNoteMax         = 500
	applicationMaxTeamsMin     = 2
	applicationMaxTeamsMax     = 20
	applicationMaxTeamsDefault = 20
	applicationPendingLimit    = 3                // 每人同时最多挂 3 条待审申请，防刷
	applicationLeadTime        = 10 * time.Minute // 计划时间至少比现在晚 10 分钟
	applicationMineLimit       = 50
	applicationDefaultMatches  = 6
	applicationMatchPointGate  = 50
)

// NotifyApplicationReview 是办赛申请审核结果的站内通知类型。
const NotifyApplicationReview = "application_review"

// ApplicationInput 是 POST /api/tournament-applications 的请求体。
type ApplicationInput struct {
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Format      string    `json:"format"`
	MaxTeams    int       `json:"maxTeams"`
	ScheduledAt time.Time `json:"scheduledAt"`
	Contact     string    `json:"contact"`
	// Mode 决定默认队伍上限与每队人数；空值回落大逃杀。
	Mode string `json:"mode"`
	// Map 是选定的地图（波 P10）：模式白名单里的 id，空串 = 没选。
	Map string `json:"map"`
}

// CreateTournamentApplication 玩家提交一条办赛申请，状态固定为 pending。
func (s *Service) CreateTournamentApplication(user *model.User, in ApplicationInput) (*model.TournamentApplication, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	// 波 P9：办赛申请只对队长及以上开放——角色矩阵的 tournaments.create
	// （admin / maintainer / organizer 都持有）或身份带出的队长键；
	// 普通玩家在这把闸前面被拦，前端按钮同步隐藏。
	perms := s.PermissionsForUser(user)
	if !perms[PermTournamentsCreate] && !perms[PermCaptainTournamentsCreate] {
		return nil, Forbidden("办赛申请只对战队队长及以上开放，需开通找维护员在权限矩阵里勾")
	}
	title, err := normalizeApplicationTitle(in.Title)
	if err != nil {
		return nil, err
	}
	description, err := normalizeHallText(in.Description, applicationDescMax, "办赛说明", true)
	if err != nil {
		return nil, err
	}
	format, err := normalizeApplicationFormat(in.Format)
	if err != nil {
		return nil, err
	}
	mode, err := normalizeTournamentMode(in.Mode)
	if err != nil {
		return nil, err
	}
	// 上限缺省跟随模式（20/4/2），显式值还要过模式闸门：竞技场最多 2 队、娱乐最多 4 队。
	maxTeams, err := normalizeTournamentMaxTeams(in.MaxTeams, mode)
	if err != nil {
		return nil, err
	}
	scheduledAt, err := normalizeApplicationScheduledAt(in.ScheduledAt)
	if err != nil {
		return nil, err
	}
	contact, err := normalizeHallText(in.Contact, applicationContactMax, "联系方式", true)
	if err != nil {
		return nil, err
	}
	mapID, err := normalizeTournamentMap(mode, in.Map)
	if err != nil {
		return nil, err
	}

	// 待审申请数量上限：避免同一个人把审批队列灌满。
	var pending int64
	if err := s.DB.Model(&model.TournamentApplication{}).
		Where("applicant_id = ? AND status = ?", user.ID, model.ApplicationPending).
		Count(&pending).Error; err != nil {
		return nil, err
	}
	if pending >= applicationPendingLimit {
		return nil, Conflict("最多同时保留 %d 条待审申请，请等当前申请有审核结果后再提交", applicationPendingLimit)
	}

	entry := &model.TournamentApplication{
		ID:          uuid.NewString(),
		ApplicantID: user.ID,
		Title:       title,
		Description: description,
		Format:      format,
		Mode:        mode,
		Map:         mapID,
		MaxTeams:    maxTeams,
		ScheduledAt: scheduledAt,
		Contact:     contact,
		Status:      model.ApplicationPending,
	}
	if err := s.DB.Create(entry).Error; err != nil {
		return nil, ErrFromDB(err, "提交办赛申请失败")
	}
	return entry, nil
}

// MyTournamentApplications 返回当前用户自己的办赛申请，按提交时间倒序。
func (s *Service) MyTournamentApplications(userID string) ([]model.TournamentApplication, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	items := make([]model.TournamentApplication, 0, 8)
	if err := s.DB.Where("applicant_id = ?", userID).
		Order("created_at DESC").
		Limit(applicationMineLimit).
		Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// AdminTournamentApplications 后台按状态列出申请；status 为空或 all 时返回全部。
func (s *Service) AdminTournamentApplications(status string, limit int) ([]model.TournamentApplication, error) {
	filter, hasFilter, err := applicationStatusFilter(status)
	if err != nil {
		return nil, err
	}
	query := s.DB.Model(&model.TournamentApplication{})
	if hasFilter {
		query = query.Where("status = ?", filter)
	}
	items := make([]model.TournamentApplication, 0, 16)
	if err := query.Order("created_at DESC").
		Limit(normalizeAdminLimit(limit)).
		Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// ReviewTournamentApplication 管理员审核一条申请。
//   - approved：自动创建一场 draft 赛事（slug 自动、title、format、maxTeams、startsAt、status=draft），
//     返回第二返回值 tournamentID；同一申请重复通过只回已有草稿，不会造第二场。
//   - rejected：只改状态与备注。
func (s *Service) ReviewTournamentApplication(actor *model.User, applicationID, status, reviewNote string) (*model.TournamentApplication, string, error) {
	if actor == nil {
		return nil, "", Unauthorized("请先登录")
	}
	// 细分键闸门（体检修补）：applications.review——通过申请等于建一场
	// draft 赛事，是整条审核链最重的一笔；此前零键判定，任何过了枚举守卫的
	// staff 都能审。内置 admin / maintainer 默认有键，自建 staff 跟 base 默认，
	// 个人覆盖可单独开。
	if err := s.RequirePermissionForUser(actor, PermApplicationsReview); err != nil {
		return nil, "", err
	}
	id := strings.TrimSpace(applicationID)
	if id == "" {
		return nil, "", BadRequest("缺少申请编号")
	}
	next, err := normalizeApplicationReviewResult(status)
	if err != nil {
		return nil, "", err
	}
	note, err := normalizeHallText(reviewNote, applicationNoteMax, "审核备注", false)
	if err != nil {
		return nil, "", err
	}

	var app model.TournamentApplication
	if err := s.DB.First(&app, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, "", NotFound("办赛申请不存在")
		}
		return nil, "", err
	}

	tournamentID := ""
	if next == model.ApplicationApproved {
		tournamentID, err = s.ensureApplicationTournament(&app)
		if err != nil {
			return nil, "", err
		}
	}

	if err := s.DB.Model(&model.TournamentApplication{}).Where("id = ?", app.ID).
		Updates(map[string]any{"status": next, "review_note": note}).Error; err != nil {
		return nil, "", ErrFromDB(err, "更新办赛申请失败")
	}
	app.Status = next
	app.ReviewNote = note
	app.UpdatedAt = time.Now().UTC()

	// 审批结果写一条站内通知：静默失败，不影响审批本身。
	switch next {
	case model.ApplicationApproved:
		s.notify(app.ApplicantID, NotifyApplicationReview, "办赛申请已通过",
			fmt.Sprintf("「%s」已通过审核，赛事草稿已建好，补齐房间码与局数后即可开放报名。", app.Title),
			"/tournaments")
	default:
		reason := note
		if reason == "" {
			reason = "管理员未填写驳回理由"
		}
		s.notify(app.ApplicantID, NotifyApplicationReview, "办赛申请未通过",
			fmt.Sprintf("「%s」未通过审核：%s", app.Title, reason), "/tournaments")
	}
	return &app, tournamentID, nil
}

// ensureApplicationTournament 保证一条已通过的申请只会对应一场赛事草稿。
// 通过 (created_by, title, starts_at) 反查历史草稿，避免重复审批造出重复赛事。
func (s *Service) ensureApplicationTournament(app *model.TournamentApplication) (string, error) {
	var existing model.Tournament
	err := s.DB.Where("created_by = ? AND title = ? AND starts_at = ?",
		app.ApplicantID, app.Title, app.ScheduledAt).First(&existing).Error
	switch {
	case err == nil:
		return existing.ID, nil
	case !errors.Is(err, gorm.ErrRecordNotFound):
		return "", err
	}
	created, err := s.createDraftTournamentForApplication(app)
	if err != nil {
		return "", err
	}
	return created.ID, nil
}

// createDraftTournamentForApplication 把申请内容落成一场 draft 赛事。
func (s *Service) createDraftTournamentForApplication(app *model.TournamentApplication) (*model.Tournament, error) {
	startsAt := app.ScheduledAt.UTC()
	if startsAt.IsZero() {
		startsAt = time.Now().UTC().Add(24 * time.Hour)
	}
	format := app.Format
	if format != model.FormatPoints && format != model.FormatMatchPoint {
		format = model.FormatPoints
	}
	threshold := 0
	if format == model.FormatMatchPoint {
		threshold = applicationMatchPointGate
	}
	// 来源由「申请通过」这条路径固定为 community；模式取申请里的值（历史数据可能是空串）。
	// 上限再按模式复核一次：老申请可能存着与模式不兼容的值（如 arena 20 队），
	// 落库前统一回落该模式默认值，避免草稿一建出来就是超编状态。
	mode := app.Mode
	if !mode.Valid() {
		mode = model.ModeBattleRoyale
	}
	maxTeams, resolveErr := normalizeTournamentMaxTeams(app.MaxTeams, mode)
	if resolveErr != nil {
		maxTeams = mode.DefaultMaxTeams()
	}

	// 波 P10：娱乐与竞技场的赛制固定 1 场（爸爸口径），大逃杀才吃 6 场默认值。
	totalMatches := applicationDefaultMatches
	if mode == model.ModeCasual || mode == model.ModeArena {
		totalMatches = 1
	}

	tournament := &model.Tournament{
		ID:                  uuid.NewString(),
		Slug:                s.uniqueSlug(app.Title),
		Title:               app.Title,
		Description:         app.Description,
		StartsAt:            startsAt,
		CheckinOpensAt:      registrationCloseTime(startsAt), // 旧列名：现在存报名截止时间
		CheckinClosesAt:     startsAt.Add(-roomCodeLead),     // 旧列名：现在存房间码解锁时间
		MaxTeams:            maxTeams,
		Kind:                model.KindCommunity,
		Mode:                mode,
		TeamSize:            mode.TeamSize(),
		Format:              format,
		MatchPointThreshold: threshold,
		TotalMatches:        totalMatches,
		DropMap:             defaultDropMap,
		Map:                 app.Map,
		Status:              model.TStatusDraft,
		CreatedBy:           app.ApplicantID,
	}
	if err := s.DB.Create(tournament).Error; err != nil {
		return nil, ErrFromDB(err, "创建赛事草稿失败")
	}
	return tournament, nil
}

// normalizeApplicationTitle 校验申请标题：4-120 个字符。
func normalizeApplicationTitle(raw string) (string, error) {
	value, err := normalizeHallText(raw, applicationTitleMax, "赛事标题", true)
	if err != nil {
		return "", err
	}
	if utf8.RuneCountInString(value) < applicationTitleMin {
		return "", BadRequest("赛事标题需为 %d-%d 个字符", applicationTitleMin, applicationTitleMax)
	}
	return value, nil
}

// normalizeApplicationFormat 赛制只允许 points / match_point，空值回落 points。
func normalizeApplicationFormat(raw string) (model.Format, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return model.FormatPoints, nil
	}
	switch model.Format(value) {
	case model.FormatPoints, model.FormatMatchPoint:
		return model.Format(value), nil
	default:
		return "", BadRequest("未知赛制：%s（可选 points / match_point）", raw)
	}
}

// normalizeApplicationMaxTeams 是历史口径的队伍上限校验：空值默认 20，合法区间 2-20。
//
// 新流程（CreateTournamentApplication）已改用模式感知的 normalizeTournamentMaxTeams；
// 保留这个包装是为了不动既有单测与外部语义，等价于「大逃杀模式的默认值」。
func normalizeApplicationMaxTeams(value int) (int, error) {
	return normalizeTournamentMaxTeams(value, model.ModeBattleRoyale)
}

// normalizeApplicationScheduledAt 计划开赛时间必须比现在晚至少 10 分钟，统一存 UTC。
func normalizeApplicationScheduledAt(at time.Time) (time.Time, error) {
	utc := at.UTC()
	if utc.IsZero() {
		return time.Time{}, BadRequest("请选择计划开赛时间")
	}
	if utc.Before(time.Now().UTC().Add(applicationLeadTime)) {
		return time.Time{}, BadRequest("计划开赛时间至少需在 %d 分钟之后", int(applicationLeadTime.Minutes()))
	}
	return utc, nil
}

// normalizeApplicationReviewResult 审核结果只接受 approved / rejected。
func normalizeApplicationReviewResult(raw string) (model.ApplicationStatus, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch model.ApplicationStatus(value) {
	case model.ApplicationApproved, model.ApplicationRejected:
		return model.ApplicationStatus(value), nil
	case "":
		return "", BadRequest("请指定审核结果（approved / rejected）")
	default:
		return "", BadRequest("未知审核结果：%s（可选 approved / rejected）", raw)
	}
}

// applicationStatusFilter 解析后台列表的状态过滤：空或 all 表示不筛选。
func applicationStatusFilter(raw string) (model.ApplicationStatus, bool, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" || value == "all" {
		return "", false, nil
	}
	status := model.ApplicationStatus(value)
	if !status.Valid() {
		return "", false, BadRequest("未知审核状态：%s（可选 all / pending / approved / rejected）", raw)
	}
	return status, true, nil
}

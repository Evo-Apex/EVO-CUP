package service

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「判罚申诉」这条链路：
//
//	CreateAppeal      —— POST /api/penalties/:id/appeals：被判罚本人 / 战队队长提交申诉
//	MyAppeals         —— GET  /api/me/appeals：我提交过的申诉
//	AdminAppeals      —— GET  /api/admin/appeals：后台申诉队列（带申请人 / 判罚类型 / 赛事 / 战队）
//	AdminReviewAppeal —— PATCH /api/admin/appeals/:id：通过 / 驳回
//
// 为什么申诉要单独一张表，而不是在 penalties 上加两个字段：
// 一条判罚可能被不同的人申诉多次（本人先申诉、队长再补充、驳回后重新提交），
// 而判罚本身是只增不改的事实记录；把申诉挂在判罚上会覆盖掉上一次的申请人，
// 「谁在什么时候为什么申诉」这条线就断了。Appeal 只增不改，处理结果用 status 记录。
//
// 为什么通过申诉时要显式撤销判罚（而不是直接删掉 Appeal 里的判罚）：
// 判罚是发生过的事实，撤销是后来发生的另一件事，两者都要留痕 —— 见 AdminRevokePenalty。
// 申诉通过只撤销「判罚记录」本身，不会自动回滚已经生效的置零 / 移出报名 / 禁言；
// 那些是另一项需要管理员显式执行的补救动作，不能靠一次申诉审核顺手改掉比赛数据。

const (
	// appealReasonMax / appealEvidenceMax 与 model.Appeal 的列宽（size:300 / size:512）对齐。
	// 先在服务层按字符数拦下，比让 Postgres 在写入时把整条事务顶回来更清楚。
	appealReasonMax   = 300
	appealEvidenceMax = 512
	// appealNoteMax 是处理备注的长度上限。
	//
	// model.Appeal 没有 note 列（模型由 lead 定稿），备注无法落在申诉行上；
	// 这里的上限只约束「通知正文 + 审计详情」里能带多少字，避免一条备注把审计撑爆。
	appealNoteMax = 200

	// 后台申诉队列分页口径，与其它后台列表一致（默认 50 / 上限 200）。
	appealListLimitDefault = 50
	appealListLimitMax     = 200
	// appealMyLimit 是「我的申诉」一次返回的上限。
	// 个人申诉不会有几百条，但也不能让一条没有分页的 GET 无限拉下去。
	appealMyLimit = 100

	// 申诉处理结果的两种通知类型。
	// 就近定义在本文件而不是 notification.go：那个文件属于通知模块，
	// 这两个类型只被申诉审核写入（与 notifyRegistrationDeleted 同一约定）。
	notifyAppealApproved = "appeal_approved"
	notifyAppealRejected = "appeal_rejected"
)

// AppealUserBrief 是申诉里展示的申请人（队列 / 我的申诉共用）。
type AppealUserBrief struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Nickname string `json:"nickname,omitempty"`
}

// AppealPenaltyBrief 是申诉关联的判罚摘要：类型、赛事、战队与原始原因。
//
// 为什么把 typeLabel 一起下发：前端表格直接渲染中文，不必再维护一份
// disqualify → 取消资格的映射（与 PenaltyView 共用 service.penaltyTypeLabel）。
type AppealPenaltyBrief struct {
	ID              string            `json:"id"`
	Type            model.PenaltyType `json:"type"`
	TypeLabel       string            `json:"typeLabel,omitempty"`
	TournamentTitle string            `json:"tournamentTitle,omitempty"`
	TeamName        string            `json:"teamName,omitempty"`
	Reason          string            `json:"reason,omitempty"`
}

// AppealView 是申诉在接口上的统一投影（与前端 lib/types.ts 的 AppealView 对齐）。
type AppealView struct {
	ID          string             `json:"id"`
	PenaltyID   string             `json:"penaltyId"`
	UserID      string             `json:"userId"`
	TeamID      string             `json:"teamId,omitempty"`
	Reason      string             `json:"reason"`
	EvidenceURL string             `json:"evidenceUrl,omitempty"`
	Status      model.AppealStatus `json:"status"`
	HandledAt   *time.Time         `json:"handledAt,omitempty"`
	CreatedAt   time.Time          `json:"createdAt"`

	User    *AppealUserBrief    `json:"user,omitempty"`
	Penalty *AppealPenaltyBrief `json:"penalty,omitempty"`
}

// AppealFilter 是后台申诉队列的过滤条件；空值统一表示「不过滤」。
type AppealFilter struct {
	Status string
	Limit  int
	Offset int
}

// normalizeAppealReason 校验申诉理由：必填，最多 appealReasonMax 个字符。
func normalizeAppealReason(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", BadRequest("请填写申诉理由")
	}
	if len([]rune(value)) > appealReasonMax {
		return "", BadRequest("申诉理由最多 %d 个字符", appealReasonMax)
	}
	return value, nil
}

// normalizeAppealEvidence 校验证据链接：可选，最多 appealEvidenceMax 个字符。
//
// 只限长度、不强制 http(s)：证据经常是截图/网盘链接，也可以是运营给的
// 页内路径；与判罚证据（EvidenceURL）保持同一口径，不在这里发明第二套 URL 规则。
func normalizeAppealEvidence(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if len([]rune(value)) > appealEvidenceMax {
		return "", BadRequest("证据链接最多 %d 个字符", appealEvidenceMax)
	}
	return value, nil
}

// normalizeAppealNote 校验处理备注：可选，最多 appealNoteMax 个字符。
func normalizeAppealNote(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if len([]rune(value)) > appealNoteMax {
		return "", BadRequest("处理备注最多 %d 个字符", appealNoteMax)
	}
	return value, nil
}

// normalizeAppealReviewAction 把处理动作归一到 approved / rejected。
//
// 同时接受动词与过去式：后台按钮传 approve，文档里写 approved，
// 两种写法都应该落到同一个状态，避免一份前端改动就多出一条 400。
func normalizeAppealReviewAction(raw string) (model.AppealStatus, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "approve", "approved", "pass", "通过":
		return model.AppealApproved, nil
	case "reject", "rejected", "decline", "驳回":
		return model.AppealRejected, nil
	case "":
		return "", BadRequest("请选择处理结果（approve / reject）")
	default:
		return "", BadRequest("未知处理结果：%s（可选 approve / reject）", strings.TrimSpace(raw))
	}
}

// normalizeAppealStatusFilter 解析后台队列的状态过滤：空或 all 表示不筛选。
func normalizeAppealStatusFilter(raw string) (model.AppealStatus, bool, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch value {
	case "", "all":
		return "", false, nil
	}
	status := model.AppealStatus(value)
	switch status {
	case model.AppealPending, model.AppealApproved, model.AppealRejected:
		return status, true, nil
	default:
		return "", false, BadRequest("未知申诉状态：%s（可选 all / pending / approved / rejected）",
			strings.TrimSpace(raw))
	}
}

func normalizeAppealLimit(limit int) int {
	if limit <= 0 {
		return appealListLimitDefault
	}
	if limit > appealListLimitMax {
		return appealListLimitMax
	}
	return limit
}

func normalizeAppealOffset(offset int) int {
	if offset < 0 {
		return 0
	}
	return offset
}

// appealPenaltyRow 是申诉链路要读的判罚字段：三个可空对象列全部 COALESCE 成空串。
//
// 为什么不直接 Take(&model.Penalty)：tournament_id / team_id / user_id 是 uuid 列，
// 禁言没有赛事/战队、置零没有用户，NULL 扫进 string 会让整条请求变成 500；
// SQL 层先兜平一次，比在 Go 里到处判指针干净得多（与 penaltySelectColumns 同一取舍）。
type appealPenaltyRow struct {
	ID           string
	Type         model.PenaltyType
	TournamentID string
	TeamID       string
	UserID       string
	Reason       string
	EvidenceURL  string
	CreatedBy    string
	CreatedAt    time.Time
	RevokedAt    *time.Time
	RevokedBy    string
}

// loadAppealPenalty 读一条判罚；forUpdate 时锁住这一行。
//
// 为什么申诉创建要锁判罚行：同一判罚的「有没有待处理申诉」检查必须与插入串行，
// 否则两个队长同时提交会各自查到 0 条、再各自插入一条，留下两条 pending。
// 判罚是只增不改的记录，锁它不会与业务写入互相等待。
func loadAppealPenalty(tx *gorm.DB, penaltyID string, forUpdate bool) (*appealPenaltyRow, error) {
	query := tx.Model(&model.Penalty{}).Select(`penalties.id,
		penalties.type,
		COALESCE(penalties.tournament_id::text, '') AS tournament_id,
		COALESCE(penalties.team_id::text, '') AS team_id,
		COALESCE(penalties.user_id::text, '') AS user_id,
		COALESCE(penalties.reason, '') AS reason,
		COALESCE(penalties.evidence_url, '') AS evidence_url,
		COALESCE(penalties.created_by::text, '') AS created_by,
		penalties.created_at,
		penalties.revoked_at,
		COALESCE(penalties.revoked_by::text, '') AS revoked_by`)
	if forUpdate {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	row := &appealPenaltyRow{}
	if err := query.Where("penalties.id::text = ?", strings.TrimSpace(penaltyID)).
		Limit(1).Scan(row).Error; err != nil {
		return nil, err
	}
	if strings.TrimSpace(row.ID) == "" {
		return nil, NotFound("判罚不存在")
	}
	return row, nil
}

// authorizeAppealCreate 判断「谁可以申诉一条判罚」（纯函数，便于单测）。
//
// 两条资格线，与契约一一对应：
//  1. 被判罚本人：判罚的 user_id 就是操作人（聊天禁言走这条）；
//  2. 被判罚战队队长：判罚挂在战队上时，只有该队队长能代表队伍申诉。
//
// 普通队员、其它战队的人、后台管理员都不能替别人申诉：
// 队长是队伍对外唯一责任人，放开队员会让同一支队出现互相矛盾的申诉。
//
// 顺序是「先资格、后撤销」：撤销状态只该告诉有资格的人。
// 反过来先报 409，等于让任何登录用户都能拿判罚 id 探测
// 「这条判罚是不是已经撤销了」，而他对这条判罚本没有可见权。
func authorizeAppealCreate(actor *model.User, penalty *appealPenaltyRow, team *model.Team) error {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return Unauthorized("请先登录")
	}
	if penalty == nil {
		return NotFound("判罚不存在")
	}
	eligible := penalty.UserID != "" && penalty.UserID == actor.ID
	if !eligible && penalty.TeamID != "" && team != nil &&
		team.ID == penalty.TeamID && team.CaptainID == actor.ID {
		eligible = true
	}
	if !eligible {
		return Forbidden("只有被判罚本人或被判罚战队队长可以申诉")
	}
	if penalty.RevokedAt != nil {
		return Conflict("该判罚已撤销，无需申诉")
	}
	return nil
}

// appealReviewPlan 是一次申诉处理在「不碰数据库」阶段能决定的全部事实。
//
// 把「通过要不要撤销判罚、写哪些列」抽成纯函数，是为了让
// 「通过 → 撤销判罚 → approved」这条链路能在没有 Postgres 的单测里钉死。
type appealReviewPlan struct {
	Next          model.AppealStatus
	RevokePenalty bool
	ActorID       string
	At            time.Time
}

// penaltyColumns 是「撤销判罚」要写的列；驳回时没有这一步。
func (p *appealReviewPlan) penaltyColumns() map[string]any {
	if p == nil || !p.RevokePenalty {
		return nil
	}
	return map[string]any{"revoked_at": p.At, "revoked_by": p.ActorID}
}

// appealColumns 是申诉行要写的列：状态 + 处理人 + 处理时间。
func (p *appealReviewPlan) appealColumns() map[string]any {
	if p == nil {
		return nil
	}
	return map[string]any{"status": p.Next, "handled_by": p.ActorID, "handled_at": p.At}
}

// buildAppealReviewPlan 校验一次申诉处理并给出落库方案。
//
// 三条拒绝：
//  1. 申诉已处理过（pending 之外的状态）→ 409，前端该刷新列表；
//  2. 通过时判罚已经撤销 → 409，这条申诉应该改走驳回；
//  3. 未知处理结果 → 400（由 normalizeAppealReviewAction 在入口拦）。
func buildAppealReviewPlan(
	actor *model.User,
	appeal *model.Appeal,
	penalty *appealPenaltyRow,
	next model.AppealStatus,
	now time.Time,
) (*appealReviewPlan, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if appeal == nil {
		return nil, NotFound("申诉不存在")
	}
	if appeal.Status != model.AppealPending {
		return nil, Conflict("该申诉已处理")
	}
	switch next {
	case model.AppealApproved:
		if penalty == nil {
			return nil, NotFound("判罚不存在")
		}
		if penalty.RevokedAt != nil {
			return nil, Conflict("该判罚已经撤销，无需再通过申诉")
		}
	case model.AppealRejected:
	default:
		return nil, BadRequest("未知处理结果")
	}
	return &appealReviewPlan{
		Next:          next,
		RevokePenalty: next == model.AppealApproved,
		ActorID:       actor.ID,
		At:            now.UTC(),
	}, nil
}

// buildAppealViewFromModels 把「申诉 + 判罚 + 申请人 + 战队 + 赛事标题」拼成接口投影。
//
// 创建与审核两条路径都刚写完库、手上已经有这几份模型，不必再跑一次联表查询；
// 队列与「我的申诉」走的是 appealQuery，两条路径最终都落到同一套字段上。
func buildAppealViewFromModels(
	appeal *model.Appeal,
	penalty *appealPenaltyRow,
	applicant *model.User,
	team *model.Team,
	tournamentTitle string,
) *AppealView {
	if appeal == nil {
		return nil
	}
	view := &AppealView{
		ID:          appeal.ID,
		PenaltyID:   appeal.PenaltyID,
		UserID:      appeal.UserID,
		TeamID:      appeal.TeamID,
		Reason:      appeal.Reason,
		EvidenceURL: appeal.EvidenceURL,
		Status:      appeal.Status,
		HandledAt:   appeal.HandledAt,
		CreatedAt:   appeal.CreatedAt,
	}
	if strings.TrimSpace(appeal.UserID) != "" {
		brief := &AppealUserBrief{ID: appeal.UserID}
		if applicant != nil {
			brief.Username = applicant.Username
			brief.Nickname = applicant.Nickname
		}
		view.User = brief
	}
	if penalty != nil {
		view.Penalty = &AppealPenaltyBrief{
			ID:              penalty.ID,
			Type:            penalty.Type,
			TypeLabel:       penaltyTypeLabel(penalty.Type),
			TournamentTitle: strings.TrimSpace(tournamentTitle),
			Reason:          penalty.Reason,
		}
		if team != nil && team.ID != "" {
			view.Penalty.TeamName = team.Name
		}
	}
	return view
}

// appealSelectColumns 是申诉列表的投影：三张关联表的可空列全部 COALESCE。
//
// 申请人可能已删号（LEFT JOIN 后 users.username 是 NULL）、判罚没有战队
// （appeals.team_id 是 NULL）—— 直接扫进 string 会报 NULL 转换错误；
// 先在 SQL 层兜平成空串，Go 侧才不用到处判指针。
const appealSelectColumns = `appeals.id,
	COALESCE(appeals.penalty_id::text, '') AS penalty_id,
	COALESCE(appeals.user_id::text, '') AS user_id,
	COALESCE(appeals.team_id::text, '') AS team_id,
	COALESCE(appeals.reason, '') AS reason,
	COALESCE(appeals.evidence_url, '') AS evidence_url,
	appeals.status,
	appeals.handled_at,
	appeals.created_at,
	COALESCE(users.username, '') AS applicant_username,
	COALESCE(users.nickname, '') AS applicant_nickname,
	COALESCE(penalties.id::text, '') AS penalty_real_id,
	COALESCE(penalties.type, '') AS penalty_type,
	COALESCE(penalties.reason, '') AS penalty_reason,
	COALESCE(tournaments.title, '') AS tournament_title,
	COALESCE(teams.name, '') AS team_name`

// appealRow 是联表后的中间行；字段名按 GORM 默认命名映射到 SQL 别名。
type appealRow struct {
	ID                string
	PenaltyID         string
	UserID            string
	TeamID            string
	Reason            string
	EvidenceURL       string
	Status            model.AppealStatus
	HandledAt         *time.Time
	CreatedAt         time.Time
	ApplicantUsername string
	ApplicantNickname string
	PenaltyRealID     string
	PenaltyType       model.PenaltyType
	PenaltyReason     string
	TournamentTitle   string
	TeamName          string
}

// appealQuery 是列表共用的查询骨架：三张关联表都按主键 LEFT JOIN。
//
// 用联表而不是逐行回查名称：后台一页最多 200 行，逐行查三次就是 600 次往返；
// 三张表都是活着的主数据，单条轨连接不会放大行数，Count 也就不需要 DISTINCT。
func appealQuery(db *gorm.DB) *gorm.DB {
	return db.Model(&model.Appeal{}).
		Select(appealSelectColumns).
		Joins("LEFT JOIN users ON users.id = appeals.user_id").
		Joins("LEFT JOIN penalties ON penalties.id = appeals.penalty_id").
		Joins("LEFT JOIN tournaments ON tournaments.id = penalties.tournament_id").
		Joins("LEFT JOIN teams ON teams.id = appeals.team_id")
}

// buildAppealView 把联表行拼成接口投影（申请人已删号时保留 userId，只是没有用户名）。
func buildAppealView(row *appealRow) *AppealView {
	if row == nil || strings.TrimSpace(row.ID) == "" {
		return nil
	}
	view := &AppealView{
		ID:          row.ID,
		PenaltyID:   row.PenaltyID,
		UserID:      row.UserID,
		TeamID:      row.TeamID,
		Reason:      row.Reason,
		EvidenceURL: row.EvidenceURL,
		Status:      row.Status,
		HandledAt:   row.HandledAt,
		CreatedAt:   row.CreatedAt,
	}
	if row.UserID != "" {
		view.User = &AppealUserBrief{
			ID:       row.UserID,
			Username: row.ApplicantUsername,
			Nickname: row.ApplicantNickname,
		}
	}
	if row.PenaltyID != "" {
		penaltyID := row.PenaltyRealID
		if penaltyID == "" {
			penaltyID = row.PenaltyID
		}
		view.Penalty = &AppealPenaltyBrief{
			ID:              penaltyID,
			Type:            row.PenaltyType,
			TypeLabel:       penaltyTypeLabel(row.PenaltyType),
			TournamentTitle: row.TournamentTitle,
			TeamName:        row.TeamName,
			Reason:          row.PenaltyReason,
		}
	}
	return view
}

// tournamentTitleFor 读赛事标题；赛事已被删时回空串（不把整条申诉读失败）。
func (s *Service) tournamentTitleFor(tx *gorm.DB, tournamentID string) (string, error) {
	id := strings.TrimSpace(tournamentID)
	if id == "" {
		return "", nil
	}
	var tournament model.Tournament
	err := tx.Select("id, title").First(&tournament, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return tournament.Title, nil
}

// CreateAppeal 提交一条申诉：只有被判罚本人或被判罚战队队长可以提交。
//
// 事务边界：
//  1. 锁住判罚行 → 资格检查 → 查重 → 插入，全部在一个事务里；
//     否则两个并发请求会同时通过「没有 pending」的检查，留下两条待处理申诉。
//  2. 判罚已撤销 → 409：「撤销了还申诉什么」，前端该刷新判罚列表。
//  3. 同一判罚已有 pending → 409：队列里一条判罚只该有一个待处理申诉，
//     管理员重复看到两条同样的申诉只会增加一次无意义的决定。
func (s *Service) CreateAppeal(actor *model.User, penaltyID, reason, evidenceURL string) (*AppealView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	id := strings.TrimSpace(penaltyID)
	if id == "" {
		return nil, NotFound("判罚不存在")
	}
	normalizedReason, err := normalizeAppealReason(reason)
	if err != nil {
		return nil, err
	}
	normalizedEvidence, err := normalizeAppealEvidence(evidenceURL)
	if err != nil {
		return nil, err
	}

	var view *AppealView
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		penalty, err := loadAppealPenalty(tx, id, true)
		if err != nil {
			return err
		}

		var team model.Team
		if penalty.TeamID != "" {
			err := tx.Select("id, name, captain_id").
				First(&team, "id = ?", penalty.TeamID).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// 战队已解散：队长资格不存在，但被判罚本人的申诉仍然成立。
				team = model.Team{}
			} else if err != nil {
				return err
			}
		}
		if err := authorizeAppealCreate(actor, penalty, &team); err != nil {
			return err
		}

		var pending int64
		if err := tx.Model(&model.Appeal{}).
			Where("penalty_id = ? AND status = ?", penalty.ID, model.AppealPending).
			Count(&pending).Error; err != nil {
			return err
		}
		if pending > 0 {
			return Conflict("该判罚已有一条待处理的申诉")
		}

		now := time.Now().UTC()
		appeal := &model.Appeal{
			ID:          uuid.NewString(),
			PenaltyID:   penalty.ID,
			UserID:      actor.ID,
			TeamID:      penalty.TeamID,
			Reason:      normalizedReason,
			EvidenceURL: normalizedEvidence,
			Status:      model.AppealPending,
			CreatedAt:   now,
		}
		// 用 map 而不是 Create(appeal)：team_id / evidence_url 是 uuid / 可空列，
		// 空串直接写会被 Postgres 判成 invalid input syntax for type uuid（22P02）；
		// map 里缺键即写 NULL，天然正确（与 recordPenalty 同一取舍）。
		payload := map[string]any{
			"id":         appeal.ID,
			"penalty_id": appeal.PenaltyID,
			"user_id":    appeal.UserID,
			"reason":     appeal.Reason,
			"status":     appeal.Status,
			"created_at": appeal.CreatedAt,
		}
		if appeal.TeamID != "" {
			payload["team_id"] = appeal.TeamID
		}
		if appeal.EvidenceURL != "" {
			payload["evidence_url"] = appeal.EvidenceURL
		}
		if err := tx.Model(&model.Appeal{}).Create(payload).Error; err != nil {
			return ErrFromDB(err, "提交申诉失败")
		}

		tournamentTitle, err := s.tournamentTitleFor(tx, penalty.TournamentID)
		if err != nil {
			return err
		}
		view = buildAppealViewFromModels(appeal, penalty, actor, &team, tournamentTitle)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return view, nil
}

// MyAppeals 返回当前用户提交过的申诉（最新的在前）。
//
// 只按 appeals.user_id 过滤：队长代队申诉时落的也是他自己的 user_id，
// 队员不会在「我的申诉」里看到队长代表队伍提交的那条。
func (s *Service) MyAppeals(userID string) ([]*AppealView, error) {
	id := strings.TrimSpace(userID)
	if id == "" {
		return nil, Unauthorized("请先登录")
	}
	rows := make([]appealRow, 0, 8)
	if err := appealQuery(s.DB).
		Where("appeals.user_id = ?", id).
		Order("appeals.created_at DESC, appeals.id DESC").
		Limit(appealMyLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	items := make([]*AppealView, 0, len(rows))
	for i := range rows {
		items = append(items, buildAppealView(&rows[i]))
	}
	return items, nil
}

// AdminAppeals 按状态检索申诉队列：返回当前页 items 与同一 where 下的 total。
//
// Count 与列表各开一条查询（scope 闭包），GORM 的链式状态不会互相污染；
// 两边 where 必然一致，分页器的总数才不会和列表对不上（与 AdminPenalties 同一写法）。
func (s *Service) AdminAppeals(filter AppealFilter) ([]*AppealView, int64, error) {
	status, hasFilter, err := normalizeAppealStatusFilter(filter.Status)
	if err != nil {
		return nil, 0, err
	}
	limit := normalizeAppealLimit(filter.Limit)
	offset := normalizeAppealOffset(filter.Offset)

	scope := func(db *gorm.DB) *gorm.DB {
		db = db.Model(&model.Appeal{})
		if hasFilter {
			db = db.Where("appeals.status = ?", status)
		}
		return db
	}

	var total int64
	if err := scope(s.DB).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	rows := make([]appealRow, 0, limit)
	if err := appealQuery(scope(s.DB)).
		Order("appeals.created_at DESC, appeals.id DESC").
		Limit(limit).
		Offset(offset).
		Scan(&rows).Error; err != nil {
		return nil, 0, err
	}
	items := make([]*AppealView, 0, len(rows))
	for i := range rows {
		items = append(items, buildAppealView(&rows[i]))
	}
	return items, total, nil
}

// AdminReviewAppeal 处理一条申诉：通过（撤销判罚 + 置 approved）或驳回（只置 rejected）。
//
// 事务顺序是「先撤销判罚、再改申诉状态」：
// 反过来的话，申诉先变成 approved、撤销判罚却撞上「已撤销」，就会留下
// 一条「已通过但判罚还生效」的脏记录；同一事务保证两者要么都成、要么都不成。
//
// 通知走事务外：通知失败只记日志，不影响已经提交的审核结果（与 notify 的语义一致）。
func (s *Service) AdminReviewAppeal(actor *model.User, appealID, action, note string) (*AppealView, error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	// 细分键闸门（体检修补）：appeals.review——审核动作本身（通过=撤销判罚）。
	// 只给 appeals.read 的角色能看队列、不能处理；内置 admin / maintainer 默认有键。
	if err := s.RequirePermissionForUser(actor, PermAppealsReview); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(appealID)
	if id == "" {
		return nil, NotFound("申诉不存在")
	}
	next, err := normalizeAppealReviewAction(action)
	if err != nil {
		return nil, err
	}
	normalizedNote, err := normalizeAppealNote(note)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	var view *AppealView
	var applicantID string
	var penaltyType model.PenaltyType
	var tournamentID, tournamentTitle string
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var appeal model.Appeal
		err := tx.Where("id::text = ?", id).Take(&appeal).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("申诉不存在")
		}
		if err != nil {
			return err
		}

		penalty, err := loadAppealPenalty(tx, appeal.PenaltyID, true)
		if err != nil {
			return err
		}
		plan, err := buildAppealReviewPlan(actor, &appeal, penalty, next, now)
		if err != nil {
			return err
		}

		if plan.RevokePenalty {
			// 先撤销判罚：条件里带 revoked_at IS NULL，两个管理员同时点时
			// 后到的那个拿到 409（RowsAffected = 0），而不是「假装成功」。
			res := tx.Model(&model.Penalty{}).
				Where("id = ? AND revoked_at IS NULL", penalty.ID).
				Updates(plan.penaltyColumns())
			if res.Error != nil {
				return ErrFromDB(res.Error, "撤销判罚失败")
			}
			if res.RowsAffected == 0 {
				return Conflict("该判罚已经撤销")
			}
			penalty.RevokedAt = &plan.At
			penalty.RevokedBy = actor.ID
		}

		res := tx.Model(&model.Appeal{}).
			Where("id = ? AND status = ?", appeal.ID, model.AppealPending).
			Updates(plan.appealColumns())
		if res.Error != nil {
			return ErrFromDB(res.Error, "更新申诉失败")
		}
		if res.RowsAffected == 0 {
			return Conflict("该申诉已处理")
		}
		appeal.Status = plan.Next
		appeal.HandledBy = actor.ID
		appeal.HandledAt = &plan.At

		applicant := &model.User{ID: appeal.UserID}
		if err := tx.Select("id, username, nickname").
			First(applicant, "id = ?", appeal.UserID).Error; err != nil {
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			applicant = &model.User{ID: appeal.UserID}
		}
		var team *model.Team
		if appeal.TeamID != "" {
			loaded := &model.Team{}
			if err := tx.Select("id, name, captain_id").
				First(loaded, "id = ?", appeal.TeamID).Error; err != nil {
				if !errors.Is(err, gorm.ErrRecordNotFound) {
					return err
				}
			} else {
				team = loaded
			}
		}
		tournamentTitle, err = s.tournamentTitleFor(tx, penalty.TournamentID)
		if err != nil {
			return err
		}

		view = buildAppealViewFromModels(&appeal, penalty, applicant, team, tournamentTitle)
		applicantID = appeal.UserID
		penaltyType = penalty.Type
		tournamentID = penalty.TournamentID
		return nil
	})
	if err != nil {
		return nil, err
	}

	s.notifyAppealReviewed(applicantID, next, penaltyType, tournamentID, tournamentTitle, normalizedNote)
	return view, nil
}

// notifyAppealReviewed 把审核结果通知给申诉人。
//
// 审核通过 / 驳回都要通知：申诉人提交后只会等这个结果，
// 后台点了按钮却不说话，他只能反复刷新自己的申诉列表。
// 失败只记日志（notify 的语义），绝不影响已经提交的审核结果。
//
// reject 的备注只进通知正文：model.Appeal 没有 note 列，
// 申诉行本身只记状态与处理人；备注同时会被 handler 写进审计详情。
func (s *Service) notifyAppealReviewed(
	userID string,
	status model.AppealStatus,
	penaltyType model.PenaltyType,
	tournamentID, tournamentTitle, note string,
) {
	subject := ""
	if title := strings.TrimSpace(tournamentTitle); title != "" {
		subject = "「" + title + "」中"
	}
	label := penaltyTypeLabel(penaltyType)
	link := ""
	if id := strings.TrimSpace(tournamentID); id != "" {
		link = "/tournaments/" + id
	}

	if status == model.AppealApproved {
		s.notify(userID, notifyAppealApproved, "申诉已通过",
			fmt.Sprintf("你对%s%s的申诉已通过，相关判罚已撤销。", subject, label),
			link)
		return
	}
	reason := strings.TrimSpace(note)
	if reason == "" {
		reason = "管理员未填写驳回理由"
	}
	s.notify(userID, notifyAppealRejected, "申诉未通过",
		fmt.Sprintf("你对%s%s的申诉未通过：%s", subject, label, reason),
		link)
}

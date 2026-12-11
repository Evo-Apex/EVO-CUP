package service

import (
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「判罚总账」：把散落在各处的处罚动作（取消资格 / 移出报名 /
// 单局置零 / 聊天禁言）统一记成一条只增不改的时间线。
//
// 为什么单独一张表，而不是各业务表现场反查：
//   - 判罚是「发生过的事实」，但业务表只存当前状态 —— 恢复报名、重新录分、
//     解除禁言之后，原始状态被覆盖，过几天就再也看不出「这里被罚过」；
//   - 后台要回答的是「这个人 / 这支队被怎么处理过」，这是一条跨模块的时间线，
//     逐个模块去拼既慢又容易漏。
//
// 铁律：写账不能回滚主业务。recordPenalty 的失败一律只打日志，
// 所有调用点都必须丢弃返回值 —— 判负置零已经改完成绩，如果因为「账没记上」
// 就把成绩补回去，等于让一次已经生效的判罚凭空消失，比少一条记录严重得多。

const (
	// penaltyReasonMax / penaltyEvidenceMax 与 model.Penalty 的列宽（size:300 / size:512）对齐。
	// 在这里先截断判定，是为了让「原因太长」变成一条日志而不是一次 Postgres 写入失败。
	penaltyReasonMax   = 300
	penaltyEvidenceMax = 512

	// 后台判罚列表分页口径，与其它后台列表保持一致（默认 50 / 上限 200）。
	penaltyListLimitDefault = 50
	penaltyListLimitMax     = 200
)

// PenaltyInput 是一次判罚写入的全部输入。
//
// 用结构体而不是长参数列表：判罚类型不同，需要带的字段也不同
// （聊天禁言只有 UserID，置零有 TournamentID + TeamID），
// 位置参数会让「哪个空字符串是队、哪个是用户」在调用点彻底不可读。
type PenaltyInput struct {
	Type         model.PenaltyType
	TournamentID string
	TeamID       string
	UserID       string
	Reason       string
	EvidenceURL  string
}

// PenaltyView 是后台判罚时间线的一行：ID 之外全部是展示名，运营不用回表反查。
type PenaltyView struct {
	ID              string            `json:"id"`
	Type            model.PenaltyType `json:"type"`
	TypeLabel       string            `json:"typeLabel"`
	TournamentID    string            `json:"tournamentId,omitempty"`
	TournamentTitle string            `json:"tournamentTitle,omitempty"`
	TeamID          string            `json:"teamId,omitempty"`
	TeamName        string            `json:"teamName,omitempty"`
	UserID          string            `json:"userId,omitempty"`
	Username        string            `json:"username,omitempty"`
	Reason          string            `json:"reason"`
	EvidenceURL     string            `json:"evidenceUrl,omitempty"`
	CreatedAt       time.Time         `json:"createdAt"`
	RevokedAt       *time.Time        `json:"revokedAt,omitempty"`
	RevokedBy       string            `json:"revokedBy,omitempty"`
}

// PenaltyFilter 是后台判罚列表的过滤条件；空值含义统一是「不过滤」。
type PenaltyFilter struct {
	Limit        int
	Offset       int
	Type         string
	TournamentID string
}

// penaltyTypeLabel 是判罚类型的中文文案。
//
// 抽成纯函数是为了让「后台表格 / 审计详情 / 前端提示」共用同一份措辞，
// 否则同一个 disqualify 会在这里叫「取消资格」、在别处叫「判负取消」，运营对不上账。
func penaltyTypeLabel(t model.PenaltyType) string {
	switch t {
	case model.PenaltyDisqualify:
		return "取消资格"
	case model.PenaltyWithdraw:
		return "移出报名"
	case model.PenaltyZeroResult:
		return "单局置零"
	case model.PenaltyChatMute:
		return "聊天禁言"
	default:
		return "未知判罚"
	}
}

// normalizePenaltyInput 校验并归一判罚入参。
//
// 只做「能落库」的检查，不做业务前置检查：判罚是否该发生由调用点的业务规则决定
// （报名状态机、成绩存在性、禁言时长），这里只负责让写进去的行有意义：
// 类型合法、原因不超列宽、至少有一个处罚对象。
func normalizePenaltyInput(in PenaltyInput) (PenaltyInput, error) {
	out := PenaltyInput{
		Type:         in.Type,
		TournamentID: strings.TrimSpace(in.TournamentID),
		TeamID:       strings.TrimSpace(in.TeamID),
		UserID:       strings.TrimSpace(in.UserID),
		Reason:       strings.TrimSpace(in.Reason),
		EvidenceURL:  strings.TrimSpace(in.EvidenceURL),
	}
	if !out.Type.Valid() {
		return PenaltyInput{}, BadRequest("未知的判罚类型：%s", string(in.Type))
	}
	if len([]rune(out.Reason)) > penaltyReasonMax {
		return PenaltyInput{}, BadRequest("判罚原因最多 %d 个字符", penaltyReasonMax)
	}
	if len([]rune(out.EvidenceURL)) > penaltyEvidenceMax {
		return PenaltyInput{}, BadRequest("判罚证据链接最多 %d 个字符", penaltyEvidenceMax)
	}
	// 三个对象全空的行在时间线上无法解读（是罚了谁？罚了哪场？），
	// 与其存一条查不动也说不清的记录，不如当成调用方 bug 记日志。
	if out.TournamentID == "" && out.TeamID == "" && out.UserID == "" {
		return PenaltyInput{}, BadRequest("判罚必须至少关联赛事、战队或用户其中之一")
	}
	return out, nil
}

// recordPenalty 记一条判罚。
//
// 返回 error 只为可测试与可观测：所有业务调用点都必须 `_ =` 丢弃它。
// 校验失败与写库失败都在这里打日志，主业务流程不会因为判罚账本而中断。
func (s *Service) recordPenalty(actor *model.User, in PenaltyInput) error {
	normalized, err := normalizePenaltyInput(in)
	if err != nil {
		log.Printf("penalty: skip %s reason=%q: %v", in.Type, clipRunes(in.Reason, 40), err)
		return err
	}

	now := time.Now().UTC()
	penalty := &model.Penalty{
		ID:          uuid.NewString(),
		Type:        normalized.Type,
		Reason:      normalized.Reason,
		EvidenceURL: normalized.EvidenceURL,
		CreatedAt:   now,
	}
	if actor != nil {
		penalty.CreatedBy = actor.ID
	}

	// 用 map 而不是直接 Create(penalty)：penalties 的三个对象列是 uuid，
	// chat_mute 只有 userId、置零没有 userId，"零值字符串" 直接写会被 Postgres
	// 判成 invalid input syntax for type uuid（500）。map 里缺键即写 NULL，天然正确。
	payload := map[string]any{
		"id":         penalty.ID,
		"type":       penalty.Type,
		"reason":     penalty.Reason,
		"created_at": penalty.CreatedAt,
	}
	if normalized.EvidenceURL != "" {
		payload["evidence_url"] = normalized.EvidenceURL
	}
	if normalized.TournamentID != "" {
		payload["tournament_id"] = normalized.TournamentID
	}
	if normalized.TeamID != "" {
		payload["team_id"] = normalized.TeamID
	}
	if normalized.UserID != "" {
		payload["user_id"] = normalized.UserID
	}
	if penalty.CreatedBy != "" {
		payload["created_by"] = penalty.CreatedBy
	}

	if err := s.DB.Model(&model.Penalty{}).Create(payload).Error; err != nil {
		// 这里最可能撞的是与会话无关的外键/列宽问题；记全上下文，方便事后补账。
		log.Printf("penalty: create %s tournament=%s team=%s user=%s failed: %v",
			penalty.Type, normalized.TournamentID, normalized.TeamID, normalized.UserID, err)
		return ErrFromDB(err, "记录判罚失败")
	}
	return nil
}

// penaltyTypeFilter 把 ?type= 归一成「要过滤的类型」或空串（不过滤）。
//
// 空值与 all 都表示不过滤：后台默认进来就是「全部判罚」，
// 让前端为了看全量还得记住一个魔法值只会增加一次 400；
// 但拼错的类型必须报错 —— 静默忽略会让人以为「这类判罚一条都没有」。
func penaltyTypeFilter(raw string) (model.PenaltyType, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch value {
	case "", "all", "any":
		return "", nil
	}
	penaltyType := model.PenaltyType(value)
	if !penaltyType.Valid() {
		return "", BadRequest("未知的判罚类型：%s（可选 disqualify / withdraw / zero_result / chat_mute）", strings.TrimSpace(raw))
	}
	return penaltyType, nil
}

func normalizePenaltyLimit(limit int) int {
	if limit <= 0 {
		return penaltyListLimitDefault
	}
	if limit > penaltyListLimitMax {
		return penaltyListLimitMax
	}
	return limit
}

func normalizePenaltyOffset(offset int) int {
	if offset < 0 {
		return 0
	}
	return offset
}

// penaltySelectColumns 是判罚列表的投影：三个对象列全部 COALESCE 成空串。
//
// 判罚行里 null 是常态（禁言没有赛事/战队），扫描进 string 时 NULL 会直接报错；
// SQL 层先兜平一次，比在 Go 里到处判指针干净得多。
const penaltySelectColumns = `penalties.id,
	penalties.type,
	COALESCE(penalties.tournament_id::text, '') AS tournament_id,
	COALESCE(penalties.team_id::text, '') AS team_id,
	COALESCE(penalties.user_id::text, '') AS user_id,
	penalties.reason,
	COALESCE(penalties.evidence_url, '') AS evidence_url,
	COALESCE(penalties.created_by::text, '') AS created_by,
	penalties.created_at,
	penalties.revoked_at,
	COALESCE(penalties.revoked_by::text, '') AS revoked_by,
	COALESCE(tournaments.title, '') AS tournament_title,
	COALESCE(teams.name, '') AS team_name,
	COALESCE(users.username, '') AS username`

// penaltyRow 是联表后的中间行；字段名按 GORM 默认命名映射到 SQL 别名。
type penaltyRow struct {
	ID              string
	Type            model.PenaltyType
	TournamentID    string
	TeamID          string
	UserID          string
	Reason          string
	EvidenceURL     string
	CreatedBy       string
	CreatedAt       time.Time
	RevokedAt       *time.Time
	RevokedBy       string
	TournamentTitle string
	TeamName        string
	Username        string
}

// penaltyQuery 是列表与单条共用的查询骨架：三张关联表都按主键 LEFT JOIN。
//
// 用联表而不是逐行回查名称：后台一页最多 200 行，逐行查三次会变成 600 次往返；
// 三张表都是活着的主数据，单条轨连接不会放大行数，Count 也就不需要 DISTINCT。
func penaltyQuery(db *gorm.DB) *gorm.DB {
	return db.Model(&model.Penalty{}).
		Select(penaltySelectColumns).
		Joins("LEFT JOIN tournaments ON tournaments.id = penalties.tournament_id").
		Joins("LEFT JOIN teams ON teams.id = penalties.team_id").
		Joins("LEFT JOIN users ON users.id = penalties.user_id")
}

func buildPenaltyView(row *penaltyRow) *PenaltyView {
	if row == nil {
		return nil
	}
	return &PenaltyView{
		ID:              row.ID,
		Type:            row.Type,
		TypeLabel:       penaltyTypeLabel(row.Type),
		TournamentID:    row.TournamentID,
		TournamentTitle: row.TournamentTitle,
		TeamID:          row.TeamID,
		TeamName:        row.TeamName,
		UserID:          row.UserID,
		Username:        row.Username,
		Reason:          row.Reason,
		EvidenceURL:     row.EvidenceURL,
		CreatedAt:       row.CreatedAt,
		RevokedAt:       row.RevokedAt,
		RevokedBy:       row.RevokedBy,
	}
}

// AdminPenalties 按条件检索判罚时间线：返回当前页 items 与同一 where 下的 total。
//
// Count 与 Find 各开一条查询（scope 闭包），GORM 的链式状态不会互相污染；
// 两边 where 必然一致，分页器的总数才不会和列表对不上。
func (s *Service) AdminPenalties(filter PenaltyFilter) ([]*PenaltyView, int64, error) {
	penaltyType, err := penaltyTypeFilter(filter.Type)
	if err != nil {
		return nil, 0, err
	}
	tournamentID := strings.TrimSpace(filter.TournamentID)
	limit := normalizePenaltyLimit(filter.Limit)
	offset := normalizePenaltyOffset(filter.Offset)

	scope := func(db *gorm.DB) *gorm.DB {
		db = db.Model(&model.Penalty{})
		if penaltyType != "" {
			db = db.Where("penalties.type = ?", penaltyType)
		}
		if tournamentID != "" {
			// ::text：前端可能传一个拼错的 ID，uuid 列直接比较会抛
			// invalid input syntax（500），而这里实际想表达的是「这场没有判罚」。
			db = db.Where("penalties.tournament_id::text = ?", tournamentID)
		}
		return db
	}

	var total int64
	if err := scope(s.DB).Count(&total).Error; err != nil {
		return nil, 0, err
	}

	var rows []penaltyRow
	if err := penaltyQuery(scope(s.DB)).
		Order("penalties.created_at DESC, penalties.id DESC").
		Limit(limit).
		Offset(offset).
		Scan(&rows).Error; err != nil {
		return nil, 0, err
	}

	items := make([]*PenaltyView, 0, len(rows))
	for i := range rows {
		items = append(items, buildPenaltyView(&rows[i]))
	}
	return items, total, nil
}

// AdminRevokePenalty 撤销一条判罚：只写 revoked_at / revoked_by，绝不物理删除。
//
// 为什么撤销是「再加两个字段」而不是删除：判罚本身是发生过的事实，
// 撤销是后来发生的另一件事，两件事都要留痕，否则「当时为什么罚」会在后台消失。
// 已撤销再撤一次回 409：这是一次没有意义的状态迁移，前端该刷新列表。
func (s *Service) AdminRevokePenalty(actor *model.User, id string) (*PenaltyView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	penaltyID := strings.TrimSpace(id)
	if penaltyID == "" {
		return nil, NotFound("判罚不存在")
	}

	var row penaltyRow
	err := penaltyQuery(s.DB).Where("penalties.id::text = ?", penaltyID).Limit(1).Scan(&row).Error
	if err != nil {
		return nil, err
	}
	if row.ID == "" {
		return nil, NotFound("判罚不存在")
	}
	if row.RevokedAt != nil {
		return nil, Conflict("该判罚已经撤销")
	}

	now := time.Now().UTC()
	res := s.DB.Model(&model.Penalty{}).
		Where("id = ? AND revoked_at IS NULL", row.ID).
		Updates(map[string]any{"revoked_at": now, "revoked_by": actor.ID})
	if res.Error != nil {
		return nil, ErrFromDB(res.Error, "撤销判罚失败")
	}
	// RowsAffected = 0 说明两个管理员同时点了撤销，后到的那个拿到 409 而不是「假装成功」。
	if res.RowsAffected == 0 {
		return nil, Conflict("该判罚已经撤销")
	}

	row.RevokedAt = &now
	row.RevokedBy = actor.ID
	return buildPenaltyView(&row), nil
}

package service

import (
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「玩家侧判罚时间线」：GET /api/me/penalties。
//
// 与后台的 AdminPenalties 分开，是因为两边回答的不是同一个问题：
//   - 后台：任意筛选（类型 / 赛事）+ 分页 + 全量字段（操作人 / 证据 / 处理对象），
//     用来「审」；
//   - 玩家：只看「与我有关」的那几条（我被罚的，或我当队长的战队被罚的），
//     并且只关心「现在撤没撤、我的申诉走到哪一步」，用来「知道发生过什么」。
//
// 为什么把玩家判罚的查询范围收在服务层而不是让前端过滤：
// 判罚表里带着别人的 user_id / team_id，前端拿全量再筛会把「谁被罚过」
// 整张表发给任何一个登录用户；范围必须由后端在 SQL 里先收窄。
//
// 判罚是只增不改的事实记录：已撤销的行仍然返回（带 revokedAt），
// 玩家看到的应当是「这条判罚存在过、后来被撤销了」，而不是凭空消失。

const (
	// MyPenaltyAppealNone 表示这条判罚没有申诉。
	//
	// 契约里四个值是 none / pending / approved / rejected：
	// 「没有申诉」用 none 而不是空串 —— 前端按联合类型渲染状态标签，
	// 空串会落进「未知状态」的兜底分支。
	MyPenaltyAppealNone     = "none"
	MyPenaltyAppealPending  = "pending"
	MyPenaltyAppealApproved = "approved"
	MyPenaltyAppealRejected = "rejected"

	// myPenaltyLimit 是「我的判罚」一次返回的上限。
	//
	// 一个人 / 一支队不会被罚出几百条，但没有上限的 GET 会把
	// 「某队被批量置零」的整个赛季一次性拉出来；与 MyAppeals 的
	// 100 条保持同一口径，前端不需要两套翻页。
	myPenaltyLimit = 100
)

// MyPenaltyView 是玩家侧判罚时间线的一行。
//
// 只带玩家看得懂且有权看的字段：没有 evidenceUrl / userId / createdBy，
// 那些是后台「审」判罚时才需要的；多带一个字段就多一条泄露面。
type MyPenaltyView struct {
	ID              string            `json:"id"`
	Type            model.PenaltyType `json:"type"`
	TypeLabel       string            `json:"typeLabel"`
	TournamentTitle string            `json:"tournamentTitle,omitempty"`
	TeamName        string            `json:"teamName,omitempty"`
	Reason          string            `json:"reason"`
	CreatedAt       time.Time         `json:"createdAt"`
	RevokedAt       *time.Time        `json:"revokedAt,omitempty"`
	// AppealStatus 是这条判罚最新一条申诉的状态；没有申诉时是 "none"。
	AppealStatus string `json:"appealStatus"`
	// AppealID 只在有申诉时出现：前端点「查看申诉」需要它，
	// 没有申诉时回空串没有意义（omitempty）。
	AppealID string `json:"appealId,omitempty"`
}

// myPenaltySelectColumns 是玩家判罚的投影：两张关联表的可空列全部 COALESCE。
//
// 与 penaltySelectColumns 同一取舍：chat_mute 没有赛事 / 战队，
// NULL 扫进 string 会让整条请求 500；先在 SQL 层兜平成空串。
const myPenaltySelectColumns = `penalties.id,
	penalties.type,
	COALESCE(tournaments.title, '') AS tournament_title,
	COALESCE(teams.name, '') AS team_name,
	COALESCE(penalties.reason, '') AS reason,
	penalties.created_at,
	penalties.revoked_at,
	COALESCE(penalties.user_id::text, '') AS user_id,
	COALESCE(penalties.team_id::text, '') AS team_id`

// myPenaltyRow 是判罚联表后的中间行（不含申诉；申诉单独批量查）。
type myPenaltyRow struct {
	ID              string
	Type            model.PenaltyType
	TournamentTitle string
	TeamName        string
	Reason          string
	CreatedAt       time.Time
	RevokedAt       *time.Time
	UserID          string
	TeamID          string
}

// myPenaltyAppealRow 是「这些判罚的申诉」批量查询的中间行。
type myPenaltyAppealRow struct {
	PenaltyID string
	ID        string
	Status    model.AppealStatus
	CreatedAt time.Time
}

// myPenaltyAppealStatus 把申诉状态映射成契约里的四个值。
//
// 未知 / 空状态一律按 none：申诉表是只增不改的，理论上只有三种状态；
// 但旧库 / 手工改脏的行不该让玩家端出现一个前端不认识的字符串
// （联合类型没有这个分支，页面会渲染成空白标签）。
func myPenaltyAppealStatus(status model.AppealStatus) string {
	switch status {
	case model.AppealPending:
		return MyPenaltyAppealPending
	case model.AppealApproved:
		return MyPenaltyAppealApproved
	case model.AppealRejected:
		return MyPenaltyAppealRejected
	default:
		return MyPenaltyAppealNone
	}
}

// appealIsNewer 判断 a 是否比 b 更新：先比 created_at，同一时刻再比 id。
//
// 同一毫秒内提交两条申诉（脚本重放 / 双击）时，只按时间排序会由
// 数据库任意决定「哪条算最新」；用 id 做稳定兜底，两次请求才会看到同一状态。
func appealIsNewer(a, b myPenaltyAppealRow) bool {
	if a.CreatedAt.Equal(b.CreatedAt) {
		return a.ID > b.ID
	}
	return a.CreatedAt.After(b.CreatedAt)
}

// latestAppealPerPenalty 从一批申诉里挑出每个判罚最新的一条。
//
// 为什么在 Go 里挑而不是 SQL 的 LATERAL：一次 IN 查完再挑，
// 「哪条算最新」是一条可以在不接库的单测里钉死的纯规则；
// 每条判罚的申诉只有个位数，多一次往返远小于一条不可测的 SQL。
func latestAppealPerPenalty(rows []myPenaltyAppealRow) map[string]myPenaltyAppealRow {
	out := make(map[string]myPenaltyAppealRow, len(rows))
	for _, row := range rows {
		penaltyID := strings.TrimSpace(row.PenaltyID)
		if penaltyID == "" || strings.TrimSpace(row.ID) == "" {
			continue
		}
		row.PenaltyID = penaltyID
		current, ok := out[penaltyID]
		if !ok || appealIsNewer(row, current) {
			out[penaltyID] = row
		}
	}
	return out
}

// penaltyOwnedBy 判断一条判罚是否属于某个用户（纯函数，便于单测）。
//
// 两条资格线，与玩家端契约一一对应：
//  1. 被判罚本人：penalties.user_id 就是操作人（聊天禁言走这条）；
//  2. 被判罚战队队长：判罚挂在战队上时，该队队长能看到全队的历史判罚。
//
// 普通队员看不到队伍的判罚：判罚是「队伍被怎么处理过」的记录，
// 让每个队员都能翻，等于把处罚历史摊给全队；队长是队伍对外唯一责任人。
func penaltyOwnedBy(row *myPenaltyRow, userID string, captainTeams map[string]bool) bool {
	if row == nil || strings.TrimSpace(userID) == "" {
		return false
	}
	if row.UserID != "" && row.UserID == userID {
		return true
	}
	return row.TeamID != "" && captainTeams[row.TeamID]
}

// ownedMyPenaltyRows 过滤出「属于我的判罚」（保持上游的倒序）。
//
// SQL 已经按 user_id / 队长队伍收窄，这里再过滤一次是防止查询条件
// 以后被改宽时把别人的判罚带进玩家接口（例如有人去掉 captain 条件、
// 或把 team_id 比较写成非空判断）；同时这套纯函数也是不接库的单测
// 唯一能钉住「本人 / 队长 / 无关人」三档的地方。
func ownedMyPenaltyRows(rows []myPenaltyRow, userID string, captainTeams map[string]bool) []myPenaltyRow {
	owned := make([]myPenaltyRow, 0, len(rows))
	for i := range rows {
		if penaltyOwnedBy(&rows[i], userID, captainTeams) {
			owned = append(owned, rows[i])
		}
	}
	return owned
}

// buildMyPenaltyViews 把判罚行与「最新申诉」拼成玩家端投影（纯函数）。
//
// latest 里没有的判罚 → appealStatus = "none"、不带 appealId：
// 「没有申诉」是正常状态，不是错误，前端不需要为它再补一次判空。
func buildMyPenaltyViews(rows []myPenaltyRow, latest map[string]myPenaltyAppealRow) []*MyPenaltyView {
	items := make([]*MyPenaltyView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		view := &MyPenaltyView{
			ID:              row.ID,
			Type:            row.Type,
			TypeLabel:       penaltyTypeLabel(row.Type),
			TournamentTitle: row.TournamentTitle,
			TeamName:        row.TeamName,
			Reason:          row.Reason,
			CreatedAt:       row.CreatedAt,
			RevokedAt:       row.RevokedAt,
			AppealStatus:    MyPenaltyAppealNone,
		}
		if appeal, ok := latest[row.ID]; ok {
			status := myPenaltyAppealStatus(appeal.Status)
			if status != MyPenaltyAppealNone {
				view.AppealStatus = status
				view.AppealID = appeal.ID
			}
		}
		items = append(items, view)
	}
	return items
}

// captainTeamIDsForUser 读出「该用户是队长」的战队 id。
//
// 只查 captain_id：普通队员不在玩家判罚的范围内（见 penaltyOwnedBy）；
// 用一次 Pluck 拿 id，后面拼 IN 与纯函数过滤都用同一份名单。
func (s *Service) captainTeamIDsForUser(userID string) ([]string, error) {
	ids := make([]string, 0, 4)
	err := s.DB.Model(&model.Team{}).
		Where("captain_id = ?", userID).
		Order("id").
		Pluck("id", &ids).Error
	return ids, err
}

// loadMyPenaltyRows 读出「我的判罚」：本人，或我当队长的战队。
//
// 用 user_id / team_id 在 SQL 里先收窄，而不是取全表再在 Go 里筛：
// 判罚表随赛季增长，一个 GET 不该把全站判罚读进内存。
//
// 这里不做 ::text 转换：user_id 来自登录态、teamIDs 来自 teams.id，
// 两边都是合法 uuid；把列转成 text 会让 user_id / team_id 上的索引失效，
// 在这个会随赛季增长的表上，一次个人时间线不该变成全表扫描。
func (s *Service) loadMyPenaltyRows(userID string, teamIDs []string) ([]myPenaltyRow, error) {
	rows := make([]myPenaltyRow, 0, 16)
	query := s.DB.Model(&model.Penalty{}).
		Select(myPenaltySelectColumns).
		Joins("LEFT JOIN tournaments ON tournaments.id = penalties.tournament_id").
		Joins("LEFT JOIN teams ON teams.id = penalties.team_id").
		Where("penalties.user_id = ?", userID)
	if len(teamIDs) > 0 {
		query = query.Or("penalties.team_id IN ?", teamIDs)
	}
	if err := query.
		Order("penalties.created_at DESC, penalties.id DESC").
		Limit(myPenaltyLimit).
		Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取判罚失败")
	}
	return rows, nil
}

// loadMyPenaltyAppeals 一次查出这些判罚的全部申诉。
//
// 只读最新状态需要的四列：申诉理由 / 证据 / 处理人不属于玩家判罚投影，
// 读出来既多余、又多一条「把别人的申诉正文带进这个接口」的泄露面。
//
// penaltyIDs 来自上一段查询的结果（penalties.id），一定是合法 uuid：
// 这里不做 ::text，保住 appeals.penalty_id 上的索引。
func (s *Service) loadMyPenaltyAppeals(penaltyIDs []string) ([]myPenaltyAppealRow, error) {
	if len(penaltyIDs) == 0 {
		return nil, nil
	}
	rows := make([]myPenaltyAppealRow, 0, len(penaltyIDs))
	if err := s.DB.Model(&model.Appeal{}).
		Select(`appeals.penalty_id,
			appeals.id,
			appeals.status,
			appeals.created_at`).
		Where("appeals.penalty_id IN ?", penaltyIDs).
		Order("appeals.created_at DESC, appeals.id DESC").
		Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取申诉状态失败")
	}
	return rows, nil
}

// MyPenalties 返回当前用户的判罚时间线（最新的在前）。
//
// userID 为空回 401：这个接口挂在 authRequired 下，服务层再兜一次，
// 内部脚本直接调用时也不会把「没传用户」当成「查全站」。
//
// 空结果回空切片而不是 nil：前端 toFixed / map 遍历时 nil 会被
// 序列化成 null，「没有判罚」不该让页面炸在空列表上。
func (s *Service) MyPenalties(userID string) ([]*MyPenaltyView, error) {
	id := strings.TrimSpace(userID)
	if id == "" {
		return nil, Unauthorized("请先登录")
	}
	if s == nil || s.DB == nil {
		return nil, databaseUnavailable()
	}

	teamIDs, err := s.captainTeamIDsForUser(id)
	if err != nil {
		return nil, ErrFromDB(err, "读取战队失败")
	}
	captainTeams := make(map[string]bool, len(teamIDs))
	for _, teamID := range teamIDs {
		captainTeams[teamID] = true
	}

	rows, err := s.loadMyPenaltyRows(id, teamIDs)
	if err != nil {
		return nil, err
	}
	owned := ownedMyPenaltyRows(rows, id, captainTeams)
	penaltyIDs := make([]string, 0, len(owned))
	for i := range owned {
		penaltyIDs = append(penaltyIDs, owned[i].ID)
	}

	appeals, err := s.loadMyPenaltyAppeals(penaltyIDs)
	if err != nil {
		return nil, err
	}
	return buildMyPenaltyViews(owned, latestAppealPerPenalty(appeals)), nil
}

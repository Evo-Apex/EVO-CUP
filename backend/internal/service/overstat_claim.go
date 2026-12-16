package service

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 选手自己填 Overstat 账号（2026-12-16 维护者定的）：个人资料里粘贴主页网址，管理员确认后绑定，
// 以前和以后的 ELO、个人数据都归到这个网站账号上。一个人最多 3 个（允许小号），几个号合成同一份。
//
// 编号在 Overstat 上是公开的，谁都能查到别人的，所以填了只是申请，要管理员确认。
// 绑定以后选手不能自己解除：不然打输了就能把小号甩掉，把分数抬回去。

// MaxOverstatAccounts 是一个网站账号最多绑几个 Overstat 账号。
const MaxOverstatAccounts = 3

const (
	overstatClaimPending  = "pending"
	overstatClaimRejected = "rejected"
	overstatBound         = "bound"
)

// overstatRefPattern 认主页网址（overstat.gg/player/1234567.名字/…）、「1234567.名字」和纯数字。
var overstatRefPattern = regexp.MustCompile(`^(?:(?:https?://)?(?:www\.)?overstat\.gg/player/)?(\d{1,10})(?:\.([^/?#]*))?(?:[/?#].*)?$`)

// parseOverstatRef 从选手粘贴的内容里取编号和名字（纯函数），名字可能没有。
func parseOverstatRef(raw string) (id, name string, err error) {
	found := overstatRefPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if found == nil {
		return "", "", BadRequest("没认出来。请粘贴 Overstat 选手主页的网址，例如 overstat.gg/player/1234567.名字")
	}
	name = found[2]
	if decoded, decodeErr := url.PathUnescape(name); decodeErr == nil {
		name = decoded
	}
	if runes := []rune(strings.TrimSpace(name)); len(runes) > 64 {
		name = string(runes[:64])
	}
	return found[1], strings.TrimSpace(name), nil
}

// OverstatAccountView 是个人资料里的一个 Overstat 账号。
type OverstatAccountView struct {
	ID         string `json:"id"` // 申请的 ID，已经绑定的是空
	OverstatID string `json:"overstatId"`
	Name       string `json:"name"`
	Status     string `json:"status"` // bound / pending / rejected
	Note       string `json:"note"`   // 没通过的原因
	overstatMatches
}

// overstatMatches 是某个编号在网站导入过的比赛里的记录，让选手和管理员看得出填没填对。
type overstatMatches struct {
	Events    int    `json:"events"`
	Games     int    `json:"games"`
	LastEvent string `json:"lastEvent"`
}

// OverstatClaimView 是后台待确认的一条。
type OverstatClaimView struct {
	OverstatAccountView
	UserID       string `json:"userId"`
	Username     string `json:"username"`
	Nickname     string `json:"nickname"`
	EAID         string `json:"eaId"`
	VerifyStatus string `json:"verifyStatus"`
	// SameName：Overstat 上的名字和他填的 EA ID 一样（不分大小写）。
	SameName bool `json:"sameName"`
	// BoundTo 不为空表示这个编号已经绑给了别人。
	BoundTo   string    `json:"boundTo"`
	CreatedAt time.Time `json:"createdAt"`
}

// loadOverstatMatches 查这些编号在导入过的比赛里打了几场、几局。
func (s *Service) loadOverstatMatches(ids []string) (map[string]overstatMatches, error) {
	out := make(map[string]overstatMatches, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []struct {
		ID            string
		Events, Games int
		LastEvent     string
	}
	if err := s.DB.Raw(`
		SELECT p->>'id' AS id, COUNT(DISTINCT i.id) AS events, SUM((p->>'games')::int) AS games,
		       (ARRAY_AGG(i.title ORDER BY i.played_at DESC))[1] AS last_event
		FROM overstat_imports i
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.data->'players') = 'array' THEN i.data->'players' ELSE '[]' END) p
		WHERE p->>'id' IN ? GROUP BY p->>'id'`, ids).Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取比赛记录失败")
	}
	for _, row := range rows {
		out[row.ID] = overstatMatches{Events: row.Events, Games: row.Games, LastEvent: row.LastEvent}
	}
	return out, nil
}

// MyOverstatAccounts 列出我绑定的、待确认的和没通过的 Overstat 账号。
func (s *Service) MyOverstatAccounts(user *model.User) ([]*OverstatAccountView, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	var bound []model.OverstatPlayer
	if err := s.DB.Where("user_id = ?", user.ID).Order("overstat_id").Find(&bound).Error; err != nil {
		return nil, ErrFromDB(err, "读取 Overstat 账号失败")
	}
	var claims []model.OverstatClaim
	if err := s.DB.Where("user_id = ?", user.ID).Order("created_at").Find(&claims).Error; err != nil {
		return nil, ErrFromDB(err, "读取 Overstat 账号失败")
	}
	views := make([]*OverstatAccountView, 0, len(bound)+len(claims))
	ids := make([]string, 0, cap(views))
	has := map[string]bool{}
	for _, p := range bound {
		has[p.OverstatID] = true
		ids = append(ids, p.OverstatID)
		views = append(views, &OverstatAccountView{OverstatID: p.OverstatID, Name: p.Name, Status: overstatBound})
	}
	for _, c := range claims {
		if has[c.OverstatID] {
			continue // 申请以后已经在导入时对上了
		}
		ids = append(ids, c.OverstatID)
		views = append(views, &OverstatAccountView{ID: c.ID, OverstatID: c.OverstatID, Name: c.Name, Status: c.Status, Note: c.Note})
	}
	matches, err := s.loadOverstatMatches(ids)
	if err != nil {
		return nil, err
	}
	for _, view := range views {
		view.overstatMatches = matches[view.OverstatID]
	}
	return views, nil
}

// AddOverstatAccount 选手提交一个 Overstat 账号，等管理员确认。没通过的可以再提交一次。
func (s *Service) AddOverstatAccount(user *model.User, raw string) error {
	if user == nil {
		return Unauthorized("请先登录")
	}
	id, name, err := parseOverstatRef(raw)
	if err != nil {
		return err
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		// 锁住自己这一行：连点两次也不会超过上限
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").First(&model.User{}, "id = ?", user.ID).Error; err != nil {
			return err
		}
		var player model.OverstatPlayer
		if err := tx.Where("overstat_id = ?", id).Limit(1).Find(&player).Error; err != nil {
			return err
		}
		if player.UserID == user.ID {
			return Conflict("这个账号已经绑定了")
		}
		if player.UserID != "" {
			return Conflict("这个 Overstat 账号已经绑定了别人，如果是你的，请联系管理员")
		}
		if player.Name != "" {
			name = player.Name // 比赛数据里的名字比网址里的准
		}
		var claims []model.OverstatClaim
		if err := tx.Where("user_id = ?", user.ID).Find(&claims).Error; err != nil {
			return err
		}
		bound, err := overstatIDsOf(tx, user.ID)
		if err != nil {
			return err
		}
		used := len(bound)
		claim := model.OverstatClaim{ID: uuid.NewString(), OverstatID: id, UserID: user.ID, CreatedAt: time.Now().UTC()}
		for _, c := range claims {
			if c.OverstatID == id {
				if c.Status == overstatClaimPending {
					return Conflict("这个账号已经提交过了，等管理员确认")
				}
				claim.ID = c.ID
				continue
			}
			if c.Status == overstatClaimPending && !containsString(bound, c.OverstatID) {
				used++
			}
		}
		if used >= MaxOverstatAccounts {
			return Conflict("最多绑定 %d 个 Overstat 账号", MaxOverstatAccounts)
		}
		claim.Name, claim.Status = name, overstatClaimPending
		// 先删再建：GORM 的 Save 会把空的 uuid 写成空串
		if err := tx.Where("overstat_id = ? AND user_id = ?", id, user.ID).Delete(&model.OverstatClaim{}).Error; err != nil {
			return err
		}
		return tx.Create(&claim).Error
	})
	if err != nil {
		return ErrFromDB(err, "提交失败")
	}
	return nil
}

// RemoveOverstatClaim 选手撤回待确认的、或删掉没通过的。已经绑定的不能自己解除。
func (s *Service) RemoveOverstatClaim(user *model.User, claimID string) error {
	if user == nil {
		return Unauthorized("请先登录")
	}
	if _, err := uuid.Parse(claimID); err != nil {
		return NotFound("这条申请已经不在了")
	}
	result := s.DB.Where("id = ? AND user_id = ?", claimID, user.ID).Delete(&model.OverstatClaim{})
	if result.Error != nil {
		return ErrFromDB(result.Error, "撤回失败")
	}
	if result.RowsAffected == 0 {
		return NotFound("这条申请已经不在了")
	}
	return nil
}

// OverstatClaims 列出待确认的申请，先提交的在前。
func (s *Service) OverstatClaims(actor *model.User) ([]*OverstatClaimView, error) {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return nil, err
	}
	var rows []struct {
		model.OverstatClaim
		Username, Nickname, EaID, VerifyStatus string
		BoundID, BoundTo                       string
	}
	if err := s.DB.Table("overstat_claims AS c").
		Select(`c.*, u.username, u.nickname, u.ea_id, u.verify_status,
		        COALESCE(p.user_id::text, '') AS bound_id, COALESCE(b.username, '') AS bound_to`).
		Joins("JOIN users u ON u.id = c.user_id").
		Joins("LEFT JOIN overstat_players p ON p.overstat_id = c.overstat_id").
		Joins("LEFT JOIN users b ON b.id = p.user_id").
		Where("c.status = ?", overstatClaimPending).Order("c.created_at").Scan(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取待确认的账号失败")
	}
	views := make([]*OverstatClaimView, 0, len(rows))
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		if row.BoundID == row.UserID {
			continue // 导入时已经对上了
		}
		ids = append(ids, row.OverstatID)
		views = append(views, &OverstatClaimView{
			OverstatAccountView: OverstatAccountView{ID: row.ID, OverstatID: row.OverstatID, Name: row.Name, Status: row.Status},
			UserID:              row.UserID, Username: row.Username, Nickname: row.Nickname, EAID: row.EaID, VerifyStatus: row.VerifyStatus,
			SameName: row.Name != "" && strings.EqualFold(row.Name, strings.TrimSpace(row.EaID)),
			BoundTo:  row.BoundTo, CreatedAt: row.CreatedAt,
		})
	}
	matches, err := s.loadOverstatMatches(ids)
	if err != nil {
		return nil, err
	}
	for _, view := range views {
		view.overstatMatches = matches[view.OverstatID]
	}
	return views, nil
}

// ReviewOverstatClaim 通过或驳回一条申请；通过就绑定并重算 ELO。
func (s *Service) ReviewOverstatClaim(actor *model.User, claimID string, approve bool, note string) error {
	if err := s.RequirePermissionForUser(actor, PermEloManage); err != nil {
		return err
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 200 {
		return BadRequest("原因最多 200 个字")
	}
	if _, err := uuid.Parse(claimID); err != nil {
		return NotFound("这条申请已经不在了")
	}
	var claim model.OverstatClaim
	if err := s.DB.First(&claim, "id = ? AND status = ?", claimID, overstatClaimPending).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("这条申请已经不在了")
		}
		return ErrFromDB(err, "读取申请失败")
	}
	label := claim.OverstatID
	if claim.Name != "" {
		label = claim.Name + "（" + claim.OverstatID + "）"
	}
	if !approve {
		now := time.Now().UTC()
		if err := s.DB.Model(&model.OverstatClaim{}).Where("id = ?", claim.ID).
			Updates(map[string]any{"status": overstatClaimRejected, "note": note, "reviewed_by": actor.ID, "reviewed_at": now}).Error; err != nil {
			return ErrFromDB(err, "驳回失败")
		}
		body := "你提交的 " + label + " 没有通过。"
		if note != "" {
			body += "原因：" + note
		}
		s.notify(claim.UserID, NotifyOverstatRejected, "Overstat 账号没有通过", body, "/profile#overstat")
		s.RecordAudit(actor, "elo.claim", "overstat_player", claim.OverstatID, "驳回绑定申请："+label)
		return nil
	}
	user, err := s.eloAccount(claim.UserID)
	if err != nil {
		return err
	}
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		var player model.OverstatPlayer
		if err := tx.Where("overstat_id = ?", claim.OverstatID).Limit(1).Find(&player).Error; err != nil {
			return err
		}
		if player.UserID != "" && player.UserID != user.ID {
			return Conflict("这个 Overstat 账号已经绑定了别人，先在「选手分数」里解除")
		}
		return bindOverstatAccount(tx, claim.OverstatID, claim.Name, user.ID, actor.ID)
	})
	if err != nil {
		return ErrFromDB(err, "绑定失败")
	}
	s.InvalidatePoints()
	s.notify(user.ID, NotifyOverstatBound, "Overstat 账号已绑定", label+" 的比赛成绩已经归到你的账号。", "/profile#overstat")
	s.RecordAudit(actor, "elo.claim", "overstat_player", claim.OverstatID, fmt.Sprintf("通过绑定申请：%s 绑定到 %s", label, user.Username))
	return nil
}

// approveOverstatClaimsOf 在选手资料审核通过时，把他待确认的 Overstat 账号一起通过。
// 某一个绑不上不影响其他的，原因返回给管理员看，那一条留在待确认里。
func (s *Service) approveOverstatClaimsOf(actor *model.User, userID string) []string {
	if s.RequirePermissionForUser(actor, PermEloManage) != nil {
		return nil // 没有 ELO 权限的审核员只审资料
	}
	var claims []model.OverstatClaim
	if err := s.DB.Where("user_id = ? AND status = ?", userID, overstatClaimPending).Order("created_at").Find(&claims).Error; err != nil {
		return []string{"读取 Overstat 账号失败"}
	}
	var problems []string
	for _, claim := range claims {
		if err := s.ReviewOverstatClaim(actor, claim.ID, true, ""); err != nil {
			problems = append(problems, claim.OverstatID+"："+err.Error())
		}
	}
	return problems
}

// bindOverstatAccount 把一个编号绑到网站账号并重算 ELO；三个入口（选手申请、后台手动、导入）守同样的规矩：
// 一个人最多 3 个，而且两个号不能在同一场比赛里都出现过。
func bindOverstatAccount(tx *gorm.DB, overstatID, name, userID, actorID string) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", eloRebuildLock).Error; err != nil {
		return err
	}
	bound, err := overstatIDsOf(tx, userID)
	if err != nil {
		return err
	}
	others := make([]string, 0, len(bound))
	for _, id := range bound {
		if id != overstatID {
			others = append(others, id)
		}
	}
	if len(others) >= MaxOverstatAccounts {
		return Conflict("这个账号已经绑了 %d 个 Overstat 账号，先解除一个", MaxOverstatAccounts)
	}
	if len(others) > 0 {
		var title string
		if err := tx.Raw(`
			SELECT i.title FROM overstat_imports i
			WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(i.data->'players') p WHERE p->>'id' = ?)
			  AND EXISTS (SELECT 1 FROM jsonb_array_elements(i.data->'players') p WHERE p->>'id' IN ?)
			LIMIT 1`, overstatID, others).Scan(&title).Error; err != nil {
			return err
		}
		if title != "" {
			return Conflict("这个号和已经绑定的号同时打过「%s」，不能是同一个人", title)
		}
	}
	row := model.OverstatPlayer{OverstatID: overstatID, Name: name, UserID: userID, BoundBy: actorID,
		Rating: scoring.EloInitRating, Best: scoring.EloInitRating, UpdatedAt: time.Now().UTC()}
	// 还没打过导入的比赛时没有这一行，先建上，以后导入按编号直接对上
	if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "overstat_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"user_id", "bound_by"})}).Create(&row).Error; err != nil {
		return err
	}
	if err := tx.Where("overstat_id = ? AND user_id = ?", overstatID, userID).Delete(&model.OverstatClaim{}).Error; err != nil {
		return err
	}
	return rebuildElo(tx)
}

// overstatIDsOf 列出一个网站账号绑定的编号。
func overstatIDsOf(tx *gorm.DB, userID string) ([]string, error) {
	var ids []string
	err := tx.Model(&model.OverstatPlayer{}).Where("user_id = ?", userID).Pluck("overstat_id", &ids).Error
	return ids, err
}

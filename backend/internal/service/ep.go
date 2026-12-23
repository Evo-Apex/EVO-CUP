package service

import (
	"database/sql"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// EPChange 仅供已验证过业务规则的服务调用。外部没有任意指定变更类型或冻结金额的接口。
type EPChange struct {
	UserID, Kind, Reference, Key, Reason, ActorID string
	AvailableDelta, FrozenDelta                   int64
}

const maxEP = 1<<53 - 1 // 浏览器可精确表示的整数上限

// EPUserMatch 仅返回复核账号必需的标识。精确匹配排在包含匹配前，避免同名用户干扰。
type EPUserMatch struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Nickname string `json:"nickname"`
}

func (s *Service) FindEPUsers(actor *model.User, keyword string) ([]EPUserMatch, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权管理 EP")
	}
	q := strings.ToLower(strings.TrimSpace(keyword))
	if utf8.RuneCountInString(q) > 64 {
		return nil, BadRequest("请填写账号、昵称或用户 ID")
	}
	items := make([]EPUserMatch, 0)
	var tx *gorm.DB
	if q == "" {
		// 波 P31：空关键词不再回 400——「账户与调整」进页即列最近有 EP 流水的
		// 20 个账号（运营打开就能看到真实数据），输入关键词才收窄。
		tx = s.DB.Raw(`SELECT u.id, u.username, u.nickname FROM users u
			JOIN (SELECT user_id, MAX(created_at) AS last_at FROM ep_entries GROUP BY user_id) a
				ON a.user_id = u.id
			ORDER BY a.last_at DESC
			LIMIT 20`)
	} else {
		tx = s.DB.Raw(`SELECT id, username, nickname FROM users
			WHERE id::text = ? OR strpos(lower(username), ?) > 0 OR strpos(lower(nickname), ?) > 0
			ORDER BY CASE WHEN id::text = ? THEN 0 WHEN lower(username) = ? THEN 1 WHEN lower(nickname) = ? THEN 2 ELSE 3 END,
				username, id
			LIMIT 20`, q, q, q, q, q, q)
	}
	err := tx.Scan(&items).Error
	return items, err
}

func epUUID(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && u != uuid.Nil && u.String() == id
}

func validateEPChange(c EPChange) error {
	if !epUUID(c.UserID) || c.ActorID != "" && !epUUID(c.ActorID) {
		return BadRequest("无效的 EP 账号或操作人")
	}
	if strings.TrimSpace(c.Kind) == "" || utf8.RuneCountInString(c.Kind) > 40 ||
		strings.TrimSpace(c.Key) == "" || utf8.RuneCountInString(c.Key) > 192 ||
		strings.TrimSpace(c.Reason) == "" || utf8.RuneCountInString(c.Reason) > 500 ||
		utf8.RuneCountInString(c.Reference) > 128 {
		return BadRequest("请检查 EP 流水的业务类型、编号和原因")
	}
	if c.AvailableDelta == 0 && c.FrozenDelta == 0 {
		return BadRequest("EP 变动不能为零")
	}
	return nil
}

func epBalances(a model.EPAccount, c EPChange) (int64, int64, error) {
	if c.AvailableDelta < -a.Available {
		return 0, 0, Conflict("可用 EP 不足")
	}
	if c.FrozenDelta < -a.Frozen {
		return 0, 0, Conflict("冻结 EP 不足")
	}
	if c.AvailableDelta > maxEP-a.Available || c.FrozenDelta > maxEP-a.Frozen ||
		a.Available+c.AvailableDelta+a.Frozen+c.FrozenDelta > maxEP {
		return 0, 0, BadRequest("EP 数量超出范围")
	}
	return a.Available + c.AvailableDelta, a.Frozen + c.FrozenDelta, nil
}

// ChangeEPTx 与订单等业务共用事务，调用方必须原样返回错误使整笔业务回滚。
// 同一 key 同内容的重试不会再次入账，业务方也应以订单状态或请求编号去重。
func (s *Service) ChangeEPTx(tx *gorm.DB, c EPChange) error {
	_, err := changeEPTx(tx, c)
	return err
}

// changeEPTx 同一选手串行变更；全局唯一键另外兜住跨选手误用同一请求编号。
func changeEPTx(tx *gorm.DB, c EPChange) (bool, error) {
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, fmt.Errorf("EP 变更必须在事务内调用")
	}
	if err := validateEPChange(c); err != nil {
		return false, err
	}
	var user model.User
	if err := tx.Select("id").Clauses(clause.Locking{Strength: "KEY SHARE"}).
		First(&user, "id = ?", c.UserID).Error; err != nil {
		return false, err
	}
	a := model.EPAccount{UserID: c.UserID}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&a).Error; err != nil {
		return false, err
	}
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&a).Error; err != nil {
		return false, err
	}
	var prior model.EPEntry
	q := tx.Where("key = ?", c.Key).Limit(1).Find(&prior)
	if q.Error != nil {
		return false, q.Error
	}
	if q.RowsAffected != 0 {
		if prior.UserID != c.UserID || prior.Reference != c.Reference || prior.Kind != c.Kind ||
			prior.ActorID != c.ActorID || prior.Reason != c.Reason ||
			prior.AvailableDelta != c.AvailableDelta || prior.FrozenDelta != c.FrozenDelta {
			return false, Conflict("该 EP 请求编号已用于其他操作")
		}
		return false, nil
	}
	available, frozen, err := epBalances(a, c)
	if err != nil {
		return false, err
	}
	entry := model.EPEntry{
		ID: uuid.NewString(), Key: c.Key, Kind: c.Kind, UserID: c.UserID, Reference: c.Reference,
		ActorID: c.ActorID, Reason: c.Reason, AvailableDelta: c.AvailableDelta, FrozenDelta: c.FrozenDelta,
		AvailableBefore: a.Available, FrozenBefore: a.Frozen, AvailableAfter: available, FrozenAfter: frozen,
	}
	q = tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "key"}}, DoNothing: true}).Create(&entry)
	if q.Error != nil {
		return false, q.Error
	}
	if q.RowsAffected != 1 {
		return false, Conflict("该 EP 请求编号已用于其他操作")
	}
	err = tx.Model(&a).Updates(map[string]any{"available": available, "frozen": frozen}).Error
	return err == nil, err
}

// 顶栏只读当前用户的余额快照，避免站点每分钟重复扫描永久流水。
type EPBalance struct {
	model.EPAccount
	CanManageEP bool `json:"canManageEP"`
}

func (s *Service) EPBalance(actor *model.User) (*EPBalance, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	b := &EPBalance{EPAccount: model.EPAccount{UserID: actor.ID}, CanManageEP: s.CanManageEP(actor)}
	err := s.DB.Where("user_id = ?", actor.ID).Limit(1).Find(&b.EPAccount).Error
	return b, err
}

type EPWallet struct {
	model.EPAccount
	Earned      int64           `json:"earned"`
	Spent       int64           `json:"spent"`
	CanManageEP bool            `json:"canManageEP"`
	Items       []model.EPEntry `json:"items"`
	Total       int64           `json:"total"`
}

// EPHistory 同一快照读取余额、累计数与当前页，避免一次响应中出现两种余额。
func (s *Service) EPHistory(actor *model.User, userID string, limit, offset int) (*EPWallet, error) {
	if actor == nil {
		return nil, Unauthorized("请先登录")
	}
	admin := s.CanManageEP(actor)
	if actor.ID != userID && !admin {
		return nil, Forbidden("无权查看其他选手的 EP")
	}
	if !epUUID(userID) {
		return nil, BadRequest("无效的账号")
	}
	if limit <= 0 {
		limit = 30
	}
	w := EPWallet{EPAccount: model.EPAccount{UserID: userID}, CanManageEP: admin, Items: []model.EPEntry{}}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		account := tx.Limit(1).Find(&w.EPAccount)
		if account.Error != nil {
			return account.Error
		}
		// 有流水的账号注销后，授权管理员仍能凭原账号 ID 核对历史记录。
		if actor.ID != userID && account.RowsAffected == 0 {
			var u model.User
			if err := tx.Select("id").First(&u, "id = ?", userID).Error; err != nil {
				return err
			}
		}
		var totals struct{ Total, Spent int64 }
		if err := tx.Model(&model.EPEntry{}).Where("user_id = ?", userID).
			Select("COUNT(*) AS total, COALESCE(SUM(-available_delta - frozen_delta) FILTER (WHERE kind IN ('shop_redeem','shop_refund')), 0) AS spent").
			Scan(&totals).Error; err != nil {
			return err
		}
		w.Total, w.Spent = totals.Total, totals.Spent
		w.Earned = w.Available + w.Frozen + w.Spent
		q := tx.Where("user_id = ?", userID).Order("created_at DESC, id DESC").Limit(min(limit, 100)).Offset(max(offset, 0))
		if !admin {
			q = q.Omit("actor_id")
		}
		return q.Find(&w.Items).Error
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	return &w, nil
}

type EPAdjustment struct {
	UserID    string `json:"userId"`
	Delta     int64  `json:"delta"`
	Reason    string `json:"reason"`
	RequestID string `json:"requestId"`
}

func (s *Service) AdjustEP(actor *model.User, in EPAdjustment) (*EPWallet, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权调整 EP")
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if !epUUID(in.RequestID) || in.Reason == "" || utf8.RuneCountInString(in.Reason) > 200 {
		return nil, BadRequest("请提供有效请求编号和 1～200 字的调整原因")
	}
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		changed, err := changeEPTx(tx, EPChange{
			UserID: in.UserID, Kind: "manual", Key: "manual:" + in.RequestID, Reference: in.RequestID,
			Reason: in.Reason, ActorID: actor.ID, AvailableDelta: in.Delta,
		})
		if err != nil || !changed {
			return err
		}
		svc := &Service{DB: tx}
		svc.RecordAudit(actor, "ep.adjust", "user", in.UserID, fmt.Sprintf("%+d EP，%s（%s）", in.Delta, in.Reason, in.RequestID))
		return svc.Notify(in.UserID, "ep_adjusted", "EP 调整", fmt.Sprintf("%+d EP，%s", in.Delta, in.Reason), "/store/ep")
	})
	if err != nil {
		return nil, err
	}
	return s.EPHistory(actor, in.UserID, 30, 0)
}

package service

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const metalMedal = "metal"

type PostReviewView struct {
	TournamentID string `json:"tournamentId"`
	Title        string `json:"title"`
	// Medal 是当前查看的勋章，SettledMedals 是本场已经结算过的勋章。
	Medal         string            `json:"medal"`
	SettledMedals []string          `json:"settledMedals"`
	Rows          []model.ReviewRow `json:"rows"`
	SettledAt     *time.Time        `json:"settledAt"`
	SettledBy     string            `json:"settledBy"`
	Missing       int               `json:"missing"`
	Version       string            `json:"version"`
}
type ReviewChange struct {
	Medal   string   `json:"medal"`
	Version string   `json:"version"`
	UserIDs []string `json:"userIds"`
	Action  string   `json:"action"`
	Reason  string   `json:"reason"`
	Note    string   `json:"note"`
}

func (s *Service) mayReview(actor *model.User, event string) error {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return err
	}
	if err := s.RequirePermissionForUser(actor, PermRegistrationsManage); err != nil {
		return err
	}
	if _, err := uuid.Parse(event); err != nil {
		return BadRequest("赛事编号无效")
	}
	return nil
}

// 不传勋章时按绿玩处理，兼容更新前打开的后台页面。
func reviewMedal(medal string) (string, error) {
	switch medal {
	case "", greenMedal:
		return greenMedal, nil
	case metalMedal:
		return metalMedal, nil
	}
	return "", BadRequest("赛后复核只发放绿玩和金属杯勋章")
}

func reviewSettlement(record *model.PostReview, medal string) *model.ReviewSettlement {
	if medal == metalMedal {
		return &record.Metal
	}
	return &record.Green
}

func loadReview(tx *gorm.DB, event, medal string, lock bool) (*model.PostReview, *PostReviewView, error) {
	var t model.Tournament
	query := tx.Select("id,title,status,kind,brand")
	// 同一场比赛的复核人串行写入，首次保存也锁住已存在的赛事行。
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	if err := query.First(&t, "id=?", event).Error; err != nil {
		return nil, nil, err
	}
	if t.Status != model.TStatusFinished || t.Brand != model.TBrandEvoCup || kindOrDefault(t.Kind) != model.KindOfficial {
		return nil, nil, BadRequest("仅支持已完赛的 EVO CUP 官方赛事")
	}
	var record model.PostReview
	if err := tx.Where("tournament_id=?", t.ID).Limit(1).Find(&record).Error; err != nil {
		return nil, nil, err
	}
	record.TournamentID = t.ID
	settled := reviewSettlement(&record, medal)
	out := &PostReviewView{TournamentID: t.ID, Title: t.Title, Medal: medal, SettledMedals: []string{}, SettledAt: settled.SettledAt, SettledBy: settled.SettledBy, Missing: settled.Missing}
	for _, kind := range []string{greenMedal, metalMedal} {
		if reviewSettlement(&record, kind).SettledAt != nil {
			out.SettledMedals = append(out.SettledMedals, kind)
		}
	}
	if settled.SettledAt != nil {
		out.Rows = settled.Results
		return &record, out, nil
	}
	if record.Tags == nil {
		record.Tags = map[string]model.ReviewTag{}
	}
	rows, missing, err := reviewRoster(tx, t.ID, medal)
	if err != nil {
		return nil, nil, err
	}
	out.Rows = rows
	out.Missing = missing
	// 同一账号在多队出场时不能通过另一队绕开取消资格或本场标记。
	ineligible := map[string]bool{}
	for _, row := range rows {
		if row.Outcome == "disqualified" && row.Games > 0 {
			ineligible[row.UserID] = true
		}
	}
	for i := range rows {
		row := &rows[i]
		if tag, ok := record.Tags[row.UserID]; ok {
			row.Tag = &tag
		}
		switch {
		case row.Outcome == "disqualified" || ineligible[row.UserID]:
			row.Outcome = "disqualified"
		case row.Games == 0:
			row.Outcome = "absent"
		case row.Tag != nil:
			row.Outcome = "excluded"
		case row.Held == "active":
			row.Outcome = "retained"
		case row.Held == "revoked":
			row.Outcome = "revoked"
		default:
			row.Outcome = "eligible"
		}
	}
	// 捕获名单、出场、勋章状态、标记和赛事版本。拒绝在旧确认框里结算新名单。
	body, err := json.Marshal(out)
	if err != nil {
		return nil, nil, err
	}
	out.Version = fmt.Sprintf("%d-%x", record.Revision, sha256.Sum256(body))
	return &record, out, nil
}

func (s *Service) GetPostReview(actor *model.User, event, medal string) (*PostReviewView, error) {
	if err := s.mayReview(actor, event); err != nil {
		return nil, err
	}
	medal, err := reviewMedal(medal)
	if err != nil {
		return nil, err
	}
	_, view, err := loadReview(s.DB, event, medal, false)
	return view, err
}

func (s *Service) changePostReview(actor *model.User, event, medal, version string, change func(*gorm.DB, *model.PostReview, *PostReviewView) error) error {
	if err := s.mayReview(actor, event); err != nil {
		return err
	}
	medal, err := reviewMedal(medal)
	if err != nil {
		return err
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		rec, view, err := loadReview(tx, event, medal, true)
		if err != nil {
			return err
		}
		if view.SettledAt != nil {
			return Conflict("本场已经结算，请在勋章管理中调整现有资格")
		}
		if version == "" || version != view.Version {
			return Conflict("出场名单、标记或勋章状态已变化，请刷新后重新确认")
		}
		if err := change(tx, rec, view); err != nil {
			return err
		}
		rec.Revision++
		return tx.Save(rec).Error
	})
}

func (s *Service) TagPostReview(actor *model.User, event string, in ReviewChange) error {
	return s.changePostReview(actor, event, in.Medal, in.Version, func(tx *gorm.DB, rec *model.PostReview, v *PostReviewView) error {
		in.Note = strings.TrimSpace(in.Note)
		if len(in.UserIDs) == 0 || len(in.UserIDs) > len(v.Rows) || utf8.RuneCountInString(in.Note) > 120 {
			return BadRequest("请核对选手名单，说明最多 120 字")
		}
		if in.Action != "clear" && in.Action != "mark" {
			return BadRequest("未知标记操作")
		}
		if in.Action == "mark" {
			switch in.Reason {
			case "触发防炸鱼", "阵容违规", "消极比赛", "违反赛事规则":
			case "其他":
				if in.Note == "" {
					return BadRequest("请填写标记原因")
				}
			default:
				return BadRequest("请选择违规类型")
			}
		}
		names := map[string]string{}
		for _, row := range v.Rows {
			names[row.UserID] = row.Username
		}
		for _, id := range in.UserIDs {
			name, ok := names[id]
			if !ok {
				return BadRequest("只能标记本场的选手，每人限选一次")
			}
			delete(names, id)
			var detail string
			if in.Action == "clear" {
				old, ok := rec.Tags[id]
				if !ok {
					return Conflict("该选手没有可撤销的违规标记")
				}
				delete(rec.Tags, id)
				detail = "撤销本场标记 · " + old.Reason
			} else {
				rec.Tags[id] = model.ReviewTag{Reason: in.Reason, Note: in.Note, Reviewer: actor.Username, UpdatedAt: time.Now().UTC()}
				detail = "标记本场 · " + in.Reason
			}
			if in.Note != "" {
				detail += " · " + in.Note
			}
			if err := medalAudit(tx, actor, "post_review."+in.Action, "tournament", v.TournamentID, detail+" · "+name+" · "+id); err != nil {
				return err
			}
		}
		return nil
	})
}

// grantReviewMedal 首次授予勋章。已有记录（含人工撤销过的）一律不覆盖，返回是否写入。
func grantReviewMedal(tx *gorm.DB, actor *model.User, medal, userID string, now time.Time) (bool, error) {
	var award any = &model.CommunityMedal{Kind: greenMedal, UserID: userID, Active: true, AwardedAt: now, ReviewerID: actor.ID}
	if medal == metalMedal {
		award = &model.MetalMedal{UserID: userID, Exempt: true, AwardedAt: now, ReviewerID: actor.ID}
	}
	result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(award)
	return result.RowsAffected == 1, result.Error
}

func (s *Service) SettlePostReview(actor *model.User, event, medal, version string) (int, error) {
	count := 0
	err := s.changePostReview(actor, event, medal, version, func(tx *gorm.DB, rec *model.PostReview, v *PostReviewView) error {
		now := time.Now().UTC()
		eligible := map[string]string{}
		played := false
		for _, row := range v.Rows {
			if row.Games > 0 {
				played = true
			}
			if row.Outcome == "eligible" {
				eligible[row.UserID] = row.Username
			}
		}
		if !played {
			return BadRequest("暂无可核实的出场记录，请先完善赛果和账号绑定")
		}
		// 稳定加锁顺序。其他赛事同时发章、或管理员刚撤销时，均不允许覆盖。
		ids := make([]string, 0, len(eligible))
		for id := range eligible {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		name, action, detail := "绿玩", "community_medal.green.award", "赛后授予绿玩"
		if v.Medal == metalMedal {
			name, action, detail = "金属杯勋章", "metal_medal.grant", "赛后颁发金属杯勋章并开启免审"
		}
		for _, id := range ids {
			granted, err := grantReviewMedal(tx, actor, v.Medal, id, now)
			if err != nil {
				return err
			}
			if !granted {
				return Conflict("选手持章状态已更新，请重新确认结算")
			}
			if err := medalAudit(tx, actor, action, "user", id, detail+" · "+eligible[id]+" · "+v.Title+" · "+v.TournamentID); err != nil {
				return err
			}
		}
		for i := range v.Rows {
			if v.Rows[i].Outcome == "eligible" {
				v.Rows[i].Outcome = "awarded"
				v.Rows[i].Held = "active"
			}
		}
		*reviewSettlement(rec, v.Medal) = model.ReviewSettlement{Missing: v.Missing, Results: v.Rows, SettledAt: &now, SettledBy: actor.Username}
		count = len(ids)
		return medalAudit(tx, actor, "post_review.settle", "tournament", v.TournamentID, fmt.Sprintf("确认结算 · %s · 新增%s %d 人", v.Title, name, count))
	})
	if err != nil {
		return 0, err
	}
	return count, nil
}

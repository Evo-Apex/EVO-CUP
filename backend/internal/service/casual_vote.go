package service

import (
	"errors"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 本文件是「开黑时间投票」（波 P8）：玩家投自己想在哪天、哪个时段打娱乐赛，
// 主办（staff / organizer / 持 casualVotes.manage 的人）看后台反馈页按热度开赛。
//
// 投票页只要求登录——投不投票是玩家的事；管不管票才是权限的事。
// 一人一（日期 × 时段）行：重复提交 upsert 备注，行数等于意愿格数。

// CasualVoteSlotInput 是前台投票入参。
type CasualVoteSlotInput struct {
	PlayDate string `json:"playDate"`
	Slot     string `json:"slot"`
	Note     string `json:"note"`
}

// AdminCasualVoteView 是后台反馈页的行：票面字段加投票人用户名。
type AdminCasualVoteView struct {
	ID        string    `json:"id"`
	UserID    string    `json:"userId"`
	Username  string    `json:"username"`
	PlayDate  string    `json:"playDate"`
	Slot      string    `json:"slot"`
	Note      string    `json:"note"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// CasualVoteCell 是公开热度表的一格：某天某时段几票。
type CasualVoteCell struct {
	PlayDate string `json:"playDate"`
	Slot     string `json:"slot"`
	Count    int64  `json:"count"`
}

// UpsertCasualVote 落一票：校验日期（今天起 90 天内）、时段白名单与备注长度，
// 同人同格重复提交只更新备注——投票是档期意愿，不是点赞计数器。
func (s *Service) UpsertCasualVote(user *model.User, in CasualVoteSlotInput) (*model.CasualVote, error) {
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	playDate := strings.TrimSpace(in.PlayDate)
	day, err := time.ParseInLocation("2006-01-02", playDate, time.Local)
	if err != nil {
		return nil, BadRequest("请选择投票日期")
	}
	today := time.Now().Truncate(24 * time.Hour)
	if day.Before(today) || day.After(today.AddDate(0, 0, 90)) {
		return nil, BadRequest("投票日期限今天起 90 天内")
	}
	slot := strings.TrimSpace(in.Slot)
	allowed := false
	for _, candidate := range model.CasualVoteSlots {
		if candidate == slot {
			allowed = true
			break
		}
	}
	if !allowed {
		return nil, BadRequest("时段不在白名单内")
	}
	note := strings.TrimSpace(in.Note)
	if len([]rune(note)) > 200 {
		return nil, BadRequest("备注最多 200 个字符")
	}

	var existing model.CasualVote
	err = s.DB.First(&existing, "user_id = ? AND play_date = ? AND slot = ?", user.ID, playDate, slot).Error
	switch {
	case err == nil:
		existing.Note = note
		if err := s.DB.Save(&existing).Error; err != nil {
			return nil, ErrFromDB(err, "保存投票失败")
		}
		return &existing, nil
	case errors.Is(err, gorm.ErrRecordNotFound):
		// 新票。
	default:
		return nil, ErrFromDB(err, "读取投票失败")
	}
	row := &model.CasualVote{
		ID:        uuid.NewString(),
		UserID:    user.ID,
		PlayDate:  playDate,
		Slot:      slot,
		Note:      note,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	if err := s.DB.Create(row).Error; err != nil {
		return nil, ErrFromDB(err, "保存投票失败")
	}
	return row, nil
}

// CasualVoteSummary 是公开热度表：按（日期 × 时段）聚票，前台画档期热力用。
func (s *Service) CasualVoteSummary() ([]CasualVoteCell, error) {
	// 波 P102：make 而不是 var——投票表空（或当天没人投）时 nil slice
	// 序列化成 JSON null，前端热度表 data.items.length 直接炸
	// （P100 收藏榜同形态全库扫荡）。
	rows := make([]CasualVoteCell, 0)
	err := s.DB.Model(&model.CasualVote{}).
		Select("play_date, slot, COUNT(*) AS count").
		Where("play_date >= ?", time.Now().Truncate(24*time.Hour).Format("2006-01-02")).
		Group("play_date, slot").
		Order("play_date ASC, slot ASC").
		Scan(&rows).Error
	if err != nil {
		return nil, ErrFromDB(err, "读取投票热度失败")
	}
	return rows, nil
}

// CasualVoteThreshold 返回当前办赛线（设置键 casual_vote.threshold，缺键 60）：
// summary 回包带着它，前台画「到线提示」、后台标「符合办赛时间段」共用一个数。
func (s *Service) CasualVoteThreshold() int {
	if s == nil || s.DB == nil {
		return casualVoteThresholdDefault
	}
	var row model.Setting
	if err := s.DB.Where("key = ?", SettingCasualVoteThreshold).First(&row).Error; err != nil {
		return casualVoteThresholdDefault
	}
	return parseCasualVoteThreshold(row.Value)
}

// MyCasualVotes 是当前登录者的票：前台高亮自己投过的格子用。
func (s *Service) MyCasualVotes(user *model.User) ([]*model.CasualVote, error) {
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	// 波 P102：make 而不是 var——没投过票的用户 Find 零行留 nil，
	// {"items": null} 会让前台高亮循环炸（P100 同形态）。
	rows := make([]*model.CasualVote, 0)
	if err := s.DB.Where("user_id = ?", user.ID).
		Order("play_date ASC, slot ASC").
		Find(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取我的投票失败")
	}
	return rows, nil
}

// AdminCasualVotes 是后台反馈页全量票面：按日期、时段、提交时间排，主办顺着看。
func (s *Service) AdminCasualVotes() ([]*AdminCasualVoteView, error) {
	var rows []model.CasualVote
	if err := s.DB.Preload("User").
		Order("play_date ASC, slot ASC, created_at ASC").
		Find(&rows).Error; err != nil {
		return nil, ErrFromDB(err, "读取娱乐赛投票失败")
	}
	out := make([]*AdminCasualVoteView, 0, len(rows))
	for i := range rows {
		row := rows[i]
		username := ""
		if row.User != nil {
			username = row.User.Username
		}
		out = append(out, &AdminCasualVoteView{
			ID:        row.ID,
			UserID:    row.UserID,
			Username:  username,
			PlayDate:  row.PlayDate,
			Slot:      row.Slot,
			Note:      row.Note,
			CreatedAt: row.CreatedAt,
			UpdatedAt: row.UpdatedAt,
		})
	}
	return out, nil
}

// AdminDeleteCasualVote 删一票：开完赛主办清行用，闸是 casualVotes.manage。
func (s *Service) AdminDeleteCasualVote(actor *model.User, id string) error {
	if err := s.RequirePermissionForUser(actor, PermCasualVotesManage); err != nil {
		return err
	}
	if _, err := uuid.Parse(id); err != nil {
		return NotFound("投票不存在")
	}
	res := s.DB.Delete(&model.CasualVote{}, "id = ?", id)
	if res.Error != nil {
		return ErrFromDB(res.Error, "删除投票失败")
	}
	if res.RowsAffected == 0 {
		return NotFound("投票不存在")
	}
	return nil
}

// AdminBulkDeleteCasualVotes 批量删票：后台反馈页底部「删所选 / 清空」用。
// 闸与单删同一把 casualVotes.manage；uuid 形状坏的 id 直接进 failed 不碰库。
func (s *Service) AdminBulkDeleteCasualVotes(actor *model.User, ids []string) (int64, []string, error) {
	if err := s.RequirePermissionForUser(actor, PermCasualVotesManage); err != nil {
		return 0, nil, err
	}
	if len(ids) == 0 {
		return 0, nil, BadRequest("至少选一票")
	}
	var deleted int64
	// 波 P102：make 而不是 var——全部删成功时 failed 留 nil，
	// {"failed": null} 进后台回包（P100 同形态）。
	failed := make([]string, 0)
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, err := uuid.Parse(id); err != nil {
			failed = append(failed, id)
			continue
		}
		res := s.DB.Delete(&model.CasualVote{}, "id = ?", id)
		if res.Error != nil {
			return deleted, failed, ErrFromDB(res.Error, "删除投票失败")
		}
		deleted += res.RowsAffected
	}
	return deleted, failed, nil
}

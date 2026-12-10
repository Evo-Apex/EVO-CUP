package service

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 观战（Spectator）是与参赛完全分流的第二通道：
//   POST   /api/tournaments/:id/spectate              登录用户申请观战（自动通过，每场 100 人上限）
//   GET    /api/tournaments/:id/spectate              我的观战状态 + 观战人数 + 房间码（仅 approved）
//   DELETE /api/tournaments/:id/spectate              撤回观战申请
//   GET    /api/admin/tournaments/:id/spectators      后台观战名单
//
// 房间码只对 approved 且「赛事已解锁 + 房主已填码」的用户下发；其余一律返回空串 + 提示文案，
// 避免未通过审核的人从观战通道旁路拿到比赛房间。

const (
	// spectatorCapacity 是单场观战人数上限（按 approved 计数）。
	spectatorCapacity = 100
	// spectatorAdminLimit 是后台观战名单单次返回上限，防止极端赛事故障时拖垮后台。
	spectatorAdminLimit = 500
	// SpectatorStatusNone 是「当前用户尚未申请」的接口态，不是数据库取值。
	SpectatorStatusNone = "none"
)

// NotifySpectatorApproved 是观战申请通过的站内通知类型。
const NotifySpectatorApproved = "spectator_approved"

// SpectatorView 是 GET /api/tournaments/:id/spectate 的响应。
// status 为 none 时表示当前用户还没有观战申请（撤回后为 withdrawn，可重新申请）。
type SpectatorView struct {
	Status           string `json:"status"`
	SpectatorCount   int    `json:"spectatorCount"`
	RoomCodeUnlocked bool   `json:"roomCodeUnlocked"`
	RoomCode         string `json:"roomCode"`
	RoomCodeMessage  string `json:"roomCodeMessage"`
}

// SpectatorApplyResult 是 POST /api/tournaments/:id/spectate 的响应。
type SpectatorApplyResult struct {
	Status         string `json:"status"`
	SpectatorCount int    `json:"spectatorCount"`
}

// SpectatorAdminItem 是后台观战名单的一行：只暴露昵称 / EA ID / 头像等公开信息。
type SpectatorAdminItem struct {
	ID        string                `json:"id"`
	UserID    string                `json:"userId"`
	Username  string                `json:"username"`
	EAID      string                `json:"eaId"`
	AvatarURL string                `json:"avatarUrl"`
	Status    model.SpectatorStatus `json:"status"`
	CreatedAt time.Time             `json:"createdAt"`
	UpdatedAt time.Time             `json:"updatedAt"`
}

// ApplyForSpectator 申请观战：自动通过，每场最多 spectatorCapacity 人。
// 已经 approved 的重复申请是幂等的；withdrawn 会被重新激活；rejected 不允许重复申请。
func (s *Service) ApplyForSpectator(user *model.User, tournamentRef string) (*SpectatorApplyResult, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	ref := strings.TrimSpace(tournamentRef)
	if ref == "" {
		return nil, BadRequest("缺少赛事标识")
	}

	var (
		tournament model.Tournament
		result     *SpectatorApplyResult
		approvedAt time.Time
	)
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		// 锁住赛事行把同一场的并发申请串行化：容量判断与插入不会互相插队。
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id::text = ? OR slug = ?", ref, ref).
			First(&tournament).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("赛事不存在")
		}
		if err != nil {
			return err
		}
		var participantCount int64
		if err := tx.Table("registrations").
			Joins("JOIN team_members ON team_members.team_id = registrations.team_id").
			Where("registrations.tournament_id = ? AND team_members.user_id = ?", tournament.ID, user.ID).
			Count(&participantCount).Error; err != nil {
			return err
		}
		if err := AuthorizeSpectatorApply(int(participantCount)); err != nil {
			return err
		}

		var existing model.SpectatorApplication
		err = tx.Where("tournament_id = ? AND user_id = ?", tournament.ID, user.ID).
			First(&existing).Error
		switch {
		case err == nil:
			switch existing.Status {
			case model.SpectatorApproved:
				count, countErr := countSpectators(tx, tournament.ID)
				if countErr != nil {
					return countErr
				}
				result = &SpectatorApplyResult{
					Status:         string(model.SpectatorApproved),
					SpectatorCount: count,
				}
				return nil
			case model.SpectatorRejected:
				return Conflict("观战申请已被拒绝，暂时无法重复申请")
			}
		case !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		count, err := countSpectators(tx, tournament.ID)
		if err != nil {
			return err
		}
		if count >= spectatorCapacity {
			return Conflict("本场观战名额已满（上限 %d 人）", spectatorCapacity)
		}

		now := time.Now().UTC()
		if existing.ID == "" {
			entry := &model.SpectatorApplication{
				ID:           uuid.NewString(),
				TournamentID: tournament.ID,
				UserID:       user.ID,
				Status:       model.SpectatorApproved,
				CreatedAt:    now,
				UpdatedAt:    now,
			}
			if err := tx.Create(entry).Error; err != nil {
				return ErrFromDB(err, "提交观战申请失败")
			}
		} else {
			// withdrawn → approved：复用同一行，保证 (tournament_id, user_id) 永远唯一。
			if err := tx.Model(&model.SpectatorApplication{}).
				Where("id = ?", existing.ID).
				Updates(map[string]any{"status": model.SpectatorApproved}).Error; err != nil {
				return ErrFromDB(err, "更新观战申请失败")
			}
		}

		result = &SpectatorApplyResult{
			Status:         string(model.SpectatorApproved),
			SpectatorCount: count + 1,
		}
		approvedAt = now
		return nil
	})
	if err != nil {
		return nil, err
	}

	// 通知在事务提交后写：静默失败不影响申请结果。
	if !approvedAt.IsZero() {
		body := fmt.Sprintf("「%s」观战申请已通过，开赛前 %d 分钟可在赛事详情页查看房间号。",
			tournament.Title, int(checkinCutoff.Minutes()))
		if s.roomCodeUnlocked(&tournament) {
			body = fmt.Sprintf("「%s」观战申请已通过，房间码已解锁，可在赛事详情页查看。", tournament.Title)
		}
		s.notify(user.ID, NotifySpectatorApproved, "观战申请已通过", body, "/tournaments/"+tournament.ID)
	}
	return result, nil
}

// SpectatorState 返回当前用户的观战状态、观战人数与房间码可见性。
// 未申请时 status 为 none；房间码只对 approved 且已解锁、已填码的用户下发。
func (s *Service) SpectatorState(user *model.User, tournamentRef string) (*SpectatorView, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	tournament, err := s.loadTournament(tournamentRef)
	if err != nil {
		return nil, err
	}

	status := SpectatorStatusNone
	var application model.SpectatorApplication
	err = s.DB.Where("tournament_id = ? AND user_id = ?", tournament.ID, user.ID).
		First(&application).Error
	switch {
	case err == nil:
		status = string(application.Status)
	case !errors.Is(err, gorm.ErrRecordNotFound):
		return nil, err
	}

	count, err := countSpectators(s.DB, tournament.ID)
	if err != nil {
		return nil, err
	}

	unlocked := s.roomCodeUnlocked(tournament)
	code, message := spectatorRoomCode(tournament, status == string(model.SpectatorApproved), unlocked)
	return &SpectatorView{
		Status:           status,
		SpectatorCount:   count,
		RoomCodeUnlocked: unlocked,
		RoomCode:         code,
		RoomCodeMessage:  message,
	}, nil
}

// WithdrawSpectator 撤回观战申请；已撤回时保持幂等，不影响观战人数。
func (s *Service) WithdrawSpectator(user *model.User, tournamentRef string) error {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return Unauthorized("请先登录")
	}
	tournament, err := s.loadTournament(tournamentRef)
	if err != nil {
		return err
	}

	var application model.SpectatorApplication
	err = s.DB.Where("tournament_id = ? AND user_id = ?", tournament.ID, user.ID).
		First(&application).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("尚未提交观战申请")
	}
	if err != nil {
		return err
	}

	switch application.Status {
	case model.SpectatorWithdrawn:
		return nil
	case model.SpectatorRejected:
		return Conflict("观战申请已被拒绝，无需撤回")
	}

	if err := s.DB.Model(&model.SpectatorApplication{}).
		Where("id = ?", application.ID).
		Updates(map[string]any{"status": model.SpectatorWithdrawn}).Error; err != nil {
		return ErrFromDB(err, "撤回观战申请失败")
	}
	return nil
}

// AdminTournamentSpectators 返回某场赛事的全部观战申请（含已撤回 / 已拒绝，便于后台留痕）。
func (s *Service) AdminTournamentSpectators(tournamentRef string) ([]*SpectatorAdminItem, error) {
	tournament, err := s.loadTournament(tournamentRef)
	if err != nil {
		return nil, err
	}

	rows := make([]model.SpectatorApplication, 0, 16)
	if err := s.DB.Preload("User").
		Where("tournament_id = ?", tournament.ID).
		Order("CASE status WHEN 'approved' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, created_at DESC").
		Limit(spectatorAdminLimit).
		Find(&rows).Error; err != nil {
		return nil, err
	}

	items := make([]*SpectatorAdminItem, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		item := &SpectatorAdminItem{
			ID:        row.ID,
			UserID:    row.UserID,
			Status:    row.Status,
			CreatedAt: row.CreatedAt,
			UpdatedAt: row.UpdatedAt,
		}
		if row.User != nil {
			item.Username = row.User.Username
			item.EAID = row.User.EAID
			item.AvatarURL = row.User.AvatarURL
		}
		items = append(items, item)
	}
	return items, nil
}

// countSpectators 统计某场赛事已通过的观战人数；撤回与拒绝不占名额。
func countSpectators(db *gorm.DB, tournamentID string) (int, error) {
	var count int64
	if err := db.Model(&model.SpectatorApplication{}).
		Where("tournament_id = ? AND status = ?", tournamentID, model.SpectatorApproved).
		Count(&count).Error; err != nil {
		return 0, err
	}
	return int(count), nil
}

// approvedSpectatorsForTeams 统计「这些队伍的在籍成员」里已通过本场观战的人数。
//
// 用于观战 / 参赛互斥的正向检查：报名前先看队里有没有人已经占了观战席位，
// 有就整队拒绝，否则同一个人可以既以观战身份进房、又以选手身份拿房间码。
func (s *Service) approvedSpectatorsForTeams(tournamentID, teamID string) (int, error) {
	var count int64
	err := s.DB.Table("spectator_applications").
		Joins("JOIN team_members ON team_members.user_id = spectator_applications.user_id").
		Where("spectator_applications.tournament_id = ? AND spectator_applications.status = ? AND team_members.team_id = ?",
			tournamentID, model.SpectatorApproved, teamID).
		Count(&count).Error
	if err != nil {
		return 0, err
	}
	return int(count), nil
}

// spectatorRoomCode 是房间码的唯一出口：
// 非 approved 一律空；未解锁或房主没填码时也只给提示文案，绝不泄露房间码。
func spectatorRoomCode(t *model.Tournament, approved, unlocked bool) (string, string) {
	if !approved || t == nil {
		return "", ""
	}
	if !unlocked {
		return "", fmt.Sprintf("房间码将在开赛前 %d 分钟解锁", int(checkinCutoff.Minutes()))
	}
	code := strings.TrimSpace(t.RoomCode)
	if code == "" {
		return "", "房主尚未填写房间码，请稍后刷新"
	}
	return code, ""
}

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

// 本文件是「战队审核」与后台战队管理的业务用例：
//
//	POST   /api/admin/teams                    后台代建战队（初始 approved）
//	PATCH  /api/admin/teams/:id                后台改资料 / 改审核结论
//	DELETE /api/admin/teams/:id                后台硬删战队
//
// 战队名/缩写要进记分表与直播画面，所以建队后要先过赛事组审核。
//
// 文件名里的 apply 是历史遗留：这里原来还有「申请制入队」（玩家申请、队长审批），
// 2026-12-15 整套删掉了，入队只走队长发的邀请（转会邀请、战队页邀请）。
// 旧申请记录留在 team_applications 表里，删战队 / 删用户时照样清理。

// 战队审核结论里备注的长度上限。
const teamVerifyNoteMax = 300

// 通知类型：前端按 type 选图标与文案，上线后不要再改值。
const (
	// NotifyTeamApplication 是已删掉的入队申请发的通知（队长收到新申请 / 玩家收到结果）；
	// 不再产生，留着值只为在通知列表里把旧通知滤掉。
	NotifyTeamApplication = "team_application"
	NotifyTeamVerify      = "team_verify" // 战队审核结论
)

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
	if err := s.RequireAdminAccess(actor); err != nil {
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
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	if patch.VerifyStatus != nil || patch.VerifyNote != nil {
		if err := s.RequirePermissionForUser(actor, PermTeamsManage); err != nil {
			return nil, err
		}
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
		columns, verifyChanged, err = adminTeamPatchColumns(&locked, patch, actor.ID, now)
		if err != nil {
			return err
		}
		if len(columns) == 0 {
			return nil
		}
		verifyChanged = verifyChanged || (columns["verify_note"] != nil && locked.VerifyStatus == model.VerifyNone)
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
	case model.VerifyNone:
		if note := strings.TrimSpace(team.VerifyNote); note != "" {
			s.notify(team.CaptainID, NotifyTeamVerify, "请补充战队资料",
				"「"+team.Name+"」需要补充资料："+note+"。修改战队资料并保存后将重新提交审核。", "/teams/"+team.ID)
		}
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
// 有 EP 参赛依赖的战队先阻止硬删。其余战队删除时一并清理失去归属的报名与成绩。
func (s *Service) DeleteTeamByAdmin(actor *model.User, teamID string) error {
	if err := s.RequireAdminAccess(actor); err != nil {
		return err
	}
	id := strings.TrimSpace(teamID)
	if id == "" {
		return NotFound("战队不存在")
	}
	var team *model.Team
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var err error
		team, err = lockTeamForDeletion(tx, id)
		if err != nil {
			return err
		}
		if err := guardEPTeamDeletion(tx, team.ID); err != nil {
			return err
		}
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
			{"落点", &model.LandingPick{}, "team_id = ?", []any{team.ID}},
			{"单局成绩", &model.MatchResult{}, "team_id = ?", []any{team.ID}},
			{"雇佣兵关系", &model.MercenaryContract{}, "team_id = ?", []any{team.ID}},
		}
		for _, item := range cleanups {
			if err := tx.Where(item.where, item.args...).Delete(item.model).Error; err != nil {
				return E(500, "internal", "清理%s失败：%v", item.label, err)
			}
		}
		if err := tx.Where("id = ?", team.ID).Delete(&model.Team{}).Error; err != nil {
			return err
		}
		// 后台删队同样对齐队长的角色列（与 DeleteTeamByAdmin 的用户侧版本一致）。
		return s.syncCaptainRole(tx, team.CaptainID)
	})
	if err != nil {
		return ErrFromDB(err, "删除战队失败")
	}
	// 战队没了，队长要能收到一句准信，否则他的战队页只是安静地变空。
	s.notify(team.CaptainID, NotifyTeamVerify, "战队已解散",
		"「"+team.Name+"」已被赛事组解散，相关报名与成绩一并清除。", "/teams")
	return nil
}

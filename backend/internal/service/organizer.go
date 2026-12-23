package service

import (
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「组织者（主播 / 爱好者）自助办赛」的服务层。
//
// 背景：办赛申请审核通过时会创建一条 draft 赛事，CreatedBy = 申请人
// （见 tournament_application.go），但 /api/admin/* 的路由全站只放行 staff，
// 组织者因此连自己申请下来的那场都改不了。这里把「谁能管理哪场赛事」抽成
// 一个纯函数，并给组织者开一条只作用于本人赛事的更新通道；
// 状态、参赛门槛、来源与计分参数这类需要全站统一口径的字段仍然只有 staff 能改。

// AuthorizeTournamentManage 判断 actor 能否管理赛事 t。
//
// 规则分三档：
//   - admin / maintainer：全站赛事都能管，与 /api/admin/* 的 staff 口径保持一致；
//   - organizer：只能管自己申请办赛创建的那一场（t.CreatedBy == actor.ID）；
//   - 其它角色：一律拒绝，哪怕他恰好是赛事的 CreatedBy。
//
// 单独抽成纯函数是为了不起数据库就能断言权限矩阵；返回 *AppError 可直接映射成 HTTP 状态码。
func AuthorizeTournamentManage(actor *model.User, t *model.Tournament) error {
	if actor == nil || actor.ID == "" {
		return Unauthorized("请先登录")
	}
	// t 为 nil 只可能是调用方漏了 loadTournament；按「不存在」处理，避免后面读 CreatedBy 空指针。
	if t == nil {
		return NotFound("赛事不存在")
	}
	if IsStaff(actor) {
		return nil
	}
	if actor.Role == model.RoleOrganizer {
		if t.CreatedBy == actor.ID {
			return nil
		}
		// 文案要点明「自己的」：组织者最容易误以为拿到 organizer 角色就能管全站赛事。
		return Forbidden("只能管理自己申请办赛的赛事")
	}
	return Forbidden("仅管理员、维护员或主办人可执行此操作")
}

// staffOnlyPatchFields 返回 patch 里被修改的后台专属字段（JSON 字段名）。
//
// 这几类字段不能下放给组织者：
//   - status：报名 / 报名截止 / 进行中 / 完赛的切换会影响全站列表与报名时序；
//   - minAverageElo / eloEnabled / eloWeight：谁能报名、算不算 ELO、系数多少，由后台统一设定；
//   - kind：官方 / 社区来源决定列表分组与筛选口径，组织者只能办社区赛，
//     放开就等于允许自助「转正」成官方赛事；
//   - matchPointThreshold / killsCapPerMatch：计分口径必须全站统一，不能由单场主办人自定；
//   - rewardType / rewards：奖励由后台统一填写，主办人不能自己许诺。
//
// 返回请求里的原始字段名（而非数据库列名），这样 403 文案能直接指到客户端传错的那个 key。
func staffOnlyPatchFields(patch TournamentPatch) []string {
	var fields []string
	if patch.Status != nil {
		fields = append(fields, "status")
	}
	if patch.MinAverageElo != nil {
		fields = append(fields, "minAverageElo")
	}
	if patch.Kind != nil {
		fields = append(fields, "kind")
	}
	if patch.MatchPointThreshold != nil {
		fields = append(fields, "matchPointThreshold")
	}
	if patch.KillsCapPerMatch != nil {
		fields = append(fields, "killsCapPerMatch")
	}
	if patch.EloEnabled != nil {
		fields = append(fields, "eloEnabled")
	}
	if patch.EloWeight != nil {
		fields = append(fields, "eloWeight")
	}
	if patch.RewardType != nil {
		fields = append(fields, "rewardType")
	}
	if patch.Rewards != nil {
		fields = append(fields, "rewards")
	}
	return fields
}

// OrganizerTournaments 返回某用户创建的全部赛事（组织者工作台「我的赛事」）。
//
// 直接按 created_by 查，而不是按角色判断：一个用户被降级 / 升级后，
// 他历史上申请通过的赛事归属不应该跟着角色漂移。列表按开赛时间倒序，
// 让最近排期的场次排在最前，与后台赛事列表的时间口径保持一致。
//
// 视图统一复用 TournamentDetail：确认数、轮次、冠军等派生字段只在这里维护一份，
// 组织者看到的数字和公开详情页永远一致。某场详情生成失败时直接返回错误，
// 而不是静默跳过 —— 否则工作台会「少一场」，组织者却以为赛事被删了。
func (s *Service) OrganizerTournaments(userID string) ([]*TournamentView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var tournaments []model.Tournament
	if err := s.DB.Where("created_by = ?", userID).
		Order("starts_at DESC").
		Find(&tournaments).Error; err != nil {
		return nil, err
	}
	views := make([]*TournamentView, 0, len(tournaments))
	for i := range tournaments {
		view, _, err := s.TournamentDetail(tournaments[i].ID, userID)
		if err != nil {
			return nil, err
		}
		views = append(views, view)
	}
	return views, nil
}

// UpdateOrganizerTournament 是组织者更新自己赛事的入口。
//
// 与 UpdateTournament 的区别只有两点：先按 CreatedBy 判权，再把后台专属字段
// 明确拒绝（403）而不是静默丢弃 —— 静默丢弃会让前端提示「已保存」，实际却没改，
// 是比报错更难排查的坑。staff 走同一入口时行为与后台 PATCH 完全一致。
func (s *Service) UpdateOrganizerTournament(actor *model.User, id string, patch TournamentPatch) (*TournamentView, error) {
	if patch.MetalExemptionEnabled != nil || patch.GreenExemptionEnabled != nil {
		return nil, Forbidden("勋章免审仅可由赛事后台配置")
	}
	if patch.CaptainQQGroup != nil {
		return nil, Forbidden("请在赛事管理后台设置队长 QQ 群号")
	}
	t, err := s.loadTournament(id)
	if err != nil {
		return nil, err
	}
	if err := AuthorizeTournamentManage(actor, t); err != nil {
		return nil, err
	}
	if !IsStaff(actor) {
		if fields := staffOnlyPatchFields(patch); len(fields) > 0 {
			return nil, Forbidden("状态、参赛门槛、来源、奖励与计分参数由后台统一管理：%s", strings.Join(fields, "、"))
		}
	}
	// 委托给后台同一套更新逻辑：校验、报名截止时间重算、缓存失效与 SSE publish 都不重复实现。
	return s.UpdateTournament(actor.ID, t.ID, patch)
}

// ---------------------------------------------------------------------------
// 波 P7：队长申办通道（captain.tournaments.* 自动授权键驱动）
// ---------------------------------------------------------------------------

// authorizeOrgTournament 在 AuthorizeTournamentManage 之上补一档队长：
// 赛事是本人创的（CreatedBy），且 /me/permissions 里有 captain.tournaments.manage
// （带队的真队长由 applyCaptainGrants 自动授予）。staff / organizer 老口径不变。
func (s *Service) authorizeOrgTournament(actor *model.User, t *model.Tournament) error {
	err := AuthorizeTournamentManage(actor, t)
	if err == nil {
		return nil
	}
	if actor != nil && t != nil && t.CreatedBy == actor.ID &&
		s.PermissionsForUser(actor)[PermCaptainTournamentsManage] {
		return nil
	}
	return err
}

// loadOrgTournament 读赛事并过队长 / 组织者 / staff 闸。
func (s *Service) loadOrgTournament(actor *model.User, id string) (*model.Tournament, error) {
	var t model.Tournament
	if err := s.DB.First(&t, "id = ?", id).Error; err != nil {
		return nil, NotFound("赛事不存在")
	}
	if err := s.authorizeOrgTournament(actor, &t); err != nil {
		return nil, err
	}
	return &t, nil
}

// CreateOrganizerTournament 是队长 / 组织者的申办入口（POST /api/organizer/tournaments）。
//
// 资格三档：staff（admin / maintainer / 自建 staff 角色）全开；organizer 全开；
// 其余角色要持有 captain.tournaments.create——带队的真队长自动拿（波 P7）。
// 队长申办只开两种模式（爸爸 2026-12-19 口径）：娱乐模式与竞技场，
// 来源固定社区赛，等于不给队长自助「转正」成官方赛的口子。
// 建完直接开报名：队长申办跳过办赛申请审核流，draft 状态前台看不见、
// 也邀不了队，所以当场翻 registering。
func (s *Service) CreateOrganizerTournament(user *model.User, in CreateTournamentInput) (*TournamentView, error) {
	if in.MetalExemptionEnabled || in.GreenExemptionEnabled {
		return nil, Forbidden("勋章免审仅可由赛事后台配置")
	}
	if in.CaptainQQGroup != "" {
		return nil, Forbidden("请在赛事管理后台设置队长 QQ 群号")
	}
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	captainPath := false
	if !IsStaff(user) && user.Role != model.RoleOrganizer {
		if !s.PermissionsForUser(user)[PermCaptainTournamentsCreate] {
			return nil, Forbidden("仅管理员、维护员、组织者或持有申办权限的战队队长可办赛")
		}
		if in.Mode != string(model.ModeCasual) && in.Mode != string(model.ModeArena) {
			return nil, BadRequest("队长申办只开放娱乐模式与竞技场")
		}
		// 波 P9：队长档没有赛制选择——场次写死 1，前端弹窗也不给选。
		in.TotalMatches = 1
		in.Kind = string(model.KindCommunity)
		captainPath = true
	}
	view, err := s.CreateTournament(user.ID, in)
	if err != nil {
		return nil, err
	}
	if captainPath && view != nil && view.Status == string(model.TStatusDraft) {
		if err := s.DB.Model(&model.Tournament{}).
			Where("id = ?", view.ID).
			Update("status", model.TStatusRegistering).Error; err != nil {
			return nil, ErrFromDB(err, "开放报名失败")
		}
		s.InvalidateTournaments(view.ID)
		view.Status = string(model.TStatusRegistering)
	}
	// 波 P16：队长申办通道建完赛把自己的战队静默报进去（波 P11 第 7 条从
	// CreateTournament 挪到这里）——队长建赛不用自己邀请自己；管理员 / 维护员
	// 在后台建赛时创建者往往只是工作人员，不再自动塞队。
	if captainPath && view != nil {
		var created model.Tournament
		if err := s.DB.First(&created, "id = ?", view.ID).Error; err == nil {
			s.autoRegisterCaptainTeam(&created, user.ID)
		}
	}
	return view, nil
}

// OrganizerRegistrations 是队长 / 组织者读自己赛事报名列表：归属闸 + 后台同一查询。
func (s *Service) OrganizerRegistrations(actor *model.User, tournamentID string) ([]*AdminRegistrationView, error) {
	if _, err := s.loadOrgTournament(actor, tournamentID); err != nil {
		return nil, err
	}
	return s.AdminRegistrations(tournamentID)
}

// OrganizerRegisterTeam 是队长邀请队伍进自己赛事：归属闸换掉 registrations.manage，
// 名额 / 复活 / 通知副作用走后台同一条核；成功后给被邀队队长发铃铛。
func (s *Service) OrganizerRegisterTeam(actor *model.User, tournamentID, teamID, slot string) (*AdminRegistrationView, error) {
	t, err := s.loadOrgTournament(actor, tournamentID)
	if err != nil {
		return nil, err
	}
	view, err := s.adminRegisterTeam(actor, t.ID, teamID, slot)
	if err != nil {
		return nil, err
	}
	if view != nil && strings.TrimSpace(teamID) != "" {
		if captainID := s.teamCaptainID(teamID); captainID != "" {
			slotLabel := "正赛"
			if slot == model.RegSlotSubstitute {
				slotLabel = "替补"
			}
			s.notify(
				captainID,
				NotifyTournamentInvite,
				"受邀参加「"+t.Title+"」",
				"主办人把你们的队放进了参赛名单（"+slotLabel+"赛位），进赛事页确认阵容或处理邀请。",
				"/tournaments/"+t.ID,
			)
		}
	}
	return view, nil
}

// OrganizerRegistrationAction 单条报名动作（审核 / 移出 / 恢复 / 替补顶上）的队长通道。
func (s *Service) OrganizerRegistrationAction(actor *model.User, registrationID, action, note string) (*AdminRegistrationView, error) {
	var reg model.Registration
	if err := s.DB.Select("id, tournament_id").First(&reg, "id = ?", registrationID).Error; err != nil {
		return nil, NotFound("报名不存在")
	}
	if _, err := s.loadOrgTournament(actor, reg.TournamentID); err != nil {
		return nil, err
	}
	return s.adminRegistrationAction(actor, reg.ID, action, note)
}

// OrganizerRegistrationBulkAction 批量动作的队长通道：逐条归属校验后进后台同一条核。
func (s *Service) OrganizerRegistrationBulkAction(actor *model.User, ids []string, action, note string) ([]*AdminRegistrationView, []BulkFailure, error) {
	var regs []model.Registration
	if len(ids) > 0 {
		if err := s.DB.Select("id, tournament_id").Where("id IN ?", ids).Find(&regs).Error; err != nil {
			return nil, nil, ErrFromDB(err, "读取报名失败")
		}
	}
	tourIDs := make([]string, 0, len(regs))
	for _, reg := range regs {
		tourIDs = append(tourIDs, reg.TournamentID)
	}
	checked := make(map[string]bool, len(tourIDs))
	for _, tourID := range tourIDs {
		if checked[tourID] {
			continue
		}
		checked[tourID] = true
		if _, err := s.loadOrgTournament(actor, tourID); err != nil {
			return nil, nil, err
		}
	}
	return s.adminRegistrationBulkAction(actor, ids, action, note)
}

// OrganizerBulkDeleteRegistrations 移出 / 删除报名的队长通道：逐条归属校验后走后台批量核。
func (s *Service) OrganizerBulkDeleteRegistrations(actor *model.User, ids []string) ([]BulkResult, error) {
	var regs []model.Registration
	if len(ids) > 0 {
		if err := s.DB.Select("id, tournament_id").Where("id IN ?", ids).Find(&regs).Error; err != nil {
			return nil, ErrFromDB(err, "读取报名失败")
		}
	}
	checked := make(map[string]bool, len(regs))
	for _, reg := range regs {
		if checked[reg.TournamentID] {
			continue
		}
		checked[reg.TournamentID] = true
		if _, err := s.loadOrgTournament(actor, reg.TournamentID); err != nil {
			return nil, err
		}
	}
	return s.bulkDelete(actor, "registrations", ids)
}

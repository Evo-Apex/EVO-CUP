package service

import (
	"errors"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 本文件是后台「报名管理」的服务层：把人工调整报名状态（取消资格 / 移出报名 / 恢复）
// 收成一个入口，并保证它与选手侧退赛共用同一套名额规则。
//
// 为什么把状态迁移单独抽成纯函数 planRegistrationTransition：
//   - 「状态怎么变、要不要重新查名额」是这条业务里唯一的真规则，
//     抽出来就能用表驱动单测钉死全部组合，不需要为了跑测试起一个 Postgres；
//   - 名额副作用（分配器、候补重排、通知）留在用例里，纯函数既不读库也不碰 Redis。

// RegistrationAction 是后台对一条报名可执行的动作。
type RegistrationAction string

const (
	// ActionDisqualify 取消资格：违规、代打、弃赛等人工判罚，队伍失去名额且不再候补。
	ActionDisqualify RegistrationAction = "disqualify"
	// ActionWithdraw 移出报名：等价于管理员代队长退赛，同样释放名额。
	ActionWithdraw RegistrationAction = "withdraw"
	// ActionRestore 恢复报名：撤销上面两种处理，按当前名额决定回到正选还是候补。
	ActionRestore RegistrationAction = "restore"
	// ActionPromoteSubstitute 替补顶上：替补赛位晋升为正赛，向分配器要一个空位；
	// 正队没来（被取消资格 / 移出 / 没到）腾出位置后用它把替补扶上位。
	ActionPromoteSubstitute RegistrationAction = "promote-substitute"
	// 以下三个是审核动作（波 L）：低段位赛要人工过队长的报名材料。
	// 审核维度独立于名额口径：approve 才占位、reject 释放占位、request-info 不动占位。
	ActionReviewApprove     RegistrationAction = "review-approve"
	ActionReviewReject      RegistrationAction = "review-reject"
	ActionReviewRequestInfo RegistrationAction = "review-request-info"
	// 以下两个是圈定动作（波 P23 池化报名）：报名先进池子（pending），
	// 管理员事后圈名单——select 进名单（分配器判位，满了落候补）、
	// bench 移回池子（释放名额，候补自动递补）。防炸鱼就是「先别选那支高分队」。
	ActionSelect RegistrationAction = "select"
	ActionBench  RegistrationAction = "bench"
)

// 后台报名操作的通知类型。
//
// 为什么不直接在 notification.go 的常量表里加：那份清单归别处维护，这里只声明本文件用到的两个新值。
// 取值沿用 "registration_*" 前缀，前端通知铃铛对未知类型会原样回显（不会错标成别的类型），
// 后续在铃铛的类型字典里补两条中文即可。
const (
	notifyRegistrationDisqualified = "registration_disqualified"        // 后台取消资格
	notifyRegistrationWithdrawn    = "registration_withdrawn"           // 后台移出报名
	notifyRegistrationReviewAppr   = "registration_review_approved"     // 审核通过
	notifyRegistrationReviewRej    = "registration_review_rejected"     // 审核驳回
	notifyRegistrationReviewInfo   = "registration_review_info_request" // 要求补充材料
	notifyRegistrationSelected     = "registration_selected"            // 圈进名单（波 P23）
	notifyRegistrationBenched      = "registration_benched"             // 移回池子（波 P23）
)

// registrationActionNoteMax 是备注的字符上限。
//
// 备注会原样拼进站内通知正文（notificationBodyMax = 280 字），这里先收窄：
// 让「工作人员的说明」整段可见，而不是被截断成半句话。
const registrationActionNoteMax = 120

// normalizeRegistrationAction 校验动作取值，容忍大小写与首尾空白。
// 返回中文错误：这句话会直接回给后台前端，运营看得懂才有意义。
func normalizeRegistrationAction(raw string) (RegistrationAction, error) {
	action := RegistrationAction(strings.ToLower(strings.TrimSpace(raw)))
	switch action {
	case ActionDisqualify, ActionWithdraw, ActionRestore, ActionPromoteSubstitute,
		ActionReviewApprove, ActionReviewReject, ActionReviewRequestInfo,
		ActionSelect, ActionBench:
		return action, nil
	default:
		return "", BadRequest("未知的报名操作：%s（可选 disqualify / withdraw / restore / promote-substitute / review-approve / review-reject / review-request-info / select / bench）", strings.TrimSpace(raw))
	}
}

// RegistrationActionLabel 返回动作的中文名。
// handler 拼审计摘要、前端提示都复用它，避免同一个动作在两处写成不同的中文。
func RegistrationActionLabel(action RegistrationAction) string {
	switch action {
	case ActionDisqualify:
		return "取消资格"
	case ActionWithdraw:
		return "移出报名"
	case ActionRestore:
		return "恢复报名"
	case ActionPromoteSubstitute:
		return "替补顶上"
	case ActionReviewApprove:
		return "审核通过"
	case ActionReviewReject:
		return "审核驳回"
	case ActionReviewRequestInfo:
		return "要求补充材料"
	case ActionSelect:
		return "入选名单"
	case ActionBench:
		return "移回池子"
	default:
		return string(action)
	}
}

// registrationStatusLabel 把报名状态翻成中文，只用于错误与提示文案。
func registrationStatusLabel(status model.RegistrationStatus) string {
	switch status {
	case model.RegPending:
		// 波 P23：池化报名后 pending 的语义是「在池子等圈定」，
		// 审核闸赛事的 pending 也在池子里（审核只是附加维度）。
		return "在池子"
	case model.RegConfirmed:
		return "已确认"
	case model.RegWaitlist:
		return "候补中"
	case model.RegDisqualified:
		return "已取消资格"
	case model.RegWithdrawn:
		return "已退赛"
	default:
		return string(status)
	}
}

// planRegistrationTransition 计算一次状态迁移的落点。
//
// 返回值：
//   - next：迁移后的目标状态；
//   - needSlotCheck：这次迁移是否需要重新向名额系统要位置（只有 restore 需要）；
//   - err：业务错误，直接映射 HTTP 状态码。
//
// 三条规则刻意写得很直白：
//  1. disqualify / withdraw 是「单向」动作，除了已经处在目标状态（409，避免误点两次）以外都放行；
//  2. restore 只接 withdrawn / disqualified：pending 还没审、confirmed 本来就占着名额、
//     waitlist 还在队列里，恢复它们都没有语义，一律 409；
//  3. restore 的目标取决于名额：capacity > 0 且已满则进候补，否则回正选。
//     capacity <= 0 按「不限名额」处理 —— 历史数据里 MaxTeams 可能是 0，
//     那种情况下把人卡进候补比放进来更糟。
func planRegistrationTransition(
	current model.RegistrationStatus,
	action RegistrationAction,
	confirmedCount, capacity int,
) (next model.RegistrationStatus, needSlotCheck bool, err error) {
	switch action {
	case ActionDisqualify:
		if current == model.RegDisqualified {
			return current, false, Conflict("该报名已经是「已取消资格」状态，无需重复操作")
		}
		return model.RegDisqualified, false, nil

	case ActionWithdraw:
		if current == model.RegWithdrawn {
			return current, false, Conflict("该报名已经是「已退赛」状态，无需重复操作")
		}
		return model.RegWithdrawn, false, nil

	case ActionRestore:
		switch current {
		case model.RegWithdrawn, model.RegDisqualified:
			// 合法起点，落到下面按名额决定去向。
		default:
			return current, false, Conflict(
				"只有已退赛或已取消资格的报名可以恢复（当前状态：%s）",
				registrationStatusLabel(current),
			)
		}
		if capacity > 0 && confirmedCount >= capacity {
			return model.RegWaitlist, true, nil
		}
		return model.RegConfirmed, true, nil

	case ActionPromoteSubstitute:
		// 替补本身必须在「报名有效」的三种状态里；已退赛 / 已取消资格的替补没有顶上的语义。
		switch current {
		case model.RegPending, model.RegConfirmed, model.RegWaitlist:
		default:
			return current, false, Conflict(
				"只有待审核 / 已确认 / 候补中的替补可以顶上（当前状态：%s）",
				registrationStatusLabel(current),
			)
		}
		// 名额交给分配器实时判：正队没腾出位置就是满的，Reserve 会回 waitlist / 满。
		return current, true, nil

	case ActionSelect:
		// 波 P23 圈定：池子里 / 候补里的队进最终名单。名额同样交给分配器实时判
		// （满了落候补），plan 只负责把非法起点拦在门外。
		switch current {
		case model.RegPending, model.RegWaitlist:
		default:
			return current, false, Conflict(
				"只有池子里或候补中的报名可以入选名单（当前状态：%s）",
				registrationStatusLabel(current),
			)
		}
		return model.RegConfirmed, true, nil

	case ActionBench:
		// 波 P23 圈定：正选 / 候补移回池子。释放名额走 removing 分支
		// （正选被移会触发候补自动递补），plan 这里不碰分配器。
		switch current {
		case model.RegConfirmed, model.RegWaitlist:
		default:
			return current, false, Conflict(
				"只有已确认或候补中的报名可以移回池子（当前状态：%s）",
				registrationStatusLabel(current),
			)
		}
		return model.RegPending, false, nil

	default:
		return current, false, BadRequest("未知的报名操作")
	}
}

// countConfirmedRegistrations 统计某场赛事当前的已确认队伍数。
// 波 P24 起只数非单人：单人报名抢 SoloCap、队伍报名抢公开队伍名额，
// 两套名额各数各的——不然单人满员后队伍圈定会被单人正选顶死进候补。
// 用 COUNT 而不是读分配器快照：判定的基准必须是「数据库里真实的状态」，
// 分配器只是它的运行期镜像，服务重启后还要靠数据库重建。
func (s *Service) countConfirmedRegistrations(tournamentID string) (int, error) {
	var count int64
	err := s.DB.Model(&model.Registration{}).
		Where("tournament_id = ? AND status = ? AND solo = ?", tournamentID, model.RegConfirmed, false).
		Count(&count).Error
	return int(count), err
}

// AdminRegistrationAction 是后台对单条报名的状态调整（取消资格 / 移出报名 / 恢复）。
//
// 时序与选手侧 WithdrawFromTournament 保持一致：先动名额系统、再落数据库、最后补通知与广播。
// 这样做的原因是名额系统（Redis Lua）才是容量的唯一裁判，
// 如果先改数据库再发现名额系统不可用，就会留下「库里说移出、Redis 里还占着位置」的脏状态。
func (s *Service) AdminRegistrationAction(actor *model.User, registrationID, action, note string) (*AdminRegistrationView, error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	return s.adminRegistrationAction(actor, registrationID, action, note)
}

// adminRegistrationAction 是去掉后台闸的核：/api/organizer/* 的队长通道在
// 路由层用「赛事归属 + captain.tournaments.manage」把过关后才进这里（波 P7）。
func (s *Service) adminRegistrationAction(actor *model.User, registrationID, action, note string) (*AdminRegistrationView, error) {
	normalized, err := normalizeRegistrationAction(action)
	if err != nil {
		return nil, err
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > registrationActionNoteMax {
		return nil, BadRequest("备注最多 %d 个字符", registrationActionNoteMax)
	}

	registrationID = strings.TrimSpace(registrationID)
	if registrationID == "" {
		return nil, NotFound("报名不存在")
	}
	var reg model.Registration
	err = s.DB.Preload("Team").First(&reg, "id = ?", registrationID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("报名不存在")
	}
	if err != nil {
		return nil, err
	}

	t, err := s.loadTournament(reg.TournamentID)
	if err != nil {
		return nil, err
	}
	// 赛事结束后名次与积分已经封存，再改报名只会让榜单和名单对不上。
	if t.Status == model.TStatusFinished {
		return nil, Conflict("已结束的赛事不能再调整报名")
	}

	// 审核动作（波 L）不走 planRegistrationTransition：名额后果由审核语义自己定
	// （approve 占位 / reject 释放 / request-info 不动），单独一条路径更清楚。
	if isReviewRegistrationAction(normalized) {
		return s.applyRegistrationReview(actor, t, &reg, normalized, note)
	}

	confirmedCount, err := s.countConfirmedRegistrations(t.ID)
	if err != nil {
		return nil, err
	}
	next, needSlotCheck, err := planRegistrationTransition(reg.Status, normalized, confirmedCount, publicTeamCapacity(t))
	if err != nil {
		return nil, err
	}

	// 波 P25：solo / mixed 形态的 select / restore 不走分配器——单人不进分配器，
	// 混合形态队伍与单人共用总人数池，容量按数据库数实时判：
	// 队伍占 3 人、单人占 1 人，塞得下进正选、塞不下落候补。
	if (normalized == ActionSelect || normalized == ActionRestore) && entryModeOf(t) != EntryTeams {
		teamConfirmed, soloConfirmed, err := confirmedEntryBreakdown(s, t.ID)
		if err != nil {
			return nil, err
		}
		cost := 1
		if !reg.Solo {
			cost = 3
		}
		used := usedEntryCapacity(t, teamConfirmed, soloConfirmed)
		if used+cost <= entryPublicCapacity(t) {
			next = model.RegConfirmed
		} else {
			next = model.RegWaitlist
		}
		needSlotCheck = false
	}

	previous := reg.Status
	// 波 P23 select：候补队列里的队先摘出队列再要位——Reserve 对已注册的队伍
	// 是幂等返回既有状态，不先摘掉，名额空出来它也升不上正选。
	if normalized == ActionSelect && previous == model.RegWaitlist && !reg.Solo && s.Alloc != nil {
		if _, allocErr := s.Alloc.Remove(s.ctx(), t.ID, reg.TeamID); allocErr != nil && !errors.Is(allocErr, lobby.ErrNotRegistered) {
			return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
		}
	}

	// restore / select 是「把队伍重新塞回名额系统」的动作。
	// 先让分配器原子判位，再用它的结论覆盖 plan 的结果：
	// plan 看的是数据库快照，分配器看的是实时容量，两者冲突时以能真正防止超卖的一方为准。
	slotReserved := false
	if needSlotCheck && s.Alloc != nil {
		outcome, allocErr := s.Alloc.Reserve(s.ctx(), t.ID, reg.TeamID, publicTeamCapacity(t))
		if allocErr != nil {
			return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
		}
		slotReserved = true
		if outcome.Status == lobby.StatusWaitlist {
			next = model.RegWaitlist
		} else {
			next = model.RegConfirmed
		}
	}

	// 原来占着位置的队伍被移出时必须通知名额系统：
	// 正选被移出会触发候补自动递补，候补被移出则只是从队列里摘掉（不会递补）。
	// 波 P25：mixed 形态的队位也不走分配器（总人数池），释放走统一递补。
	promoted := ""
	occupiedSlot := previous == model.RegConfirmed || previous == model.RegWaitlist
	// bench（移回池子）与判罚移出同一性质：正选被移同样触发候补自动递补。
	releasing := next == model.RegDisqualified || next == model.RegWithdrawn || normalized == ActionBench
	if occupiedSlot && releasing && !reg.Solo && entryModeOf(t) == EntryTeams && s.Alloc != nil {
		teamID, allocErr := s.Alloc.Remove(s.ctx(), t.ID, reg.TeamID)
		if allocErr != nil && !errors.Is(allocErr, lobby.ErrNotRegistered) {
			return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
		}
		promoted = teamID
	}
	// 位释放（波 P24/P25）：单人位与 mixed 队位不走分配器，候补队列统一递补
	// （按提交顺序，塞得下谁算谁）。
	if (reg.Solo || entryModeOf(t) == EntryMixed) && occupiedSlot && releasing {
		if promotedID := s.promoteNextRegistration(t, reg.ID); promotedID != "" {
			promoted = promotedID
		}
	}

	// 候补位次先置 0，事务提交后统一重排。
	updates := map[string]any{"status": next, "waitlist_pos": 0}
	// 工作人员备注（波 M5）：移出 / 取消资格 / 恢复这类非审核动作也允许带备注，
	// 写进 review_note 让队长面板能显示「移出说明」；通知与判罚账本各自还会再带一份。
	if note != "" {
		updates["review_note"] = note
	}
	// 替补顶上同时把赛位翻回正赛：名额已经向分配器要到，slot 留在 substitute
	// 会让列表继续显示「替补」且下次 promote 再白要一次位置。
	if normalized == ActionPromoteSubstitute {
		updates["slot"] = model.RegSlotMain
	}

	if err := s.DB.Transaction(func(tx *gorm.DB) error {
		return tx.Model(&model.Registration{}).Where("id = ?", reg.ID).Updates(updates).Error
	}); err != nil {
		// 事务失败就把刚才对名额系统做的改动倒回去，尽量不留半截状态。
		// 补偿本身也只尽力而为：真正的一致性由下次 HydrateFromDB 兜底。
		if s.Alloc != nil {
			if slotReserved {
				_, _ = s.Alloc.Remove(s.ctx(), t.ID, reg.TeamID)
			} else if occupiedSlot && releasing {
				_, _ = s.Alloc.Reserve(s.ctx(), t.ID, reg.TeamID, publicTeamCapacity(t))
			}
		}
		return nil, ErrFromDB(err, "更新报名状态失败")
	}

	reg.Status = next
	reg.WaitlistPos = 0

	// 事务提交后再补副作用：递补、候补重排、缓存失效、通知、SSE 广播。
	// 任何一项失败都不该把已经落库的状态回滚，所以全部走「尽力而为 + 内部记日志」。
	if promoted != "" {
		s.markPromoted(t.ID, promoted, time.Now().UTC())
	}
	// 候补位次是队列的镜面：只要这次操作动了队列（恢复进候补、从候补里摘人、
	// bench 正选触发递补），就要按分配器的真实顺序重排一次，
	// 否则列表里会出现两个「第 2 位」。
	if next == model.RegWaitlist || (previous == model.RegWaitlist && releasing) || promoted != "" || reg.Solo {
		s.syncWaitlistPositions(t.ID)
	}
	s.InvalidateTournaments(t.ID)
	s.notifyRegistrationAction(t, &reg, normalized, next, note)
	s.publishTournament(t.ID)

	// 判罚总账：取消资格 / 移出报名是「对这支队发生过的惩罚」，记进统一时间线。
	// 为什么不在这里处理 restore：撤销判罚必须留下「谁撤的、什么时候撤」，
	// 那是后台的显式动作（AdminRevokePenalty），不能由一次恢复报名自动抹掉事实。
	// 写账失败只记日志，绝不回滚上面已经提交的报名状态 —— 名额系统也已经动过了。
	switch normalized {
	case ActionDisqualify, ActionWithdraw:
		penaltyType := model.PenaltyWithdraw
		if normalized == ActionDisqualify {
			penaltyType = model.PenaltyDisqualify
		}
		_ = s.recordPenalty(actor, PenaltyInput{
			Type:         penaltyType,
			TournamentID: t.ID,
			TeamID:       reg.TeamID,
			Reason:       note,
		})
	}

	return s.adminRegistrationView(t, &reg), nil
}

// adminRegistrationView 取回调整后的最新视图。
//
// 优先复用 AdminRegistrations 里那一条：它与后台列表用的是同一个组装函数
// （含阵容、QQ、积分名次），前端拿到后可以直接替换列表行，不会出现两套字段。
func (s *Service) adminRegistrationView(t *model.Tournament, reg *model.Registration) *AdminRegistrationView {
	views, err := s.AdminRegistrations(t.ID)
	if err == nil {
		for _, view := range views {
			if view.ID == reg.ID {
				return view
			}
		}
	}
	// 兜底：列表刚写成功就查不到属于异常情况，这时按相同结构手工拼一条，
	// 至少让前端能正常关闭对话框，而不是白屏等一个 500。
	rv := s.registrationView(reg, true)
	return &AdminRegistrationView{
		RegistrationView:    *rv,
		TournamentID:        t.ID,
		TournamentTitle:     t.Title,
		RosterVerifications: s.rosterVerifyBriefs(rv.Roster),
	}
}

// BulkFailure 是批量动作里单条失败的记录。
//
// 只带 id 与一句人话：批量操作的失败原因千差万别（已结束、状态冲突、名额系统繁忙），
// 前端要做的只是把它们列进「以下 N 条没处理成功」的清单，不需要错误码分级。
type BulkFailure struct {
	ID      string `json:"id"`
	Message string `json:"message"`
}

// registrationBulkMax 是一次批量动作能处理的最大条数。
//
// 为什么设上限：每条都要动一次名额系统（Redis）并各自重排候补、写通知、广播 SSE，
// 100 条大约是一次运营自查的合理批量；再大就会把一次 HTTP 请求拖成十几秒，
// 前端超时后重试又会对同一批数据重复施压。
const registrationBulkMax = 100

// normalizeRegistrationIDs 清洗批量动作的 id 列表：去空、去重、查上限。
//
// 为什么先去重再判上限：运营从列表里勾选时很难避免重复（翻页后重新勾、Ctrl+A 再补选），
// 去重后的条数才是「真正要处理几支队伍」，用它判上限才不会误伤。
func normalizeRegistrationIDs(ids []string) ([]string, error) {
	unique := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return nil, BadRequest("请至少选择一条报名")
	}
	if len(unique) > registrationBulkMax {
		return nil, BadRequest("一次最多处理 %d 条", registrationBulkMax)
	}
	return unique, nil
}

// bulkFailureMessage 把单条失败的错误翻成可以直接展示的文案。
//
// 业务错误（*AppError）自带中文原因，原样透出；
// 其它错误一律换成通用话术 —— 数据库/驱动层的原始报错既看不懂，也不该出现在运营界面。
func bulkFailureMessage(err error) string {
	if err == nil {
		return ""
	}
	var appErr *AppError
	if errors.As(err, &appErr) && appErr.Message != "" {
		return appErr.Message
	}
	return "处理失败，请稍后重试"
}

// AdminRegistrationBulkAction 对多条报名执行同一个动作（取消资格 / 移出报名 / 恢复）。
//
// 为什么逐条复用 AdminRegistrationAction，而不是拼一条 UPDATE ... WHERE id IN (...)：
// 每条报名背后都有名额系统的原子判位、候补自动递补、队列重排、站内通知与 SSE 广播。
// 批量 UPDATE 会把这些副作用全部跳过，留下「库里说移出了、Redis 里还占着位置」的脏状态，
// 比分 100 次快几秒重要得多。
//
// 失败语义：单条失败不中断整批（运营最怕「处理到第 7 条报错，前 6 条到底改没改」），
// 失败条目以 {id, message} 回传；全部失败时依然返回 nil error + 非空 failed，
// 由 handler 决定回 200 还是 409 之外的文案 —— 服务层不替前端做这个决定。
func (s *Service) AdminRegistrationBulkAction(
	actor *model.User,
	ids []string,
	action, note string,
) (applied []*AdminRegistrationView, failed []BulkFailure, err error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, nil, err
	}
	return s.adminRegistrationBulkAction(actor, ids, action, note)
}

// adminRegistrationBulkAction 是去掉后台闸的核，队长通道逐条归属校验后进这里。
func (s *Service) adminRegistrationBulkAction(
	actor *model.User,
	ids []string,
	action, note string,
) (applied []*AdminRegistrationView, failed []BulkFailure, err error) {
	unique, err := normalizeRegistrationIDs(ids)
	if err != nil {
		return nil, nil, err
	}
	// 动作与备注先整体校验一次。
	// 否则 100 条都带同一条超长备注时，要跑到最后一条才炸 —— 那时前 99 条已经落库，
	// 「整批失败但数据改了」是最难跟运营解释的状态。
	if _, err := normalizeRegistrationAction(action); err != nil {
		return nil, nil, err
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > registrationActionNoteMax {
		return nil, nil, BadRequest("备注最多 %d 个字符", registrationActionNoteMax)
	}

	applied = make([]*AdminRegistrationView, 0, len(unique))
	failed = make([]BulkFailure, 0)
	for _, id := range unique {
		view, itemErr := s.adminRegistrationAction(actor, id, action, note)
		if itemErr != nil {
			failed = append(failed, BulkFailure{ID: id, Message: bulkFailureMessage(itemErr)})
			continue
		}
		applied = append(applied, view)
	}
	return applied, failed, nil
}

// notifyRegistrationAction 给队长写一条站内通知，说明「谁的报名被怎么处理了、为什么」。
//
// 通知失败只记日志（notify 的语义），绝不影响已经落库的状态。
// 报名被取消/移出、队伍被恢复，都必须让队长第一时间知道：
// 否则选手只会在比赛开始前才发现自己「不见了」。
func (s *Service) notifyRegistrationAction(
	t *model.Tournament,
	reg *model.Registration,
	action RegistrationAction,
	next model.RegistrationStatus,
	note string,
) {
	if t == nil || reg == nil {
		return
	}
	captainID := s.teamCaptainID(reg.TeamID)
	if captainID == "" {
		return
	}
	// 波 P：取消资格 / 移出报名是「通知全隊」——队长可能不在，队里队员也得知道
	// 自己的报名被动了，否则比赛开始前才会发现人不见了；
	// 波 P23：bench（移回池子）同性质，也发全隊；
	// 替补顶上 / 恢复 / 入选是好事，队长知道就够。
	recipients := []string{captainID}
	if action == ActionDisqualify || action == ActionWithdraw || action == ActionBench {
		recipients = s.teamMemberUserIDs(reg.TeamID)
	}
	link := "/tournaments/" + t.ID
	prefix := "「" + t.Title + "」"

	var notifType, title, body string
	switch {
	case action == ActionDisqualify:
		notifType = notifyRegistrationDisqualified
		title = "报名资格已取消"
		body = prefix + "的报名已被工作人员取消资格，名额已释放，队伍不再进入候补队列。"
	case action == ActionWithdraw:
		notifType = notifyRegistrationWithdrawn
		title = "报名已被移出"
		body = prefix + "的报名已被工作人员移出，名额已释放，候补队伍将依次递补。"
	case action == ActionSelect:
		if next == model.RegConfirmed {
			notifType = notifyRegistrationSelected
			title = "已入选参赛名单"
			body = prefix + "的报名已被工作人员圈进参赛名单，开赛前 5 分钟可在赛事页查看房间码。"
		} else {
			notifType = NotifyWaitlist
			title = "已进候补"
			body = prefix + "的报名已入选，当前名额已满，队伍进入候补队列，有正选退出时自动递补。"
		}
	case action == ActionBench:
		notifType = notifyRegistrationBenched
		title = "报名已移回池子"
		body = prefix + "的报名已被工作人员移回报名池，等待重新圈定；有说明见下。"
	case action == ActionPromoteSubstitute:
		notifType = NotifyPromoted
		title = "替补已顶上"
		body = prefix + "的替补赛位已晋升为正赛，队伍接管正赛名额。"
	case next == model.RegWaitlist:
		notifType = NotifyWaitlist
		title = "报名已恢复（候补）"
		body = prefix + "的报名已恢复，当前名额已满，队伍进入候补队列。"
	default:
		notifType = NotifyPromoted
		title = "报名已恢复"
		body = prefix + "的报名已恢复为正选，开赛前 5 分钟可在赛事页查看房间码。"
	}
	if note != "" {
		body += "工作人员说明：" + note
	}
	for _, userID := range recipients {
		s.notify(userID, notifType, title, body, link)
	}
}

// isReviewRegistrationAction 判断是不是波 L 的三个审核动作。
func isReviewRegistrationAction(action RegistrationAction) bool {
	switch action {
	case ActionReviewApprove, ActionReviewReject, ActionReviewRequestInfo:
		return true
	default:
		return false
	}
}

// applyRegistrationReview 是审核动作的统一落点（波 L，波 M4 改口径）。
//
// 名额口径：
//   - approve：审核通过时若还没占位（待审核、或移出报名后的 withdrawn），
//     向分配器要一个位置；已经占着的历史数据就只记审核状态。
//   - reject（波 M4）：只驳信息不驳席位——审核状态落 rejected、备注发队长，
//     占位原样保留，队长补齐材料原地重交再审一轮；要释放席位走独立的
//     withdraw 动作（审核弹窗「移出报名」按钮 / 队长退出报名）。
//   - request-info：要求补充材料；不动占位（补材料期间位置保留），备注必填。
//
// 名额操作只剩 approve 一个方向（要位），补偿只需覆盖事务失败一种情况。
func (s *Service) applyRegistrationReview(
	actor *model.User,
	t *model.Tournament,
	reg *model.Registration,
	action RegistrationAction,
	note string,
) (*AdminRegistrationView, error) {
	occupied := reg.Status == model.RegConfirmed || reg.Status == model.RegWaitlist
	reserve := action == ActionReviewApprove && !occupied
	if action == ActionReviewRequestInfo && strings.TrimSpace(note) == "" {
		return nil, BadRequest("要求补充材料必须写备注，告诉队长补什么")
	}

	updates := map[string]any{
		"reviewed_by": actor.ID,
		"reviewed_at": time.Now().UTC(),
		"review_note": note,
	}
	switch action {
	case ActionReviewApprove:
		updates["review_status"] = model.RegReviewApproved
	case ActionReviewReject:
		updates["review_status"] = model.RegReviewRejected
	default:
		updates["review_status"] = model.RegReviewInfoRequests
	}

	// 名额系统先动、数据库后动，与 AdminRegistrationAction 同一时序：
	// Redis 分配器才是容量的唯一裁判，库里先改会让补偿方向反掉。
	slotReserved := false
	if reserve && s.Alloc != nil {
		outcome, allocErr := s.Alloc.Reserve(s.ctx(), t.ID, reg.TeamID, t.MaxTeams)
		if allocErr != nil {
			return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
		}
		slotReserved = true
		updates["status"] = model.RegConfirmed
		updates["waitlist_pos"] = 0
		if outcome.Status == lobby.StatusWaitlist {
			updates["status"] = model.RegWaitlist
			updates["waitlist_pos"] = outcome.WaitlistPos
		}
	}

	if err := s.DB.Transaction(func(tx *gorm.DB) error {
		return tx.Model(&model.Registration{}).Where("id = ?", reg.ID).Updates(updates).Error
	}); err != nil {
		// 事务失败就把刚才要到的位置倒回去，尽量不留半截状态。
		if s.Alloc != nil && slotReserved {
			_, _ = s.Alloc.Remove(s.ctx(), t.ID, reg.TeamID)
		}
		return nil, ErrFromDB(err, "更新审核状态失败")
	}

	reg.ReviewNote = note
	reg.ReviewedBy = actor.ID
	if status, ok := updates["review_status"].(string); ok {
		reg.ReviewStatus = status
	}
	if status, ok := updates["status"].(model.RegistrationStatus); ok {
		reg.Status = status
	}
	if pos, ok := updates["waitlist_pos"].(int); ok {
		reg.WaitlistPos = pos
	}

	if reserve {
		s.syncWaitlistPositions(t.ID)
	}
	s.InvalidateTournaments(t.ID)
	s.publishTournament(t.ID)
	// 波 P11：审核通过要完名额后顺手查一次满员自动截止。
	s.maybeCloseRegistrationFull(t)
	s.notifyRegistrationReview(t, reg, action, note)
	return s.adminRegistrationView(t, reg), nil
}

// notifyRegistrationReview 把审核结果通知队长：通过 / 驳回 / 要求补充。
func (s *Service) notifyRegistrationReview(
	t *model.Tournament,
	reg *model.Registration,
	action RegistrationAction,
	note string,
) {
	if t == nil || reg == nil {
		return
	}
	captainID := s.teamCaptainID(reg.TeamID)
	if captainID == "" {
		return
	}
	// 波 P：审核驳回通知全隊（同移出报名的理由——队员也要知道自己被驳了）；
	// 通过 / 要求补充材料是队长经手的材料流，队长知道就够。
	recipients := []string{captainID}
	if action == ActionReviewReject {
		recipients = s.teamMemberUserIDs(reg.TeamID)
	}
	link := "/tournaments/" + t.ID
	prefix := "「" + t.Title + "」"

	var notifType, title, body string
	switch action {
	case ActionReviewApprove:
		notifType = notifyRegistrationReviewAppr
		title = "报名审核通过"
		body = prefix + "的报名已通过工作人员审核，队伍正式进入参赛名单。"
	case ActionReviewReject:
		notifType = notifyRegistrationReviewRej
		title = "报名审核未通过"
		body = prefix + "的报名未通过工作人员审核，席位保留；补齐材料后重新提交再审，席位不再需要时由工作人员移出报名。"
	default:
		notifType = notifyRegistrationReviewInfo
		title = "报名材料待补充"
		body = prefix + "的报名需要补充材料，请按说明补交后重新提交。"
	}
	if note != "" {
		body += "工作人员说明：" + note
	}
	for _, userID := range recipients {
		s.notify(userID, notifType, title, body, link)
	}
}

// teamMemberUserIDs 返回一支战队的全部成员用户 id（队长在前、队员在后、去重）。
//
// 波 P：取消资格 / 移出报名 / 审核驳回的通知发全隊——队长可能不在，
// 队里队员不知道自己的报名被动了，就会在比赛开始前到房间码才发现人不见了。
// 查成员失败时退化成只带队长，调用方按「空列表短路」兜底。
func (s *Service) teamMemberUserIDs(teamID string) []string {
	ids := make([]string, 0, 8)
	seen := map[string]bool{}
	if captainID := s.teamCaptainID(teamID); captainID != "" {
		ids = append(ids, captainID)
		seen[captainID] = true
	}
	var rows []model.TeamMember
	if err := s.DB.Where("team_id = ?", teamID).Find(&rows).Error; err != nil {
		return ids
	}
	for _, row := range rows {
		if row.UserID != "" && !seen[row.UserID] {
			seen[row.UserID] = true
			ids = append(ids, row.UserID)
		}
	}
	return ids
}

// normalizeRegistrationSlot 清洗赛位类型：空串按正赛处理（老调用方不传 slot）。
func normalizeRegistrationSlot(raw string) (string, error) {
	slot := strings.ToLower(strings.TrimSpace(raw))
	if slot == "" {
		return model.RegSlotMain, nil
	}
	switch slot {
	case model.RegSlotMain, model.RegSlotSubstitute:
		return slot, nil
	default:
		return "", BadRequest("未知赛位类型：%s（可选 main / substitute）", strings.TrimSpace(raw))
	}
}

// AdminRegisterTeam 是后台手动添加战队：运营拍板把一支「该上这张板」的队
// 直接放进 confirmed 报名，管理不符合要求的赛事队伍用。
//
// 选手侧的三道闸（报名阶段 / 人数闸 / 观战互斥）这里都不走——人工添加就是
// 运营判断；名额闸仍走分配器（满了落候补，和选手侧同口径）。
//
// slot 决定赛位：main 走分配器占正赛名额；substitute 不占名额、不进候补队列，
// 等正队没来时由「替补顶上」晋升。复活分支沿用本次选择的赛位。
func (s *Service) AdminRegisterTeam(actor *model.User, tournamentID, teamID, slot string) (*AdminRegistrationView, error) {
	if err := s.RequirePermissionForUser(actor, PermRegistrationsManage); err != nil {
		return nil, err
	}
	return s.adminRegisterTeam(actor, tournamentID, teamID, slot)
}

// adminRegisterTeam 是去掉权限闸的核：队长通道用赛事归属校验换掉
// registrations.manage（波 P7），名额闸 / 复活分支 / 通知副作用全走同一条路。
func (s *Service) adminRegisterTeam(actor *model.User, tournamentID, teamID, slot string) (*AdminRegistrationView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		return nil, BadRequest("请选择要添加的战队")
	}
	slotName, slotErr := normalizeRegistrationSlot(slot)
	if slotErr != nil {
		return nil, slotErr
	}
	var team model.Team
	if err := s.DB.Preload("Members.User").First(&team, "id = ?", teamID).Error; err != nil {
		return nil, NotFound("战队不存在")
	}

	ids := make([]string, 0, len(team.Members))
	for _, member := range team.Members {
		ids = append(ids, member.UserID)
	}
	// 波 P16：开了雇佣兵的赛事，后台添加 / 受邀 / 自动报名三条路也要把本队生效中的
	// 雇佣兵（最多 2 名）并进初始阵容——以前这里只拿队员建 roster，队长临时加的
	// 雇佣兵全丢在名单外。按 UserID 排序取，保证每次加进来的是同一批人。
	var mercMap map[string]*model.User
	if t.MercenaryEnabled {
		if mercMap, err = s.activeMercenaryUsers(team.ID); err != nil {
			mercMap = nil
		}
	}
	ids = append(ids, sortedMercenaryIDs(mercMap, maxMercenariesPerRoster)...)
	roster, rosterErr := rosterFromPlayers(&team, ids, mercMap)
	if rosterErr != nil {
		// 人数闸是运营判断：不够也先收进名单，roster 按队员原样快照。
		roster = make([]model.RosterEntry, 0, len(team.Members))
		for i := range team.Members {
			roster = append(roster, rosterEntryOf(&team.Members[i]))
		}
	}

	// 联系 QQ 与段位截图取队长个人资料，和选手侧同口径；没填就留空。
	captainQQ, captainShot := "", ""
	for _, member := range team.Members {
		if member.UserID != team.CaptainID || member.User == nil {
			continue
		}
		captainQQ = member.User.QQ
		captainShot = member.User.RankScreenshotURL
	}
	contactQQ, qqErr := normalizeContactQQ(captainQQ)
	if qqErr != nil {
		contactQQ = ""
	}
	screenshotURL, shotErr := normalizeRankScreenshotURL(captainShot, "上赛季排位截图")
	if shotErr != nil {
		screenshotURL = ""
	}

	// 赛位判位：只有正赛向分配器要位置；替补不占名额，直接 confirmed。
	// 波 P25：solo/mixed 形态不走分配器——总人数池按数据库数判（队伍占 3 人）。
	status := model.RegConfirmed
	waitlistPos := 0
	if slotName == model.RegSlotMain {
		if entryModeOf(t) == EntryTeams {
			outcome, allocErr := s.Alloc.Reserve(s.ctx(), t.ID, team.ID, t.MaxTeams)
			if allocErr != nil {
				return nil, E(500, "allocator_error", "名额系统繁忙，请稍后重试")
			}
			if outcome.Status == lobby.StatusWaitlist {
				status = model.RegWaitlist
			}
			waitlistPos = outcome.WaitlistPos
		} else {
			teamConfirmed, soloConfirmed, err := confirmedEntryBreakdown(s, t.ID)
			if err != nil {
				return nil, err
			}
			used := usedEntryCapacity(t, teamConfirmed, soloConfirmed)
			if used+3 > entryPublicCapacity(t) {
				status = model.RegWaitlist
			}
		}
	}

	// 审核闸（波 L）：后台手动添加 = 运营拍板，开了闸的赛事也直接记审核通过，
	// 不再走「先审后占位」的队列——运营自己就是审核。
	adminReviewStatus := ""
	if t.ReviewRequired {
		adminReviewStatus = model.RegReviewApproved
	}

	var reg model.Registration
	if err := s.DB.Where("tournament_id = ? AND team_id = ?", t.ID, team.ID).First(&reg).Error; err == nil {
		if reg.Status == model.RegPending || reg.Status == model.RegConfirmed || reg.Status == model.RegWaitlist {
			return nil, Conflict("该战队已有本赛事的报名记录（%s），先移出再添加", registrationStatusLabel(reg.Status))
		}
		reg.Status = status
		reg.Slot = slotName
		reg.Roster = roster
		reg.ContactQQ = contactQQ
		reg.LastRankScreenshotURL = screenshotURL
		reg.WaitlistPos = waitlistPos
		reg.ReviewStatus = adminReviewStatus
		if err := s.DB.Save(&reg).Error; err != nil {
			return nil, err
		}
	} else {
		reg = model.Registration{
			ID:                    uuid.NewString(),
			TournamentID:          t.ID,
			TeamID:                team.ID,
			Status:                status,
			Slot:                  slotName,
			WaitlistPos:           waitlistPos,
			ContactQQ:             contactQQ,
			LastRankScreenshotURL: screenshotURL,
			Roster:                roster,
			ReviewStatus:          adminReviewStatus,
		}
		if err := s.DB.Create(&reg).Error; err != nil {
			return nil, err
		}
	}
	// 波 P16：后台路径也和选手侧报名同口径，给阵容里的雇佣兵登记「在借」。
	s.registerMercenaryLoans(t, &team, roster)
	// 波 P25：后台添加改变了占用（usedSlots 上卡片），列表/详情缓存必须立刻失效——
	// 选手侧报名路径一直有这道，后台路径此前漏了，卡片会挂着旧占用。
	s.InvalidateTournaments(t.ID)
	s.publishTournament(t.ID)
	// 波 P11：后台手动添加也要过满员闸——加满自动截止报名。
	s.maybeCloseRegistrationFull(t)
	return s.adminRegistrationView(t, &reg), nil
}

// sortedMercenaryIDs 把雇佣兵 map 的 UserID 排序后取前 limit 个。
// 波 P16：后台建 roster 用；map 遍历是随机的，不排序每次加进来的雇佣兵都不一样。
func sortedMercenaryIDs(merc map[string]*model.User, limit int) []string {
	ids := make([]string, 0, len(merc))
	for id := range merc {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	if len(ids) > limit {
		ids = ids[:limit]
	}
	return ids
}

/* -------------------------------------------------------------------------- */
/* 波 P23：池化报名 —— 公开摘要、公布名单、公开列表闸                            */
/* -------------------------------------------------------------------------- */

// RegistrationSummary 是报名的公开摘要：名单公布前，公开侧只露
// 「N 队已报名 + 报名平均 ELO」两个数，不露名单也不露候补——
// 「1/20 名额占用」的压迫感会劝退队伍，池子先收人，
// 管理员事后圈定名单与候补，圈完再公布。
type RegistrationSummary struct {
	// Count 是池子里的队数：pending + confirmed + waitlist（不含已退赛 / 已取消资格）。
	Count int `json:"count"`
	// AvgElo 是报名平均 ELO（四舍五入取整）：各队「队均 ELO」的平均，
	// 队均按报名阵容的上场队员算（没阵容回落整队成员），与 ELO 榜同口径。
	AvgElo int `json:"avgElo"`
}

// RegistrationSummaryFor 按赛事 ID 取报名摘要（后台公布按钮旁的读数用）。
func (s *Service) RegistrationSummaryFor(tournamentID string) (*RegistrationSummary, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	return s.registrationSummary(t)
}

// registrationSummary 计算池子报名的摘要。
func (s *Service) registrationSummary(t *model.Tournament) (*RegistrationSummary, error) {
	var regs []model.Registration
	if err := s.DB.Preload("Team.Members.User").
		Where("tournament_id = ? AND status IN ?", t.ID,
			[]model.RegistrationStatus{model.RegPending, model.RegConfirmed, model.RegWaitlist}).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	summary := &RegistrationSummary{Count: len(regs)}
	var total float64
	teams := 0
	// 波 P29e：雇佣兵不在 team_members 里（租借只建 MercenaryLoan），成员循环
	// 数不到——先把这批账号的 elo 一次查出来，teamEloOf 补算。
	merc := s.mercenaryUserRows(regs)
	for i := range regs {
		elo, ok := teamEloOf(&regs[i], merc)
		if !ok {
			continue
		}
		total += elo
		teams++
	}
	if teams > 0 {
		summary.AvgElo = int(math.Round(total / float64(teams)))
	}
	return summary, nil
}

// avgEloByTournament 是 registrationSummary 的批量版（波 P29b）：
// 一次把多场赛事的平均 ELO 全算出来，给列表卡片露「平均 ELO」用。
// 口径与单场完全一致：同一批状态、同一个 teamEloOf。
func (s *Service) avgEloByTournament(ids []string) (map[string]int, error) {
	out := map[string]int{}
	if len(ids) == 0 {
		return out, nil
	}
	var regs []model.Registration
	if err := s.DB.Preload("Team.Members.User").
		Where("tournament_id IN ? AND status IN ?", ids,
			[]model.RegistrationStatus{model.RegPending, model.RegConfirmed, model.RegWaitlist}).
		Find(&regs).Error; err != nil {
		return nil, err
	}
	sums := map[string]float64{}
	counts := map[string]int{}
	// 波 P29e：同 registrationSummary，雇佣兵账号批量查好再算。
	merc := s.mercenaryUserRows(regs)
	for i := range regs {
		elo, ok := teamEloOf(&regs[i], merc)
		if !ok {
			continue
		}
		tid := regs[i].TournamentID
		sums[tid] += elo
		counts[tid]++
	}
	for tid, n := range counts {
		out[tid] = int(math.Round(sums[tid] / float64(n)))
	}
	return out, nil
}

// teamEloOf 算一条报名的队均 ELO：报名阵容的上场队员（没阵容回落整队现任队员，
// 与 EloStandings 同口径），0 分回落起评分 2400。一个可用队员都没有时返回 false
// （空阵容拉低平均比跳过更糟）。

/* --------------------------------------------------------------------------
 * 波 P29：参与的赛事（GET /api/me/registrations）
 *
 * 「我的赛事」页改成「参与的赛事」：把我报名过的场次（战队赛 + 单人赛）连赛事
 * 快照一起吐给前端，分组（审核中 / 待开始 / 已结束）由前端按状态算。
 * 赛事快照优先复用列表口径（ListTournamentsPage 的公开视图），列表里没有的
 * （草稿 / 已取消的历史场）才回落 tournamentDetail 单查——正常用户每个分组
 * 最多几场，单查成本可控。
 * ------------------------------------------------------------------------ */

// MyRegistrationRow 是「参与的赛事」里的一条：我的报名 + 赛事卡片快照。
type MyRegistrationRow struct {
	ID           string          `json:"id"`
	Status       string          `json:"status"`
	ReviewStatus string          `json:"reviewStatus"`
	ReviewNote   string          `json:"reviewNote"`
	Slot         string          `json:"slot"`
	WaitlistPos  int             `json:"waitlistPos"`
	Solo         bool            `json:"solo"`
	TeamName     string          `json:"teamName"`
	TeamTag      string          `json:"teamTag"`
	CreatedAt    time.Time       `json:"createdAt"`
	Tournament   *TournamentView `json:"tournament"`
}

// MyRegistrations 返回一个用户的全部报名（含单人专属队）+ 赛事快照，新到旧。
func (s *Service) MyRegistrations(userID string) ([]MyRegistrationRow, error) {
	teamIDs, err := s.userTeamIDs(userID)
	if err != nil {
		return nil, err
	}
	// 单人队不建 team_members 行——按 solo_owner_id 补进来（与详情 myRegistration 同口径）。
	var solo model.Team
	if s.DB.Select("id").First(&solo, "solo_owner_id = ?", userID).Error == nil {
		teamIDs = append(teamIDs, solo.ID)
	}
	if len(teamIDs) == 0 {
		return []MyRegistrationRow{}, nil
	}
	var regs []model.Registration
	if err := s.DB.Preload("Team").
		Where("team_id IN ?", teamIDs).
		Order("created_at DESC").
		Find(&regs).Error; err != nil {
		return nil, err
	}
	if len(regs) == 0 {
		return []MyRegistrationRow{}, nil
	}

	// 赛事快照：先拿公开列表建索引，缺的（draft / cancelled）再单查。
	list, err := s.ListTournamentsPage("", "", "", 0, 0)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]*TournamentView, len(list))
	for _, view := range list {
		byID[view.ID] = view
	}

	rows := make([]MyRegistrationRow, 0, len(regs))
	for i := range regs {
		reg := &regs[i]
		view, ok := byID[reg.TournamentID]
		if !ok {
			detail, _, derr := s.tournamentDetail(reg.TournamentID, "")
			if derr != nil {
				continue
			}
			view = detail
		}
		row := MyRegistrationRow{
			ID:           reg.ID,
			Status:       string(reg.Status),
			ReviewStatus: reg.ReviewStatus,
			ReviewNote:   reg.ReviewNote,
			Slot:         reg.Slot,
			WaitlistPos:  reg.WaitlistPos,
			Solo:         reg.Solo,
			CreatedAt:    reg.CreatedAt,
			Tournament:   view,
		}
		if reg.Team != nil {
			row.TeamName = reg.Team.Name
			row.TeamTag = reg.Team.Tag
		}
		rows = append(rows, row)
	}
	return rows, nil
}
func teamEloOf(reg *model.Registration, merc map[string]*model.User) (float64, bool) {
	team := reg.Team
	if team == nil {
		return 0, false
	}
	// 波 P29b：单人专属队不建 team_members 行（成员只有 solo_owner_id 一人），
	var chosen map[string]bool
	if ids := registrationPlayerIDs(reg); ids != nil {
		chosen = make(map[string]bool, len(ids))
		for _, id := range ids {
			chosen[id] = true
		}
	}
	var total float64
	count := 0
	memberSeen := make(map[string]bool, len(team.Members))
	if len(team.Members) == 0 && team.SoloOwnerID != "" {
		// 单人专属队（P29b 分支）：owner 一人按起评分入账，但不提前 return——
		// 单人队 roster 里也可能挂雇佣兵补位，落到下面共用循环一起算。
		total = scoring.EloInitRating
		count = 1
		memberSeen[team.SoloOwnerID] = true
	} else {
		for _, member := range team.Members {
			if member.User == nil || (chosen != nil && !chosen[member.UserID]) {
				continue
			}
			rating := member.User.EloRating
			if rating <= 0 {
				rating = scoring.EloInitRating
			}
			total += rating
			count++
			memberSeen[member.UserID] = true
		}
	}
	// 波 P29e：雇佣兵补算——报名阵容里 mercenary:true 的人不写 team_members
	// （租借只建 MercenaryLoan，见 mercenary.go 头注），上面的成员循环数不到。
	// 赛规原文「上场名单的平均 ELO，雇佣兵也算在内」（赛事详情规则页同款措辞），
	// 这里按同一口径把他们的分加进来：merc 是调用方批量查好的
	// userId → 用户（含 elo_rating）；查无此人（账号已删）按起评分算。
	for _, entry := range reg.Roster {
		if !entry.Mercenary || entry.UserID == "" || memberSeen[entry.UserID] {
			continue
		}
		if chosen != nil && !chosen[entry.UserID] {
			continue
		}
		rating := scoring.EloInitRating
		if u := merc[entry.UserID]; u != nil && u.EloRating > 0 {
			rating = u.EloRating
		}
		total += rating
		count++
	}
	if count == 0 {
		return 0, false
	}
	return total / float64(count), true
}

// mercenaryUserRows 批量取「报名阵容里的雇佣兵」的账号行（波 P29e）。
//
// 雇佣兵不写 team_members（MercenaryLoan 只记租借关系），所有按成员表数人的
// ELO 口径都漏他；调用方先收集 roster 里 mercenary:true 且有 userId 的人，
// 一次 IN 查询拿全（id/username/nickname/elo_rating），传给 teamEloOf 补算，
// EloStandings 也能拿它拼 Players 行。查不到的人不在 map 里，调用方按起评分兜底。
func (s *Service) mercenaryUserRows(regs []model.Registration) map[string]*model.User {
	ids := make([]string, 0, 8)
	seen := make(map[string]bool, 8)
	for i := range regs {
		for _, entry := range regs[i].Roster {
			if entry.Mercenary && entry.UserID != "" && !seen[entry.UserID] {
				seen[entry.UserID] = true
				ids = append(ids, entry.UserID)
			}
		}
	}
	out := make(map[string]*model.User, len(ids))
	if len(ids) == 0 {
		return out
	}
	var users []model.User
	if err := s.DB.Select("id, username, nickname, elo_rating").
		Where("id IN ?", ids).Find(&users).Error; err != nil {
		return out
	}
	for i := range users {
		out[users[i].ID] = &users[i]
	}
	return out
}

// PublicRegistrationList 是公开报名接口的回包（波 P23）：
// 名单未公布时 items 为空、只带摘要；公布后 items 才是完整列表。
// 摘要两个字段两种状态都带——前端圈定前后都要显示「N 队已报名 · 平均 ELO」。
type PublicRegistrationList struct {
	Items     []*RegistrationView `json:"items"`
	Count     int                 `json:"count"`
	AvgElo    int                 `json:"avgElo"`
	Published bool                `json:"published"`
}

// PublicRegistrations 返回公开报名列表（含公布闸）：
// RosterPublishedAt 为空时 items 一律清空，公开侧只剩摘要。
// 自己的报名不受影响——myRegistration 走 TournamentDetail，单独带。
func (s *Service) PublicRegistrations(tournamentID string) (*PublicRegistrationList, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	items, err := s.registrations(t.ID, false)
	if err != nil {
		return nil, err
	}
	summary, err := s.registrationSummary(t)
	if err != nil {
		return nil, err
	}
	published := t.RosterPublishedAt != nil
	if !published {
		items = nil
	}
	return &PublicRegistrationList{
		Items:     items,
		Count:     summary.Count,
		AvgElo:    summary.AvgElo,
		Published: published,
	}, nil
}

// SetRosterPublished 是后台「公布名单 / 撤回公布」开关（波 P23）：
// published=true 写时间戳（名单 + 候补对外可见），false 清空
// （重新回到只露摘要的池子状态，可以边圈边改）。
// 权限走后台闸；公开视图由调用方的 SSE 广播与缓存失效同步。
func (s *Service) SetRosterPublished(actor *model.User, tournamentID string, published bool) (*model.Tournament, error) {
	if err := s.RequireAdminAccess(actor); err != nil {
		return nil, err
	}
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return nil, err
	}
	var updErr error
	if published {
		updErr = s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
			Update("roster_published_at", time.Now().UTC()).Error
	} else {
		updErr = s.DB.Model(&model.Tournament{}).Where("id = ?", t.ID).
			Update("roster_published_at", nil).Error
	}
	if updErr != nil {
		if published {
			return nil, ErrFromDB(updErr, "公布名单失败")
		}
		return nil, ErrFromDB(updErr, "撤回公布失败")
	}
	s.InvalidateTournaments(t.ID)
	s.publishTournament(t.ID)
	var fresh model.Tournament
	if err := s.DB.First(&fresh, "id = ?", t.ID).Error; err == nil {
		return &fresh, nil
	}
	return t, nil
}

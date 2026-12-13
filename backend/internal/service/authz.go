package service

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件把「谁能对哪支队伍 / 哪条报名 / 哪个跳点做什么」的判定集中成纯函数：
// 只吃内存里的模型对象，不碰数据库。
//
// 为什么要单独抽出来：
//   - 这些规则散在业务流程里时，只能靠「起一个 Postgres 跑集成测试」来验证，
//     而本仓库的单测是不依赖外部服务的；
//   - 抽出来以后可以直接构造 model.Team / model.User 断言 403/409，
//     权限回归会变成一条几毫秒的断言，而不是一次人工点页面。
//
// 约定：返回 nil 表示放行，返回 *AppError 表示拒绝并可直接映射成 HTTP 状态码。

// IsSuperAdmin 判断是否为超级管理员（admin）。
//
// 只有超级管理员能动「人的身份」：改别人的 role、删用户。
// 这两件事一旦放开给 maintainer，后台就出现了「谁能提权」的模糊地带。
func IsSuperAdmin(user *model.User) bool {
	return user != nil && user.Role == model.RoleAdmin
}

// IsStaff 判断是否为后台工作人员（admin / maintainer）。
//
// 所有 /api/admin/* 的准入都以这一条为准：maintainer 能维护赛事、资讯、报名、
// 用户资料，但改角色/删用户仍然要走 IsSuperAdmin。
func IsStaff(user *model.User) bool {
	if user == nil {
		return false
	}
	switch user.Role {
	case model.RoleAdmin, model.RoleMaintainer:
		return true
	default:
		return false
	}
}

// IsAdmin 是后台能力的通用判定，语义等于「staff 及以上」。
//
// 历史代码里到处是 IsAdmin，直接改成 staff 语义比逐个替换调用点安全：
// 既有的所有后台守卫会自动放行 maintainer，而超管专属操作改走 IsSuperAdmin。
func IsAdmin(user *model.User) bool {
	return IsStaff(user)
}

// AuthorizeTeamRoleChange 校验「调整队内角色」的权限：只有本队队长可以。
func AuthorizeTeamRoleChange(team *model.Team, actorID string) error {
	if team == nil {
		return NotFound("战队不存在")
	}
	if actorID == "" {
		return Unauthorized("请先登录")
	}
	if !isTeamCaptain(team, actorID) {
		return Forbidden("仅队长可调整队内角色")
	}
	return nil
}

// AuthorizeTeamMemberRemoval 校验「移除成员」的权限：
// 队长可以移除任何队员，普通队员只能移除自己，非本队成员一律拒绝。
func AuthorizeTeamMemberRemoval(team *model.Team, actorID, targetUserID string) error {
	if team == nil {
		return NotFound("战队不存在")
	}
	if actorID == "" {
		return Unauthorized("请先登录")
	}
	if !isTeamMember(team, actorID) {
		return Forbidden("你不在该战队中")
	}
	if !isTeamCaptain(team, actorID) && actorID != targetUserID {
		return Forbidden("仅队长可移除其他成员")
	}
	if !isTeamMember(team, targetUserID) {
		return NotFound("该玩家不在战队中")
	}
	return nil
}

// AuthorizeTournamentRegistration 校验报名提交权限：只有本队队长可以替队伍报名。
func AuthorizeTournamentRegistration(team *model.Team, user *model.User) error {
	if user == nil || user.ID == "" {
		return Unauthorized("请先登录")
	}
	if team == nil {
		return NotFound("战队不存在")
	}
	if !isTeamCaptain(team, user.ID) {
		return Forbidden("仅队长可提交报名")
	}
	return nil
}

// AuthorizeRegisterAsParticipant 是「观战 / 参赛互斥」的正向闸门：
// 队伍里任何一人已经通过本场观战，就不允许这支队伍再报名参赛，
// 否则同一个人既能以观战身份旁听、又能以选手身份拿到房间码，
// 观战通道与参赛通道的分流就名存实亡。
func AuthorizeRegisterAsParticipant(approvedSpectators int) error {
	if approvedSpectators > 0 {
		return Conflict("队伍成员已通过本场观战申请，请先撤回观战再报名")
	}
	return nil
}

// AuthorizeSpectatorApply 是「观战 / 参赛互斥」的反向闸门：
// 已在报名名单里的用户不得再申请观战。
func AuthorizeSpectatorApply(participantTeams int) error {
	if participantTeams > 0 {
		return Conflict("你已报名参赛，无需再申请观战")
	}
	return nil
}

// AuthorizeCheckinWindow 校验签到的「时间窗 + 赛事状态」。
//
// 之前的实现只看了 status 与 startsAt，漏了 checkinOpensAt：
// 管理员一旦提前把赛事切到 checkin，选手就能提前签到，候补递补的时序会全乱。
func AuthorizeCheckinWindow(t *model.Tournament, now time.Time) error {
	if t == nil {
		return NotFound("赛事不存在")
	}
	if t.Status != model.TStatusCheckin {
		return Conflict("签到通道尚未开启或已关闭")
	}
	if !now.Before(t.StartsAt) {
		return Conflict("赛事已开始，签到关闭")
	}
	if now.Before(t.CheckinOpensAt) {
		return Conflict("签到通道将于开赛前 30 分钟开启")
	}
	return nil
}

// AuthorizeCheckin 校验签到的主体资格：必须是本队报名、已转正、且由队长操作。
func AuthorizeCheckin(reg *model.Registration, user *model.User) error {
	if user == nil || user.ID == "" {
		return Unauthorized("请先登录")
	}
	if reg == nil {
		return NotFound("你所在的战队没有报名本赛事")
	}
	if reg.Status != model.RegConfirmed {
		return Conflict("只有已转正的队伍可以签到")
	}
	if !isTeamCaptain(reg.Team, user.ID) {
		return Forbidden("仅队长可执行签到")
	}
	return nil
}

// AuthorizeRoomCode 校验房间码的可见性：已确认 + 已签到 + 已到解锁时间。
//
// 三个条件缺一不可 —— 房间码是「能不能进比赛房间」的唯一凭据，
// 漏掉 is_checked_in 就等于把房间码发给所有报名成功但根本没签到的人。
func AuthorizeRoomCode(reg *model.Registration, user *model.User, unlocked bool) error {
	if user == nil || user.ID == "" {
		return Unauthorized("请先登录")
	}
	if reg == nil || reg.Status != model.RegConfirmed || !reg.IsCheckedIn {
		return Forbidden("房间码仅对已确认且已签到的队伍成员可见")
	}
	if !unlocked {
		return Forbidden("房间码将在开赛前 5 分钟解锁")
	}
	return nil
}

// AuthorizeDropPick 校验跳点选点资格：回合必须进行中、必须轮到本队、且操作人必须是队长。
//
// team 传的是「当前顺位队伍」的模型，viewerID 是操作人；
// 只判断 myTeamID == currentTeamID 是不够的 —— 那只是「你队轮到了」，
// 并不代表「你是队长」，普通队员必须被挡住。
func AuthorizeDropPick(phase, currentTeamID, myTeamID, viewerID string, team *model.Team) error {
	if viewerID == "" {
		return Unauthorized("请先登录")
	}
	if phase != dropPhasePicking {
		return Conflict("选点已经结束")
	}
	if currentTeamID == "" {
		return Conflict("当前没有轮到任何队伍")
	}
	if currentTeamID != myTeamID {
		return Forbidden("还没轮到你队选点")
	}
	if team == nil || !isTeamCaptain(team, viewerID) {
		return Forbidden("仅队长可选点")
	}
	return nil
}

// AuthorizeTournamentAdmin 是后台写操作的统一守卫（admin / maintainer 均可）。
// 路由层已经有 staffOnly，这里是第二道：服务层单独被调用时也不会漏。
func AuthorizeTournamentAdmin(actor *model.User) error {
	if actor == nil || actor.ID == "" {
		return Unauthorized("请先登录")
	}
	if !IsStaff(actor) {
		return Forbidden("仅管理员或维护员可执行此操作")
	}
	return nil
}

// RequireAdminAccess 是 AuthorizeTournamentAdmin 的 AdminAccess 感知版（体检修补）：
// 内置 admin / maintainer 直接过；自建 staff 角色（base=admin/maintainer）查角色
// 定义认血统。
//
// 为什么需要：路由中间件 adminOnly 走的是 AdminAccess 口径（base 指向
// admin/maintainer 的自建角色进得了后台），服务层却只认角色枚举——自建 staff
// 角色过得了路由组、过得了前端 staffGate、看得见全部菜单，然后在每一个服务层
// 闸门上撞 403「仅管理员或维护员可执行此操作」：进得了门、处处 403。
// Admins 页自己的文案都写着「AdminAccess 口径的全部账号」——产品意图站自建
// 角色这边，枚举闸门是漏的一侧。
//
// 查不到定义 / 墓碑 / 无库都退回原 403：拿不准时保守不放开；roleDefinition
// 带 30s 缓存与内置合成兜底，热路径不炸。
func (s *Service) RequireAdminAccess(actor *model.User) error {
	baseErr := AuthorizeTournamentAdmin(actor)
	if baseErr == nil {
		return nil
	}
	if actor == nil || actor.ID == "" {
		return baseErr
	}
	def, ok := s.roleDefinition(string(actor.Role))
	if !ok || def == nil {
		return baseErr
	}
	if def.Base == string(model.RoleAdmin) || def.Base == string(model.RoleMaintainer) {
		return nil
	}
	return baseErr
}

// AuthorizeSuperAdmin 是超管专属守卫：改用户角色、删用户。
func AuthorizeSuperAdmin(actor *model.User) error {
	if actor == nil || actor.ID == "" {
		return Unauthorized("请先登录")
	}
	if !IsSuperAdmin(actor) {
		return Forbidden("仅超级管理员可执行此操作")
	}
	return nil
}

// ─── 身份等级（v33 · C2） ─────────────────────────────────────────────

// AuthorizeTargetRank 是「身份级操作」的统一闸门：改密 / 改角色 / 停用 / 删除
// 都先过它。RequirePermission 回答「能不能碰用户面板」，这一道回答
// 「能不能碰这一个账号」—— 历史上只有前者，于是给了 users.password 的
// 维护员能直接重置超管密码，登录接管整个后台。
//
// 规则：
//   - actor 是超管 → 放行（唯一能管全部身份等级的角色）；
//   - 否则目标等级必须**严格低于**操作者：同级互改也拒 ——
//     两个维护员互相改密，等于谁都能顶着对方的身份进后台。
//
// 等级值由 Service.RoleRank 给出（内置五档 50/40/30/20/10，自建角色按 base 折算）。
func AuthorizeTargetRank(actorRank, targetRank int, actorIsSuper bool) error {
	if actorIsSuper {
		return nil
	}
	if targetRank >= actorRank {
		return Forbidden("目标账号等级不低于操作者：身份级操作只能作用于等级更低的账号，超级管理员除外")
	}
	return nil
}

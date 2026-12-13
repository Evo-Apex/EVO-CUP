package service

// admin_staff.go —— 管理员名单与账号停用/恢复（v33 · C9，条目 6）。
//
// 「管理员」的口径与 adminOnly 门禁完全一致：AdminAccess(role) == true，
// 即内置 admin / maintainer，加上 base 指向它们的自建角色。
// 停用是「踢出」语义：Authenticate 每个请求都读库，suspended 立刻 403，
// token 本身不作废（无状态 JWT 的既有取舍，见 AdminSetPassword 注释）。

import (
	"fmt"
	"log"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

// 账号状态取值（v33 · C9）：status 列只有这两个合法值。
const (
	// UserStatusActive 是正常账号（迁移默认值）。
	UserStatusActive = "active"
	// UserStatusSuspended 是被停用的账号：Authenticate 403 account_suspended。
	UserStatusSuspended = "suspended"
)

const (
	// auditActionUserSuspend / auditActionUserResume 是停用/恢复的审计动作名。
	auditActionUserSuspend = "user.suspend"
	auditActionUserResume  = "user.resume"
	// notifyAccountStatus 是「账号被停用 / 恢复」的通知类型（当事人可见）。
	notifyAccountStatus = "account_status"
)

// AdminAdmins 返回全部有后台准入的账号（GET /api/admin/admins）。
//
// 过滤口径与 adminOnly 门禁同源：逐用户走 AdminAccess —— 自建
// base=admin/maintainer 的角色也算管理员。回包按等级分降序（超管在最上），
// 同级按创建时间升序（谁是老资格一眼看得到）。
func (s *Service) AdminAdmins(q string, limit int) ([]*AdminUserView, error) {
	users, err := s.AdminUsers(q, limit)
	if err != nil {
		return nil, err
	}
	out := make([]*AdminUserView, 0, len(users))
	for _, view := range users {
		if !s.AdminAccess(view.Role) {
			continue
		}
		out = append(out, view)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Rank != out[j].Rank {
			return out[i].Rank > out[j].Rank
		}
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	s.fillPageAdmins(out)
	return out, nil
}

// fillPageAdmins 给名单批量带「管理员页」开放态（v33 页面级开放）。
//
// 送的是**解析后**的状态，不是原始行：角色层关掉时全族人的行都该显示关，
// 只看个人行的话角色抽屉一关、名单列还是「开放」，对不上号。
//   - 角色层：每个唯一角色查一次 PermissionsForRole（30s 缓存兜着）；
//   - 个人行：一次 IN 查询拉完，有行压角色层；
//   - 查询失败不拖垮名单：整体退回「按角色层」，名单还是准的。
func (s *Service) fillPageAdmins(views []*AdminUserView) {
	if s == nil || s.DB == nil || len(views) == 0 {
		return
	}
	rolePage := make(map[string]bool, len(views))
	for _, view := range views {
		if _, ok := rolePage[view.Role]; !ok {
			rolePage[view.Role] = s.PermissionsForRole(view.Role)[pageAccessDefs[0].Key]
		}
	}
	ids := make([]string, 0, len(views))
	for _, view := range views {
		ids = append(ids, view.ID)
	}
	var rows []model.UserPermission
	if err := s.DB.Where("permission = ? AND user_id IN ?", pageAccessDefs[0].Key, ids).Find(&rows).Error; err != nil {
		log.Printf("admin_admins: 读取页面开放态失败（按角色层处理）: %v", err)
	}
	byUser := make(map[string]bool, len(rows))
	for _, row := range rows {
		byUser[row.UserID] = row.Allowed
	}
	for _, view := range views {
		allowed := rolePage[view.Role]
		if rowAllowed, ok := byUser[view.ID]; ok {
			allowed = rowAllowed
		}
		resolved := allowed
		view.PageAdmins = &resolved
	}
}

// AdminAdminStats 是管理员页顶部四张计数卡的数据：
// 超管数 / 维护员数（按内置角色）/ 自建 staff 角色数 / 30 天未登录的后台账号数。
type AdminAdminStats struct {
	SuperAdmins        int64 `json:"superAdmins"`
	Maintainers        int64 `json:"maintainers"`
	CustomStaffRoles   int64 `json:"customStaffRoles"`
	StaleAdminAccounts int64 `json:"staleAdminAccounts"`
}

// AdminAdminsStats 统计管理员页的计数卡。计数失败不拖垮整页：单项失败记 0。
func (s *Service) AdminAdminsStats() AdminAdminStats {
	var stats AdminAdminStats
	if s.DB == nil {
		return stats
	}
	s.DB.Model(&model.User{}).
		Where("role = ?", string(model.RoleAdmin)).
		Count(&stats.SuperAdmins)
	s.DB.Model(&model.User{}).
		Where("role = ?", string(model.RoleMaintainer)).
		Count(&stats.Maintainers)
	// 自建 staff 角色：base 指向 admin / maintainer 的非内置定义。
	var definitions []model.RoleDefinition
	if err := s.DB.Where("builtin = ? AND base IN ?", false,
		[]string{string(model.RoleAdmin), string(model.RoleMaintainer)}).
		Find(&definitions).Error; err == nil {
		stats.CustomStaffRoles = int64(len(definitions))
	}
	// 30 天未登录的后台账号：从名单里数（管理员总量本来就不大）。
	cutoff := time.Now().AddDate(0, 0, -30)
	admins, err := s.AdminAdmins("", 500)
	if err != nil {
		return stats
	}
	for _, view := range admins {
		if view.LastLoginAt == nil || view.LastLoginAt.Before(cutoff) {
			stats.StaleAdminAccounts++
		}
	}
	return stats
}

// SetUserSuspended 停用 / 恢复一个账号（POST /api/admin/users/:id/suspend|resume）。
//
// 三道闸门，顺序刻意从便宜到贵：
//  1. users.manage 权限（进得了用户面板）；
//  2. 等级闸门 AuthorizeTargetRank（能不能碰这一个账号）——
//     与 AdminSetPassword 同一规则，超管豁免；
//  3. 状态守卫：不能停用自己；停用「最后一名启用中的超管」409。
//
// 审计与通知都在服务层：与 AdminSetPassword 同一条纪律 ——
// 账号被停用而本人不知道，等于凭空消失。
func (s *Service) SetUserSuspended(actor *model.User, userID string, suspend bool) (*AdminUserView, error) {
	if err := s.RequirePermissionForUser(actor, PermUsersManage); err != nil {
		return nil, err
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, NotFound("用户不存在")
	}
	var user model.User
	err := s.DB.First(&user, "id = ?", userID).Error
	if err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, NotFound("用户不存在")
		}
		return nil, err
	}

	if user.ID == actor.ID {
		if suspend {
			return nil, BadRequest("不能停用自己：换一个管理员来停你，或用 resume 之外的路径恢复")
		}
		return nil, BadRequest("自己没有被停用的可能：resume 只对他人有意义")
	}

	// 等级闸门：与 AdminSetPassword 同款 —— 超管豁免，其余目标等级必须严格更低。
	actorRank := s.RoleRank(roleString(actor))
	targetRank := s.RoleRank(string(user.Role))
	if err := AuthorizeTargetRank(actorRank, targetRank, IsSuperAdmin(actor)); err != nil {
		return nil, err
	}

	status := user.Status
	if status == "" {
		status = UserStatusActive
	}
	if suspend && status == UserStatusSuspended {
		return nil, Conflict("账号 %s 已处于停用状态", user.Username)
	}
	if !suspend && status == UserStatusActive {
		return nil, Conflict("账号 %s 当前就是启用状态", user.Username)
	}

	if suspend {
		// 「最后一名启用中的超管」守卫：停用他 = 整个后台没人能进。
		// 超管口径含自建 base=admin 的角色，所以按定义集合数，不只数 role=admin。
		if s.isUserSuperTier(&user) {
			count, err := s.countActiveSuperAdmins(user.ID)
			if err != nil {
				return nil, err
			}
			if count == 0 {
				return nil, Conflict("系统至少需要保留一名启用中的超级管理员")
			}
		}
	}

	now := time.Now()
	updates := map[string]any{"status": UserStatusActive}
	if suspend {
		updates["status"] = UserStatusSuspended
		updates["suspended_at"] = &now
	} else {
		updates["suspended_at"] = nil
	}
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "更新账号状态失败")
	}
	user.Status = updates["status"].(string)
	user.SuspendedAt = nil
	if suspend {
		user.SuspendedAt = &now
	}

	verb := "恢复"
	if suspend {
		verb = "停用"
	}
	s.RecordAudit(actor,
		map[bool]string{true: auditActionUserSuspend, false: auditActionUserResume}[suspend],
		"user", user.ID,
		fmt.Sprintf("%s账号：%s（角色 %s / 目标等级 %d / 操作者等级 %d）",
			verb, user.Username, user.Role, targetRank, actorRank))
	s.notify(user.ID, notifyAccountStatus,
		map[bool]string{true: "账号已被停用", false: "账号已恢复"}[suspend],
		map[bool]string{
			true:  fmt.Sprintf("赛事组停用了你的账号（操作者：%s）。停用期间无法登录与使用后台；恢复请联系赛事组。", roleString(actor)),
			false: fmt.Sprintf("赛事组恢复了你的账号（操作者：%s）。", roleString(actor)),
		}[suspend],
		"/profile")

	view := buildAdminUserView(&user)
	view.Rank = targetRank
	return view, nil
}

// countActiveSuperAdmins 数「启用中」的超管账号（排除 excludeID）。
// 超管口径与 AdminAccess 同源：role 定义本身是超管档，或 base 指向 admin。
func (s *Service) countActiveSuperAdmins(excludeID string) (int64, error) {
	superKeys := make([]string, 0, 2)
	superKeys = append(superKeys, string(model.RoleAdmin))
	if definitions, err := s.roleDefinitions(); err == nil {
		for _, definition := range definitions {
			if definition.Key != string(model.RoleAdmin) && definition.Base == string(model.RoleAdmin) {
				superKeys = append(superKeys, definition.Key)
			}
		}
	}
	var count int64
	err := s.DB.Model(&model.User{}).
		Where("role IN ? AND status <> ? AND id <> ?", superKeys, UserStatusSuspended, excludeID).
		Count(&count).Error
	return count, err
}

// isUserSuperTier 判断用户是否属于超管档（内置 admin 或 base=admin 的自建角色）。
func (s *Service) isUserSuperTier(user *model.User) bool {
	if user.Role == model.RoleAdmin {
		return true
	}
	definition, ok := s.roleDefinition(string(user.Role))
	return ok && definition != nil && definition.Base == string(model.RoleAdmin)
}

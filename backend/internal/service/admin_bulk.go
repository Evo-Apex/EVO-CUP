package service

import (
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

// 本文件是后台的两个「批量 / 代建」入口：
//
//	BulkDelete       —— 一次删多条用户 / 战队 / 赛事（逐条复用现有删除路径）
//	CreateUserByAdmin —— 运营代建账号（线下报名表收上来的选手）
//
// 为什么逐条调用现有的删除函数，而不是拼 DELETE ... WHERE id IN (...)：
// 三种资源的删除各有一堆副作用（用户要清外键、战队要清报名与成绩、赛事要清名额系统
// 与 SSE 广播），批量 SQL 会把这些副作用全部跳过，留下「库里删了、Redis 还占着」的脏状态。
// 100 条逐条删多花的几秒，比事后手工修数据便宜得多。

const (
	// bulkDeleteMax 是一次批量删除允许的最大条数。
	//
	// 与报名批量动作（registrationBulkMax）取同一个数量级：运维一次自查的合理批量；
	// 再大就会把一次 HTTP 请求拖成几十秒，前端超时重试又会对同一批数据重复施压。
	bulkDeleteMax = 100

	// 代建账号的校验口径与注册流程逐条对齐（见 RegisterUser）：
	// 用户名 3-20、密码至少 8 位、邮箱含 @ 且不超过 160。
	adminCreatePasswordMin = 8
	adminCreateEmailMax    = 160
	adminCreateEAIDMax     = 64
)

// 批量删除支持的资源名。用常量而不是散在 switch 里的字面量，
// 是为了让 handler 的审计文案与这里的校验共用同一份取值。
const (
	BulkResourceUsers       = "users"
	BulkResourceTeams       = "teams"
	BulkResourceTournaments = "tournaments"
)

// BulkResourceLabel 返回资源的中文名，审计与前端提示共用。
//
// 先归一一次再 switch：审计里存的可能是前端传来的 "user" / "用户"，
// 直接按原值 switch 会一律落到「记录」，事后看不出删的到底是哪类资源。
func BulkResourceLabel(resource string) string {
	normalized, err := normalizeBulkResource(resource)
	if err != nil {
		return "记录"
	}
	switch normalized {
	case BulkResourceUsers:
		return "用户"
	case BulkResourceTeams:
		return "战队"
	case BulkResourceTournaments:
		return "赛事"
	default:
		return "记录"
	}
}

// BulkResourceName 返回归一后的资源名（users / teams / tournaments），供审计的
// targetType 使用：审计按 targetType 筛选，存 "user" 和 "users" 会被拆成两个维度。
// 非法值原样返回（去空白后），至少能看出运营传了什么。
func BulkResourceName(raw string) string {
	if normalized, err := normalizeBulkResource(raw); err == nil {
		return normalized
	}
	return strings.TrimSpace(raw)
}

// BulkResult 是批量删除里一条记录的处理结果。
//
// 失败的条目必须带上中文原因（来自 bulkFailureMessage）：运营看到
// 「7 条成功、3 条失败」时，下一步动作取决于失败原因（权限？外键？已不存在？），
// 只给 id 等于让运营自己去猜。
type BulkResult struct {
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// normalizeBulkResource 归一资源名：接受单数、常见中文别名，其余一律 400。
//
// 为什么容错到中文：后台的批量删除按钮文案是中文，前端拼参数时写成「用户」的
// 情况真的发生过；在这里兜住比在前端逐个页面改更省事，也不会放过真正的非法值。
func normalizeBulkResource(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "users", "user", "用户":
		return BulkResourceUsers, nil
	case "teams", "team", "战队", "队伍":
		return BulkResourceTeams, nil
	case "tournaments", "tournament", "赛事", "比赛":
		return BulkResourceTournaments, nil
	default:
		return "", BadRequest("resource 只能是 users / teams / tournaments")
	}
}

// normalizeBulkIDs 清洗批量删除的 id 列表：去空、去重、查上限。
//
// 与 normalizeRegistrationIDs 同一套顺序：先去重再判上限。
// 运营从列表里勾选时很难避免重复（翻页后重新勾、Ctrl+A 再补选），
// 去重后的条数才是「真正要删几条」，用它判上限才不会误伤。
func normalizeBulkIDs(ids []string) ([]string, error) {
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
		return nil, BadRequest("请至少选择一条记录")
	}
	if len(unique) > bulkDeleteMax {
		return nil, BadRequest("一次最多删除 %d 条，请分批处理", bulkDeleteMax)
	}
	return unique, nil
}

// runBulkDelete 逐条调用 remove，把「成功 / 失败」折算成结果行，单条失败不中断整批。
//
// 为什么单独抽成纯函数：批量删除的语义（失败不中断、每条都出结果、错误翻成人话）
// 是这次改动里最容易被写错的部分，而它其实不需要数据库。
// 用假的 remove 就能覆盖「成功 + 失败混在一起」，比为了测这段去起 Postgres 便宜得多。
func runBulkDelete(ids []string, remove func(id string) error) []BulkResult {
	results := make([]BulkResult, 0, len(ids))
	for _, id := range ids {
		if err := remove(id); err != nil {
			results = append(results, BulkResult{ID: id, OK: false, Error: bulkFailureMessage(err)})
			continue
		}
		results = append(results, BulkResult{ID: id, OK: true})
	}
	return results
}

// BulkDelete 批量删除 users / teams / tournaments，逐条复用现有删除路径。
//
// 权限：
//   - 入口统一要求 staff（admin / maintainer）；
//   - 删用户是超管专属（AdminDeleteUser 自己也会拦），这里提前整体拦一次 ——
//     否则 maintainer 会拿到 100 条「仅超级管理员」的失败行，看起来像系统坏了。
//
// 返回：results 与 ids 一一对应（顺序一致），单条失败不中断整批，也不返回 error。
// 只有「参数非法 / 没有权限」这类整批都无法执行的情况才回 error。
func (s *Service) BulkDelete(actor *model.User, resource string, ids []string) ([]BulkResult, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	normalized, err := normalizeBulkResource(resource)
	if err != nil {
		return nil, err
	}
	unique, err := normalizeBulkIDs(ids)
	if err != nil {
		return nil, err
	}
	if normalized == BulkResourceUsers {
		if err := AuthorizeSuperAdmin(actor); err != nil {
			return nil, err
		}
	}

	remove := func(id string) error {
		switch normalized {
		case BulkResourceUsers:
			return s.AdminDeleteUser(actor, id)
		case BulkResourceTeams:
			return s.DeleteTeamByAdmin(actor, id)
		default:
			return s.DeleteTournament(actor, id)
		}
	}
	return runBulkDelete(unique, remove), nil
}

// AdminCreateUserInput 是 POST /api/admin/users 的入参：staff 代建账号。
//
// 为什么要有「代建」：线下报名表收上来的选手，往往只有一个 QQ / EA ID，
// 让运营拿着对方的密码登录去注册既不现实也不安全。
// 代建出来的账号直接 approved（见下），因为身份已经由运营在现场核对过。
type AdminCreateUserInput struct {
	Username     string `json:"username"`
	Email        string `json:"email"`
	Password     string `json:"password"`
	Role         string `json:"role"`
	EAID         string `json:"eaId"`
	Nickname     string `json:"nickname"`
	VerifyStatus string `json:"verifyStatus"`
}

// adminCreateUserPlan 是通过校验之后、可以直接落库的参数（全部已归一化）。
type adminCreateUserPlan struct {
	Username     string
	Email        string
	Password     string
	Role         model.Role
	EAID         string
	Nickname     string
	VerifyStatus model.VerifyStatus
}

// normalizeAdminCreateUser 校验并归一化代建账号的入参（纯函数，不碰数据库）。
//
// 校验口径逐条照搬 RegisterUser，只有三处「代建」带来的差异：
//  1. 不走验证码与每 IP 日配额 —— 代建是运营在后台点的，不是匿名注册；
//  2. role 可以由运营指定（注册永远是 player），空值仍默认 player；
//  3. verifyStatus 默认 approved —— 代建账号不该还卡在审核队列里，
//     否则运营建完还得自己再去点一次通过。
func normalizeAdminCreateUser(in AdminCreateUserInput) (adminCreateUserPlan, error) {
	var plan adminCreateUserPlan

	username := strings.TrimSpace(in.Username)
	if !usernamePattern.MatchString(username) {
		return plan, BadRequest("用户名需为 3-20 位字母、数字或下划线")
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if !strings.Contains(email, "@") || len(email) > adminCreateEmailMax {
		return plan, BadRequest("请输入有效邮箱")
	}
	// 密码先判长度再交给 bcrypt：bcrypt 对超长输入会直接报错，
	// 而「密码太短」是运营最常犯的错，应该在花一次昂贵哈希之前就说清楚。
	if len(in.Password) < adminCreatePasswordMin {
		return plan, BadRequest("密码至少 %d 位", adminCreatePasswordMin)
	}

	role := model.Role(strings.ToLower(strings.TrimSpace(in.Role)))
	if role == "" {
		role = model.RolePlayer
	}
	if !role.Valid() {
		return plan, BadRequest("未知角色：%s（可选 admin / maintainer / organizer / captain / player）", in.Role)
	}

	eaID := strings.TrimSpace(in.EAID)
	if len([]rune(eaID)) > adminCreateEAIDMax {
		return plan, BadRequest("EA ID 最多 %d 个字符", adminCreateEAIDMax)
	}

	nickname, err := normalizePlayerNickname(in.Nickname)
	if err != nil {
		return plan, err
	}
	// 昵称留空时用用户名兜底：报名名单读的是 nickname，空着会显示成一条无名的报名。
	// 用户名是 3-20 位字母数字下划线，天然满足昵称 2-24 字符的规则。
	if nickname == "" {
		nickname = username
	}

	status := model.VerifyStatus(strings.ToLower(strings.TrimSpace(in.VerifyStatus)))
	if status == "" {
		status = model.VerifyApproved
	}
	if !status.Valid() {
		return plan, BadRequest("未知审核状态：%s（可选 none / pending / approved / rejected）", in.VerifyStatus)
	}

	plan = adminCreateUserPlan{
		Username:     username,
		Email:        email,
		Password:     in.Password,
		Role:         role,
		EAID:         eaID,
		Nickname:     nickname,
		VerifyStatus: status,
	}
	return plan, nil
}

// isUniqueViolationError 判断是否唯一索引冲突。
//
// 复用词库模块里那只嗅探器：它按 duplicate key / 23505 / unique constraint
// 三种方言判断，与具体表无关。后台代建用户并发重名时，只有它能保证回 409 而不是 500。
func isUniqueViolationError(err error) bool {
	return isChatUniqueViolation(err)
}

// CreateUserByAdmin 由 staff 代建一个账号（POST /api/admin/users）。
//
// 权限：staff 可以代建普通账号；但建一个 admin 等于给权限升级，
// 与「改用户角色」同级，因此 role = admin 只留给超管。
func (s *Service) CreateUserByAdmin(actor *model.User, in AdminCreateUserInput) (*AdminUserView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	plan, err := normalizeAdminCreateUser(in)
	if err != nil {
		return nil, err
	}
	if plan.Role == model.RoleAdmin {
		if !IsSuperAdmin(actor) {
			return nil, Forbidden("仅超级管理员可创建超级管理员账号")
		}
	}

	var taken int64
	if err := s.DB.Model(&model.User{}).
		Where("LOWER(username) = ?", strings.ToLower(plan.Username)).
		Count(&taken).Error; err != nil {
		return nil, err
	}
	if taken > 0 {
		return nil, Conflict("用户名已被占用")
	}
	if err := s.DB.Model(&model.User{}).
		Where("LOWER(email) = ?", plan.Email).
		Count(&taken).Error; err != nil {
		return nil, err
	}
	if taken > 0 {
		return nil, Conflict("邮箱已被占用")
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(plan.Password), bcrypt.DefaultCost)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	user := &model.User{
		ID:           uuid.NewString(),
		Username:     plan.Username,
		Email:        plan.Email,
		PasswordHash: string(hash),
		Role:         plan.Role,
		EAID:         plan.EAID,
		Nickname:     plan.Nickname,
		VerifyStatus: plan.VerifyStatus,
	}
	// 直接 approved 的账号要留下审核痕迹：没有 verified_by / verified_at 的话，
	// 后台审核队列里会出现「已通过但不知道谁批的」记录，事后无法追责。
	if plan.VerifyStatus == model.VerifyApproved {
		user.VerifiedAt = &now
		user.VerifiedBy = actor.ID
	}
	if err := s.DB.Create(user).Error; err != nil {
		// 上面的唯一性查询只是「提前给个好文案」，最终裁判仍是唯一索引：
		// 两个运营同时建同一个用户名时，这里必须是 409 而不是 500。
		if isUniqueViolationError(err) {
			return nil, Conflict("用户名或邮箱已被占用")
		}
		return nil, ErrFromDB(err, "创建用户失败")
	}
	return buildAdminUserView(user), nil
}

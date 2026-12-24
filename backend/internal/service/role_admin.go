package service

import (
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「自定义角色」的唯一事实来源：角色列表、增删改、角色定义缓存，
// 以及「这个角色能不能进后台 / 组织者路由」的门禁判定。
//
// 设计取舍：五个内置角色由代码定义（model.Roles），roles 表只存自建角色
// （builtin=false）。权限矩阵的默认值由角色的 base（五级内置之一）决定，
// 具体能做什么仍由 role_permissions 逐格覆盖（见 permission.go）。
//
// 为什么内置角色不落库：内置角色的中文名 / 能力边界是产品口径，
// 落进 roles 表反而会出现「库里被改了、代码还按旧默认」的两套事实。

// roleDefinitionCacheTTL 是「角色定义（label / base）缓存多久」。
//
// 30s 与权限矩阵缓存的 TTL 一致：一次后台渲染会反复问「这个 key 是不是
// 自建角色、base 是什么」，每问一次都回查 DB 太浪费；而改角色时本实例
// 会立即清缓存，多实例最多晚一个 TTL 看到新定义。
const roleDefinitionCacheTTL = 30 * time.Second

// roleKeyPattern 限定自建角色的 key：2-32 位小写字母、数字或下划线。
//
// 不允许大写 / 中划线 / 点号：key 会出现在 URL、审计 target_id 与
// role_permissions.role 里，保持「小写扁平串」才不会出现「建了却选不中」。
var roleKeyPattern = regexp.MustCompile(`^[a-z0-9_]{2,32}$`)

// 内置角色的说明文案：后台角色页要能解释「超级管理员」与「管理维护员」的差异。
var builtinRoleDescriptions = map[model.Role]string{
	model.RoleAdmin:      "内置超级管理员：全站全部能力，可改用户角色、删用户与恢复备份。",
	model.RoleMaintainer: "内置管理维护员：维护赛事、报名、资讯、战队与用户资料，不能改权限 / 备份 / 站点设置。",
	model.RoleOrganizer:  "内置主播 / 爱好者：创建与维护自己提交的赛事，并查看站点分析。",
	model.RoleCaptain:    "内置战队队长：身份标记，队伍实权仍由 team.captain_id 决定。",
	model.RolePlayer:     "内置普通玩家：站内公共读写，没有任何后台能力。",
}

// RoleView 是后台角色页的一行：内置与自建角色共用同一形状。
//
// Key 与 Value 同值：角色管理页用 key，权限矩阵页的列契约是 {value,label}
// （见 frontend 的 RawPermissionRole）；两个字段一起给，接线时不必再猜。
type RoleView struct {
	Key         string `json:"key"`
	Value       string `json:"value"`
	Label       string `json:"label"`
	Base        string `json:"base"`
	BaseLabel   string `json:"baseLabel"`
	Description string `json:"description"`
	Builtin     bool   `json:"builtin"`
	// UserCount 是当前使用该角色的用户数：删除角色被 409 挡住时，
	// 前端要能直接告诉运营「还有几个账号在用」。
	UserCount int64 `json:"userCount"`
	// Rank 是身份等级分（v33 · C5）：内置五档直查、自建按 base 折算，
	// 与 AuthorizeTargetRank 用的是同一张 builtinRoleRanks 表。
	Rank int `json:"rank"`
	// OverrideCount 是 role_permissions 里该角色的覆盖行数（v33 · C5）：
	// 角色抽屉用它标「这个角色的默认矩阵被改过几格」。
	OverrideCount int64 `json:"overrideCount"`
}

// RoleTemplate 是「新建角色」的只读预设：只给「勾哪几格」，不写库。
//
// Key 是预设自身的 key（partner / caster / referee），不是它要建出来的角色 key：
// 运营套用后仍可以在新建表单里改成自己的 key，预设只决定权限的起点。
type RoleTemplate struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Description string `json:"description"`
	// Base 是模板建议继承的内置角色（v33 · E-3）：partner→maintainer、
	// caster/referee→organizer。前端选中模板时填进新建表单的 base 下拉，可改。
	Base        string          `json:"base"`
	Permissions map[string]bool `json:"permissions"`
}

// roleTemplateSpec 是一套预设的声明：Grants 只列「要打开的格」，
// 回包时再展开成完整矩阵（见 RoleTemplates）。
type roleTemplateSpec struct {
	Key         string
	Label       string
	Description string
	// Base 是建议继承的内置角色（v33 · E-3），见 RoleTemplate.Base。
	Base   string
	Grants []string
}

// roleTemplateSpecs 是三套预设（合作方 / 主播 / 裁判），顺序即后台下拉顺序。
//
// 只是「新建角色时的一次勾选」：不写 roles 表、也不写 role_permissions，
// 运营套用后仍能在权限页逐格改。不预置成 roles 表里的行，是因为预置行
// 会变成「删不掉 / 改不动」的假内置角色，而且一次升级不知道该不该覆盖
// 运营已经改过的那一格。
var roleTemplateSpecs = []roleTemplateSpec{
	{
		Key:         "partner",
		Label:       "合作方",
		Description: "外部合作方：查看站点分析。",
		Base:        "maintainer",
		Grants:      []string{PermAnalyticsRead},
	},
	{
		Key:         "caster",
		Label:       "主播",
		Description: "赛事主播：可创建与编辑自己提交的赛事，并查看站点分析。",
		Base:        "organizer",
		Grants:      []string{PermTournamentsCreate, PermTournamentsUpdate, PermAnalyticsRead},
	},
	{
		Key:         "referee",
		Label:       "裁判",
		Description: "赛事裁判：可创建与编辑赛事，并处置反馈（举报与建议的分诊）。",
		Base:        "organizer",
		Grants:      []string{PermTournamentsCreate, PermTournamentsUpdate, PermFeedbackManage},
	},
}

// RoleTemplates 返回三套只读角色预设（每次都是新的 map / 切片）。
//
// permissions 返回完整矩阵而不是只留 true 的键：前端权限页按目录渲染复选框，
// 直接读布尔即可；只给 true 的键会让「没勾」与「没有这一格」在前端混在一起，
// 套用模板时还得自己补一遍 false。
//
// 每次都新建 map：调用方（handler 序列化 / 测试）改了返回值，不会把下一份
// 预设一起改掉 —— 一个全局 map 被谁原地写一格，下一次请求看到的模板就脏了。
func RoleTemplates() []RoleTemplate {
	out := make([]RoleTemplate, 0, len(roleTemplateSpecs))
	for _, spec := range roleTemplateSpecs {
		permissions := make(map[string]bool, len(permissionCatalog))
		for _, info := range permissionCatalog {
			permissions[info.Key] = false
		}
		for _, key := range spec.Grants {
			permissions[key] = true
		}
		// 旧键 → 新键的单向展开：预设里给了 feedback.manage 时必须连
		// feedback.read 一起给，否则套用后「能处置、不能看」，与权限矩阵
		// 里 manage 天然包含 read 的语义对不上（见 permissionAliases）。
		resolvePermissionAliases(permissions, nil)
		out = append(out, RoleTemplate{
			Key:         spec.Key,
			Label:       spec.Label,
			Description: spec.Description,
			Base:        spec.Base,
			Permissions: permissions,
		})
	}
	return out
}

// normalizeRoleKey 统一角色 key 的大小写与空白。
func normalizeRoleKey(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// validateRoleKeyFormat 校验自建角色 key 的形状（不做「是否重复」的 DB 检查）。
func validateRoleKeyFormat(key string) error {
	if !roleKeyPattern.MatchString(key) {
		return BadRequest("角色 key 需为 2-32 位小写字母、数字或下划线")
	}
	return nil
}

// normalizeRoleBase 校验自建角色继承的内置角色；空值默认 player。
//
// 默认 player 而不是 maintainer：建角色时漏传 base 是最常见的手滑，
// 落到最低权限最多是「没给够」，落到维护员就是一次提权。
func normalizeRoleBase(raw string) (string, error) {
	base := model.Role(strings.ToLower(strings.TrimSpace(raw)))
	if base == "" {
		return string(model.RolePlayer), nil
	}
	if !base.Valid() {
		return "", BadRequest("继承角色只能是 admin / maintainer / organizer / captain / player")
	}
	return string(base), nil
}

// normalizeRoleLabel 校验角色名称：2-32 个字符（按字符数，不按字节）。
func normalizeRoleLabel(raw string) (string, error) {
	label := strings.TrimSpace(raw)
	length := len([]rune(label))
	if length < 2 || length > 32 {
		return "", BadRequest("角色名称需为 2-32 个字符")
	}
	return label, nil
}

// normalizeRoleDescription 校验角色说明：最多 160 个字符（与模型列一致）。
func normalizeRoleDescription(raw string) (string, error) {
	description := strings.TrimSpace(raw)
	if len([]rune(description)) > 160 {
		return "", BadRequest("角色说明最多 160 个字符")
	}
	return description, nil
}

// builtinRoleDefinition 把五个内置角色映射成与 roles 表同形状的定义。
//
// Base 等于 key 本身：内置角色不继承别人，它们的默认矩阵就由自己决定。
func builtinRoleDefinition(role string) (*model.RoleDefinition, bool) {
	value := model.Role(role)
	if !value.Valid() {
		return nil, false
	}
	return &model.RoleDefinition{
		Key:         string(value),
		Label:       value.Label(),
		Base:        string(value),
		Description: builtinRoleDescriptions[value],
		Builtin:     true,
	}, true
}

// builtinRoleDefinitions 按 model.Roles() 的顺序返回五个内置角色（每次新切片）。
func builtinRoleDefinitions() []*model.RoleDefinition {
	roles := model.Roles()
	out := make([]*model.RoleDefinition, 0, len(roles))
	for _, role := range roles {
		definition, ok := builtinRoleDefinition(string(role))
		if ok {
			out = append(out, definition)
		}
	}
	return out
}

// builtinRoleRanks 是内置角色的等级表（v33 · C2 身份等级闸门）。
//
// 档位刻意留了间距（10 一档）：将来插入新内置角色时有地方放，
// 不用为了排序去改所有既有值。自建角色不单独设档 —— 按 base 折算。
var builtinRoleRanks = map[string]int{
	string(model.RoleAdmin):      50,
	string(model.RoleMaintainer): 40,
	string(model.RoleOrganizer):  30,
	string(model.RoleCaptain):    20,
	string(model.RolePlayer):     10,
}

// RoleRank 返回角色 key 的等级分：内置五档直查，自建角色按 base 折算，
// 未知角色按 player（最低档）处理。
// 等级只用于「身份级操作」的相对高低判定（AuthorizeTargetRank），
// 不是展示字段 —— 前端要展示时读 /api/admin/roles 回包，不硬编码这份表。
func (s *Service) RoleRank(role string) int {
	key := strings.TrimSpace(role)
	if rank, ok := builtinRoleRanks[key]; ok {
		return rank
	}
	// 自建角色：解析不到定义（无 DB / 未知 key）时 definition 为 nil，按最低档兜底。
	if definition, ok := s.roleDefinition(key); ok && definition != nil {
		if rank, ok := builtinRoleRanks[definition.Base]; ok {
			return rank
		}
	}
	return builtinRoleRanks[string(model.RolePlayer)]
}

// RoleRankForUser 返回某用户实际持有的等级分：/api/me/permissions 用它回 rank，
// 用户页改密码闸门据此灰掉「目标等级更高」的行，与服务端 AuthorizeTargetRank 同源。
func (s *Service) RoleRankForUser(user *model.User) int {
	if user == nil {
		return builtinRoleRanks[string(model.RolePlayer)]
	}
	return s.RoleRank(roleString(user))
}

// roleDefinitionCacheEntry 是缓存里的一份角色定义（存值而不是指针，避免共享改写）。
type roleDefinitionCacheEntry struct {
	definition model.RoleDefinition
	expires    time.Time
}

// roleDefinitionCacheStore 是「角色 key → 自建角色定义」的进程内缓存。
type roleDefinitionCacheStore struct {
	mu      sync.Mutex
	entries map[string]roleDefinitionCacheEntry
}

var roleDefinitionCache = &roleDefinitionCacheStore{
	entries: make(map[string]roleDefinitionCacheEntry),
}

func (c *roleDefinitionCacheStore) get(role string, now time.Time) (model.RoleDefinition, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[role]
	if !ok {
		return model.RoleDefinition{}, false
	}
	if !now.Before(entry.expires) {
		delete(c.entries, role)
		return model.RoleDefinition{}, false
	}
	return entry.definition, true
}

func (c *roleDefinitionCacheStore) put(definition *model.RoleDefinition, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries[definition.Key] = roleDefinitionCacheEntry{
		definition: *definition,
		expires:    now.Add(roleDefinitionCacheTTL),
	}
}

// drop 清掉指定角色的定义缓存；不带参数表示全清。
func (c *roleDefinitionCacheStore) drop(roles ...string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(roles) == 0 {
		c.entries = make(map[string]roleDefinitionCacheEntry)
		return
	}
	for _, role := range roles {
		delete(c.entries, role)
	}
}

// roleDefinition 解析一个角色 key（v33 · C6 起内置角色也有 DB 行）。
//
// 解析规则：
//   - 先查 roles 表（含墓碑判断）：有活行 → 行说了算，内置 key 的行叠上
//     代码合成值兜底空字段（Builtin 恒为 true）；有墓碑行 → 该角色已删，
//     返回「不存在」—— 墓碑必须在这里拦，否则合成兜底会让删掉的内置角色复活；
//   - 没有行（种子前的老库）：内置 key 落回代码合成定义，其余未知角色回 false。
//
// 缓存照旧 30s TTL、写路径精确失效：内置角色的解析从「纯内存」变成
// 「一次带索引的主键查询」，热路径必须继续吃缓存。
func (s *Service) roleDefinition(role string) (*model.RoleDefinition, bool) {
	role = normalizeRoleKey(role)
	synth, isBuiltin := builtinRoleDefinition(role)
	if role == "" || s == nil || s.DB == nil {
		return synth, isBuiltin
	}
	if cached, ok := roleDefinitionCache.get(role, time.Now()); ok {
		return &cached, true
	}
	var row model.RoleDefinition
	err := s.DB.Where("key = ?", role).First(&row).Error
	var merged *model.RoleDefinition
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		merged = synth
	case err != nil:
		log.Printf("roles: 读取角色 %s 失败: %v", role, err)
		merged = synth
	case row.DeletedAt != nil:
		// 墓碑：后台删掉的内置角色。物理行还在（唯一键占位），
		// 但对所有解析方表现为「不存在」。
		merged = nil
	default:
		merged = &row
		if isBuiltin {
			merged.Builtin = true
			if merged.Label == "" {
				merged.Label = synth.Label
			}
			if merged.Base == "" {
				merged.Base = synth.Base
			}
		}
	}
	if merged != nil {
		roleDefinitionCache.put(merged, time.Now())
		return merged, true
	}
	return nil, false
}

// roleDefinitions 返回「内置 + 自建」的全部角色定义（内置在前，自建按创建顺序）。
//
// v33 · C6：内置五个角色的中文名 / 继承 / 说明可能被后台改过（DB 行说了算），
// 所以这里把 DB 行逐 key 叠到合成定义上；墓碑行（deleted_at 非空）不进列表。
func (s *Service) roleDefinitions() ([]*model.RoleDefinition, error) {
	definitions := builtinRoleDefinitions()
	index := make(map[string]*model.RoleDefinition, len(definitions))
	for _, definition := range definitions {
		index[definition.Key] = definition
	}
	if s == nil || s.DB == nil {
		return definitions, nil
	}
	var rows []model.RoleDefinition
	if err := s.DB.Where("deleted_at IS NULL").
		Order("created_at ASC, key ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		row := &rows[i]
		if existing, ok := index[row.Key]; ok && existing.Builtin {
			// 内置角色的 DB 行：行内容覆盖合成值（空字段保留代码口径）。
			if row.Label != "" {
				existing.Label = row.Label
			}
			if row.Base != "" {
				existing.Base = row.Base
			}
			existing.Description = row.Description
			continue
		}
		row.Builtin = false
		definitions = append(definitions, row)
	}
	return definitions, nil
}

// roleViewFromDefinition 把角色定义转成后台展示形状。
func roleViewFromDefinition(definition *model.RoleDefinition, userCount, overrideCount int64) *RoleView {
	base := definition.Base
	baseLabel := base
	if role := model.Role(base); role.Valid() {
		baseLabel = role.Label()
	}
	return &RoleView{
		Key:           definition.Key,
		Value:         definition.Key,
		Label:         definition.Label,
		Base:          base,
		BaseLabel:     baseLabel,
		Description:   definition.Description,
		Builtin:       definition.Builtin,
		UserCount:     userCount,
		Rank:          roleRankForDefinition(definition),
		OverrideCount: overrideCount,
	}
}

// roleRankForDefinition 是 RoleRank 的定义版：内置角色按自身档位，
// 自建角色按 base 折算。与 AuthorizeTargetRank 用同一张表，
// 保证「页面上看到的等级」与「闸门判的等级」永远一致。
func roleRankForDefinition(definition *model.RoleDefinition) int {
	if definition == nil {
		return builtinRoleRanks[string(model.RolePlayer)]
	}
	if definition.Builtin {
		if rank, ok := builtinRoleRanks[definition.Key]; ok {
			return rank
		}
	}
	if rank, ok := builtinRoleRanks[definition.Base]; ok {
		return rank
	}
	return builtinRoleRanks[string(model.RolePlayer)]
}

// roleOverrideCounts 统计每个角色在 role_permissions 里的覆盖行数
// （一次 GROUP BY，与 roleUserCounts 同构）。
func (s *Service) roleOverrideCounts() (map[string]int64, error) {
	counts := map[string]int64{}
	if s == nil || s.DB == nil {
		return counts, nil
	}
	type roleCountRow struct {
		Role  string
		Total int64
	}
	var rows []roleCountRow
	if err := s.DB.Model(&model.RolePermission{}).
		Select("role, COUNT(*) AS total").
		Group("role").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		counts[row.Role] = row.Total
	}
	return counts, nil
}

// roleUserCounts 统计每个角色当前的用户数（一次 GROUP BY，不逐角色查）。
func (s *Service) roleUserCounts() (map[string]int64, error) {
	counts := map[string]int64{}
	if s == nil || s.DB == nil {
		return counts, nil
	}
	type roleCountRow struct {
		Role  string
		Total int64
	}
	var rows []roleCountRow
	if err := s.DB.Model(&model.User{}).
		Select("role, COUNT(*) AS total").
		Group("role").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		counts[row.Role] = row.Total
	}
	return counts, nil
}

// roleUserCount 统计单个角色当前的用户数。
func (s *Service) roleUserCount(role string) (int64, error) {
	if s == nil || s.DB == nil {
		return 0, nil
	}
	var count int64
	err := s.DB.Model(&model.User{}).Where("role = ?", role).Count(&count).Error
	return count, err
}

// RoleExists 判断角色 key 是否存在（内置或自建）。
//
// 供「改用户角色」的路径复用：admin.go / admin_bulk.go 现在只认五级内置，
// 接线后应改成调用本方法（或 ValidateRoleAssignment），否则自建角色
// 建得出来却永远选不上。
func (s *Service) RoleExists(role string) bool {
	_, ok := s.roleDefinition(role)
	return ok
}

// ValidateRoleAssignment 校验「把用户改成这个角色」是否合法，返回归一后的 key。
//
// 返回 400「未知角色」而不是静默回落到 player：一次拼写错误就把人降成
// 普通玩家，运营会以为「角色改成功了」，实际上一夜之间后台全没了。
func (s *Service) ValidateRoleAssignment(role string) (string, error) {
	key := normalizeRoleKey(role)
	if key == "" {
		return "", BadRequest("请选择角色")
	}
	if !s.RoleExists(key) {
		return "", BadRequest("未知角色：%s（内置或后台自建的角色才能分配）", role)
	}
	return key, nil
}

// adminAccessForDefinition 判断角色定义能否进 /api/admin。
//
// 规则：内置 admin / maintainer，或自建角色的 base 是 admin / maintainer。
// 只看 base 不逐格看权限：进不了后台的人连「改自己那格权限」的页面都看不到。
func adminAccessForDefinition(definition *model.RoleDefinition) bool {
	if definition == nil {
		return false
	}
	if definition.Builtin {
		return definition.Key == string(model.RoleAdmin) || definition.Key == string(model.RoleMaintainer)
	}
	return definition.Base == string(model.RoleAdmin) || definition.Base == string(model.RoleMaintainer)
}

// organizerAccessForDefinition 判断角色定义能否进 /api/organizer。
//
// 只看内置 organizer 与 base=organizer 的自建角色：staff 走 /api/admin，
// 放在这里会让「组织者工作台」变成第二套后台入口。
func organizerAccessForDefinition(definition *model.RoleDefinition) bool {
	if definition == nil {
		return false
	}
	if definition.Builtin {
		return definition.Key == string(model.RoleOrganizer)
	}
	return definition.Base == string(model.RoleOrganizer)
}

// AdminAccess 判断某角色能否进 /api/admin。
//
// 这是 adminOnly 中间件的最终口径（lead 接线时把 service.IsAdmin(user)
// 替换成本方法）：自建 base=admin/maintainer 的角色也能进后台。
func (s *Service) AdminAccess(role string) bool {
	definition, ok := s.roleDefinition(role)
	if !ok {
		return false
	}
	return adminAccessForDefinition(definition)
}

// OrganizerAccess 判断某角色能否进 /api/organizer。
func (s *Service) OrganizerAccess(role string) bool {
	definition, ok := s.roleDefinition(role)
	if !ok {
		return false
	}
	return organizerAccessForDefinition(definition)
}

// ListRoles 返回全部角色（内置在前、自建按创建顺序），并带上用户数与覆盖行数。
//
// 内置角色也在这里返回：后台角色页是一张完整的表，前端不该再维护一份
// 「内置五角色」的本地字典 —— 两边各存一份中文名，迟早会漂移。
func (s *Service) ListRoles() ([]*RoleView, error) {
	definitions, err := s.roleDefinitions()
	if err != nil {
		return nil, ErrFromDB(err, "读取角色失败")
	}
	counts, err := s.roleUserCounts()
	if err != nil {
		return nil, ErrFromDB(err, "统计角色用户数失败")
	}
	overrides, err := s.roleOverrideCounts()
	if err != nil {
		return nil, ErrFromDB(err, "统计角色覆盖失败")
	}
	views := make([]*RoleView, 0, len(definitions))
	for _, definition := range definitions {
		views = append(views, roleViewFromDefinition(definition, counts[definition.Key], overrides[definition.Key]))
	}
	return views, nil
}

// RoleMatrix 返回后台权限页要的全部数据：动态角色列表 + 完整矩阵。
//
// 一次取全而不是 handler 里分两次查：角色列表与矩阵必须来自同一批角色，
// 否则「刚建出来的角色出现在表头、矩阵里却没有列」会让前端渲染出空格子。
func (s *Service) RoleMatrix() ([]*RoleView, map[string]map[string]bool, error) {
	views, err := s.ListRoles()
	if err != nil {
		return nil, nil, err
	}
	matrix := make(map[string]map[string]bool, len(views))
	for _, view := range views {
		matrix[view.Key] = s.PermissionsForRole(view.Key)
	}
	return views, matrix, nil
}

// CreateRole 新建一个自建角色（roles.manage）。
//
// Base 表示继承哪一级内置权限：默认矩阵取 base 的默认矩阵，
// 之后仍可以逐格覆盖；它不改变角色 key，也不复制内置角色的身份。
func (s *Service) CreateRole(actor *model.User, key, label, base, description string) (*RoleView, error) {
	if err := s.RequirePermissionForUser(actor, PermRolesManage); err != nil {
		return nil, err
	}
	key = normalizeRoleKey(key)
	if err := validateRoleKeyFormat(key); err != nil {
		return nil, err
	}
	// 内置 key 不能被自建角色占用：两个「admin」会让 IsSuperAdmin、
	// adminOnly 与 JWT 里的 role 指向两份不同的能力。
	if builtin, ok := builtinRoleDefinition(key); ok {
		return nil, Conflict("角色 %s 是内置角色，不能重复创建", builtin.Label)
	}
	baseKey, err := normalizeRoleBase(base)
	if err != nil {
		return nil, err
	}
	labelText, err := normalizeRoleLabel(label)
	if err != nil {
		return nil, err
	}
	descriptionText, err := normalizeRoleDescription(description)
	if err != nil {
		return nil, err
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	var existing int64
	if err := s.DB.Model(&model.RoleDefinition{}).
		Where("key = ?", key).
		Count(&existing).Error; err != nil {
		return nil, ErrFromDB(err, "检查角色失败")
	}
	if existing > 0 {
		return nil, Conflict("角色 %s 已存在", key)
	}

	actorID := ""
	if actor != nil {
		actorID = actor.ID
	}
	definition := &model.RoleDefinition{
		Key:         key,
		Label:       labelText,
		Base:        baseKey,
		Description: descriptionText,
		Builtin:     false,
		CreatedBy:   actorID,
		CreatedAt:   time.Now().UTC(),
	}
	if err := s.DB.Create(definition).Error; err != nil {
		if isUniqueViolationError(err) {
			return nil, Conflict("角色 %s 已存在", key)
		}
		return nil, ErrFromDB(err, "创建角色失败")
	}
	// 新角色还没有覆盖，但基类可能刚从缓存里读过：两缓存都清一次。
	roleDefinitionCache.drop(key)
	rolePermissionCache.drop(key)
	s.RecordAudit(actor, "role.create", "role", key,
		fmt.Sprintf("创建角色「%s」（%s），继承%s", labelText, key, model.Role(baseKey).Label()))
	return roleViewFromDefinition(definition, 0, 0), nil
}

// UpdateRole 修改角色的名称 / 继承 / 说明（roles.manage）。
//
// v33 · C6：内置角色也能改了 —— 五个内置角色的定义行由启动种子补进 roles 表，
// 改的是 DB 行，代码合成值退位成「没行时的兜底」。改内置角色的继承同样合法：
// 默认矩阵跟着 base 走，逐格覆盖继续生效；「代码产品口径」的口径由种子保证
// （行被删掉墓碑挡着，不会自己回来一个旧版本）。
func (s *Service) UpdateRole(actor *model.User, key string, label, base, description *string) (*RoleView, error) {
	if err := s.RequirePermissionForUser(actor, PermRolesManage); err != nil {
		return nil, err
	}
	key = normalizeRoleKey(key)
	definition, ok := s.roleDefinition(key)
	if !ok {
		return nil, NotFound("角色不存在")
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}

	updates := map[string]any{}
	changes := make([]string, 0, 3)
	if label != nil {
		value, err := normalizeRoleLabel(*label)
		if err != nil {
			return nil, err
		}
		if value != definition.Label {
			updates["label"] = value
			changes = append(changes, "名称")
		}
	}
	if base != nil {
		value, err := normalizeRoleBase(*base)
		if err != nil {
			return nil, err
		}
		if value != definition.Base {
			updates["base"] = value
			changes = append(changes, "继承")
		}
	}
	if description != nil {
		value, err := normalizeRoleDescription(*description)
		if err != nil {
			return nil, err
		}
		if value != definition.Description {
			updates["description"] = value
			changes = append(changes, "说明")
		}
	}
	if len(updates) == 0 {
		return nil, BadRequest("没有需要修改的角色字段")
	}

	// v33 · C6：DB 行可能还不存在（补种之前的老库改内置角色）—— 先物化再更新。
	// 物化行带上代码合成值，「没改过的字段」保持代码口径而不是空串。
	var row model.RoleDefinition
	err := s.DB.Where("key = ?", key).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row = model.RoleDefinition{
			Key:         key,
			Label:       definition.Label,
			Base:        definition.Base,
			Description: definition.Description,
			Builtin:     definition.Builtin,
			CreatedAt:   time.Now().UTC(),
		}
		if actor != nil {
			row.CreatedBy = actor.ID
		}
		if err := s.DB.Create(&row).Error; err != nil {
			if isUniqueViolationError(err) {
				return nil, Conflict("角色 %s 已存在", key)
			}
			return nil, ErrFromDB(err, "创建角色定义失败")
		}
	} else if err != nil {
		return nil, ErrFromDB(err, "读取角色行失败")
	}

	if err := s.DB.Model(&model.RoleDefinition{}).
		Where("key = ?", key).
		Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "更新角色失败")
	}
	// 定义变了：base 会改默认矩阵，label 影响审计与页面，两缓存都清。
	roleDefinitionCache.drop(key)
	rolePermissionCache.drop(key)
	s.RecordAudit(actor, "role.update", "role", key,
		fmt.Sprintf("更新角色「%s」（%s）：%s", definition.Label, key, strings.Join(changes, "、")))
	count, err := s.roleUserCount(key)
	if err != nil {
		return nil, ErrFromDB(err, "统计角色用户数失败")
	}
	overrides, err := s.roleOverrideCounts()
	if err != nil {
		return nil, ErrFromDB(err, "统计角色覆盖失败")
	}
	updated, ok := s.roleDefinition(key)
	if !ok {
		return nil, NotFound("角色不存在")
	}
	return roleViewFromDefinition(updated, count, overrides[key]), nil
}

// DeleteRole 删除一个角色（roles.manage）。
//
// 三条拒绝（内置 / 自建通用）：
//  1. 仍有用户使用该角色时 409 —— 删掉后这些账号的 role 指向不存在的 key，
//     所有权限判定都会落到「全部 false」，等于一次性把一批人锁在站外；
//  2. 角色的权限覆盖随角色一起删（同一事务）—— 留着孤儿行只会在下次
//     建同名角色时把旧能力悄悄带回来。
//
// v33 · C6 的两种删法：
//   - 自建角色物理删：key 可以再用，语义不变；
//   - 内置角色写墓碑（deleted_at）：物理行保留占住唯一键 ——
//     EnsureBuiltinRoleRows 与 roleDefinition 都认墓碑，
//     否则下一次重启补种就把删掉的内置角色填回来了。
func (s *Service) DeleteRole(actor *model.User, key string) error {
	if err := s.RequirePermissionForUser(actor, PermRolesManage); err != nil {
		return err
	}
	key = normalizeRoleKey(key)
	definition, ok := s.roleDefinition(key)
	if !ok {
		return NotFound("角色不存在")
	}
	if s.DB == nil {
		return databaseUnavailable()
	}
	count, err := s.roleUserCount(key)
	if err != nil {
		return ErrFromDB(err, "统计角色用户数失败")
	}
	if count > 0 {
		return Conflict("仍有 %d 个用户使用角色「%s」，请先调整这些用户的角色", count, definition.Label)
	}

	err = s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("role = ?", key).Delete(&model.RolePermission{}).Error; err != nil {
			return err
		}
		if definition.Builtin {
			// 内置角色的墓碑化：行可能不存在（补种之前就删）—— 直接落一条
			// 带 deleted_at 的行，语义与「更新已有行为墓碑」完全一致。
			now := time.Now().UTC()
			var existing model.RoleDefinition
			findErr := tx.Where("key = ?", key).First(&existing).Error
			if findErr != nil && !errors.Is(findErr, gorm.ErrRecordNotFound) {
				return findErr
			}
			if errors.Is(findErr, gorm.ErrRecordNotFound) {
				tombstone := &model.RoleDefinition{
					Key:         key,
					Label:       definition.Label,
					Base:        definition.Base,
					Description: definition.Description,
					Builtin:     true,
					CreatedAt:   now,
					DeletedAt:   &now,
				}
				if actor != nil {
					tombstone.CreatedBy = actor.ID
				}
				return tx.Create(tombstone).Error
			}
			return tx.Model(&model.RoleDefinition{}).
				Where("key = ?", key).
				Update("deleted_at", now).Error
		}
		result := tx.Where("key = ?", key).Delete(&model.RoleDefinition{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("角色不存在")
	}
	if err != nil {
		return ErrFromDB(err, "删除角色失败")
	}
	roleDefinitionCache.drop(key)
	rolePermissionCache.drop(key)
	verb := "删除角色"
	if definition.Builtin {
		verb = "归档内置角色"
	}
	s.RecordAudit(actor, "role.delete", "role", key,
		fmt.Sprintf("%s「%s」（%s）", verb, definition.Label, key))
	return nil
}

// EnsureBuiltinRoleRows 把五个内置角色补种进 roles 表（v33 · C6，启动时调用）。
//
// 只补「整表查无此 key」的行：
//   - 活行已存在 → 跳过（后台可能改过名称 / 继承 / 说明，种子不许覆盖编辑）；
//   - 墓碑行存在 → 也跳过（那是运营刻意归档的，重启不该复活）。
//
// 失败只打日志不阻断启动：补种失败时 roleDefinition 会落回代码合成定义，
// 站点行为不变，只是内置角色暂时不可编辑 —— 与 C6 之前的世界等价。
func (s *Service) EnsureBuiltinRoleRows() {
	if s == nil || s.DB == nil {
		return
	}
	seeded := 0
	// 波 P43：存在性一次 IN 查完（启动路径，之前逐角色一次 COUNT）。
	presentKeys := map[string]bool{}
	definitions := builtinRoleDefinitions()
	allKeys := make([]string, 0, len(definitions))
	for _, d := range definitions {
		allKeys = append(allKeys, d.Key)
	}
	var existingKeys []string
	if err := s.DB.Model(&model.RoleDefinition{}).
		Where("key IN ?", allKeys).Pluck("key", &existingKeys).Error; err == nil {
		for _, k := range existingKeys {
			presentKeys[k] = true
		}
	}
	for _, definition := range definitions {
		if presentKeys[definition.Key] {
			continue
		}
		row := &model.RoleDefinition{
			Key:         definition.Key,
			Label:       definition.Label,
			Base:        definition.Base,
			Description: definition.Description,
			Builtin:     true,
			CreatedAt:   time.Now().UTC(),
		}
		if err := s.DB.Create(row).Error; err != nil {
			log.Printf("roles: 补种内置角色 %s 失败: %v", definition.Key, err)
			continue
		}
		seeded++
	}
	if seeded > 0 {
		log.Printf("roles: 补种 %d 个内置角色定义行", seeded)
		roleDefinitionCache.drop()
	}
}

// ---------------------------------------------------------------------------
// v33 · C5：角色抽屉的三件套 —— 详情 / 整矩阵批量保存 / 一键重置
// ---------------------------------------------------------------------------

// RoleDetailView 是角色抽屉（GET /api/admin/roles/:key）的完整回包。
//
// 三个矩阵口径必须分清：
//   - Role：展示形状（含 rank / overrideCount / userCount）；
//   - BasePermissions：该角色 base 的「默认矩阵」—— 抽屉里画勾选的基准线；
//   - Permissions：默认 + 覆盖之后的「最终矩阵」—— 抽屉里当前生效的值。
//
// 抽屉要同时拿到两份：只给最终矩阵，运营看不出哪几格是改过的；
// 只给覆盖行，运营看不出「没勾的格是默认没有还是被我关了」。
type RoleDetailView struct {
	Role            *RoleView       `json:"role"`
	BasePermissions map[string]bool `json:"basePermissions"`
	Permissions     map[string]bool `json:"permissions"`
}

// RoleDetail 返回一个角色的抽屉数据（adminAccess 即可，不改写）。
//
// 与 matrix 接口同级的只读闸门：能看到后台就能看单个角色的完整口径；
// 写路径（BulkSet / Reset）才要 permissions.manage。
func (s *Service) RoleDetail(actor *model.User, key string) (*RoleDetailView, error) {
	if !s.AdminAccess(roleString(actor)) {
		return nil, Forbidden("仅管理员可执行此操作")
	}
	key = normalizeRoleKey(key)
	definition, ok := s.roleDefinition(key)
	if !ok {
		return nil, NotFound("角色不存在")
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	count, err := s.roleUserCount(definition.Key)
	if err != nil {
		return nil, ErrFromDB(err, "统计角色用户数失败")
	}
	overrides, err := s.roleOverrideCounts()
	if err != nil {
		return nil, ErrFromDB(err, "统计角色覆盖失败")
	}
	base := definition.Base
	if !model.Role(base).Valid() {
		base = string(model.RolePlayer)
	}
	basePermissions := defaultPermissionsForRole(base)
	fillPageAccessDefaults(basePermissions)
	return &RoleDetailView{
		Role:            roleViewFromDefinition(definition, count, overrides[definition.Key]),
		BasePermissions: basePermissions,
		Permissions:     s.PermissionsForRole(definition.Key),
	}, nil
}

// rolePermissionDiff 把「目标矩阵」与「默认矩阵」折成覆盖表的写删两组。
//
// 规则只有一条：**与默认值相同的格不留覆盖行**。
//   - 目标 true、默认 false → UPSERT allowed=true；
//   - 目标 false、默认 true → UPSERT allowed=false（显式关）；
//   - 目标与默认相同（无论 true/false）→ DELETE 覆盖行。
//
// 为什么不是「只写传了 true 的格」：抽屉提交的是完整矩阵，
// 一格都没传的语义是「回到默认」—— 若只写 true，取消勾选就永远删不掉
// 那条 false 覆盖，重置只能整表清空。差集写法让「批量保存」天然幂等：
// 同一份矩阵提交 N 次，覆盖表收敛到同一状态。
//
// 只处理 catalog 里存在的键；矩阵里多出来的未知键直接忽略（与
// applyRoleOverrides 的脏键口径一致）。返回 (要写的行, 要删的键列表, 变更格数)。
func rolePermissionDiff(role string, defaults map[string]bool, target map[string]bool, updatedBy string, now time.Time) (rows []model.RolePermission, resetKeys []string) {
	rows = make([]model.RolePermission, 0, len(permissionCatalog)+len(pageAccessDefs))
	resetKeys = make([]string, 0, 8)
	for _, key := range diffablePermissionKeys() {
		want, known := target[key]
		if !known {
			continue
		}
		if want == defaults[key] {
			resetKeys = append(resetKeys, key)
			continue
		}
		rows = append(rows, model.RolePermission{
			Role:       role,
			Permission: key,
			Allowed:    want,
			UpdatedBy:  updatedBy,
			UpdatedAt:  now,
		})
	}
	return rows, resetKeys
}

// BulkSetRolePermissions 用一份完整矩阵整体保存某角色的覆盖（permissions.manage）。
//
// 与 SetRolePermission（一次一格）的关系：抽屉里勾完 28 格再逐格 PATCH 是
// 28 次往返、28 条审计；这里一次事务落盘，审计一条汇总。单格接口保留给
// 老矩阵页。
//
// 差集语义见 rolePermissionDiff：与默认相同的格清成无覆盖，
// 所以「整份默认矩阵」提交上去等价于 ResetRolePermissions。
func (s *Service) BulkSetRolePermissions(actor *model.User, role string, matrix map[string]bool) (*RoleDetailView, error) {
	// user 感知闸门（同 permission.go SetRolePermission 那条理由）：
	// 个人覆盖开了 permissions.manage 的人在这里也要放行，
	// 角色层与个人层不能再各判各的。
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return nil, err
	}
	role = normalizeRoleKey(role)
	definition, ok := s.roleDefinition(role)
	if !ok {
		return nil, BadRequest("未知角色：%s（内置或后台自建的角色才能配置权限）", role)
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	base := definition.Base
	if !model.Role(base).Valid() {
		base = string(model.RolePlayer)
	}
	defaults := defaultPermissionsForRole(base)
	// 页面键基准恒开放：不补默认的话「关掉页面」撞基准缺省 false 被当相等，
	// 覆盖永远写不进去（个人层同款坑，修在一处口径）。
	fillPageAccessDefaults(defaults)
	updatedBy := ""
	if actor != nil {
		updatedBy = actor.ID
	}
	now := time.Now().UTC()
	upserts, resetKeys := rolePermissionDiff(role, defaults, matrix, updatedBy, now)

	err := s.DB.Transaction(func(tx *gorm.DB) error {
		for i := range upserts {
			row := upserts[i]
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "role"}, {Name: "permission"}},
				DoUpdates: clause.AssignmentColumns([]string{"allowed", "updated_by", "updated_at"}),
			}).Create(&row).Error; err != nil {
				return err
			}
		}
		if len(resetKeys) > 0 {
			if err := tx.Where("role = ? AND permission IN ?", role, resetKeys).
				Delete(&model.RolePermission{}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, ErrFromDB(err, "保存角色权限失败")
	}

	rolePermissionCache.drop(role)
	changed := len(upserts)
	s.RecordAudit(actor, "permission.bulk", "role", role,
		fmt.Sprintf("批量保存角色「%s」权限：写入 %d 格、回收 %d 格覆盖（共 %d 格改动）",
			definition.Label, changed, len(resetKeys), changed+len(resetKeys)))

	view, err := s.RoleDetail(actor, role)
	if err != nil {
		return nil, err
	}
	return view, nil
}

// ResetRolePermissions 清掉某角色的全部覆盖行，回到 base 默认矩阵（permissions.manage）。
//
// 与「提交一份默认矩阵」的 BulkSet 等价，但审计语义更直白：
// 一条「重置」记录，而不是「写入 0 格、回收 N 格」。
func (s *Service) ResetRolePermissions(actor *model.User, role string) (*RoleDetailView, error) {
	if err := s.RequirePermissionForUser(actor, PermPermissionsManage); err != nil {
		return nil, err
	}
	role = normalizeRoleKey(role)
	definition, ok := s.roleDefinition(role)
	if !ok {
		return nil, BadRequest("未知角色：%s（内置或后台自建的角色才能配置权限）", role)
	}
	if s.DB == nil {
		return nil, databaseUnavailable()
	}
	result := s.DB.Where("role = ?", role).Delete(&model.RolePermission{})
	if result.Error != nil {
		return nil, ErrFromDB(result.Error, "重置角色权限失败")
	}
	rolePermissionCache.drop(role)
	s.RecordAudit(actor, "permission.reset", "role", role,
		fmt.Sprintf("重置角色「%s」的权限覆盖：回收 %d 行，回到 %s 默认矩阵",
			definition.Label, result.RowsAffected, model.Role(definition.Base).Label()))
	view, err := s.RoleDetail(actor, role)
	if err != nil {
		return nil, err
	}
	return view, nil
}

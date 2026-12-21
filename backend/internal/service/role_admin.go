package service

import (
	"errors"
	"log"
	"regexp"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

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

// normalizeRoleKey 统一角色 key 的大小写与空白。
func normalizeRoleKey(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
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
	for _, definition := range builtinRoleDefinitions() {
		var count int64
		if err := s.DB.Model(&model.RoleDefinition{}).
			Where("key = ?", definition.Key).
			Count(&count).Error; err != nil {
			log.Printf("roles: 补种内置角色 %s 失败: %v", definition.Key, err)
			continue
		}
		if count > 0 {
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

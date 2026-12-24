package model

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Role 是站内五级角色，权限从高到低：
//
//	admin      超级管理员：唯一能改用户角色、删用户，后台全部能力
//	maintainer 管理维护员：后台赛事/内容/用户资料维护，不能改角色、不能删用户
//	organizer  主播 / 爱好者：可提交办赛申请，其余等同普通玩家
//	captain    战队队长：身份标记（队伍实权仍由 team.captain_id 决定）
//	player     普通玩家
//
// JWT 里虽然也写过 role，但鉴权时一律以数据库最新值为准（见 service.Authenticate），
// 因此改角色不需要等旧 token 过期。
type Role string

const (
	RoleAdmin      Role = "admin"
	RoleMaintainer Role = "maintainer"
	RoleOrganizer  Role = "organizer"
	RoleCaptain    Role = "captain"
	RolePlayer     Role = "player"
)

// Valid 判断角色取值是否合法。
func (r Role) Valid() bool {
	switch r {
	case RoleAdmin, RoleMaintainer, RoleOrganizer, RoleCaptain, RolePlayer:
		return true
	default:
		return false
	}
}

// Roles 返回全部合法角色（从高到低），供校验与文档使用。
func Roles() []Role {
	return []Role{RoleAdmin, RoleMaintainer, RoleOrganizer, RoleCaptain, RolePlayer}
}

// Label 是角色的中文名，后台列表与审计文案用。
func (r Role) Label() string {
	switch r {
	case RoleAdmin:
		return "超级管理员"
	case RoleMaintainer:
		return "管理维护员"
	case RoleOrganizer:
		return "主播/爱好者"
	case RoleCaptain:
		return "战队队长"
	case RolePlayer:
		return "普通玩家"
	default:
		return string(r)
	}
}

// VerifyStatus 是「选手 / 战队」的赛事组审核状态。
//
// 为什么要入库：社区赛要先核对 EA ID、上赛季排位截图与历史段位截图，
// 通过审核的选手才能建队、通过审核的战队才能报名，这条链路必须有可追溯的状态。
type VerifyStatus string

const (
	VerifyNone     VerifyStatus = "none"     // 未提交
	VerifyPending  VerifyStatus = "pending"  // 待审核
	VerifyApproved VerifyStatus = "approved" // 已通过
	VerifyRejected VerifyStatus = "rejected" // 已驳回
)

// Valid 判断审核状态是否合法。
func (v VerifyStatus) Valid() bool {
	switch v {
	case VerifyNone, VerifyPending, VerifyApproved, VerifyRejected:
		return true
	default:
		return false
	}
}

// RankTier 是段位（8 档），由玩家从固定选项里选，不再自己填文本。
//
// 为什么去掉 RP：社区赛只需要「段位区间」做分组与匹配参考，
// 精确 RP 既会随赛季重置，也会诱导玩家虚报；枚举值最好比较、最好做筛选。
type RankTier string

const (
	RankRookie   RankTier = "rookie"   // 菜鸟
	RankBronze   RankTier = "bronze"   // 青铜
	RankSilver   RankTier = "silver"   // 白银
	RankGold     RankTier = "gold"     // 黄金
	RankPlatinum RankTier = "platinum" // 铂金
	RankDiamond  RankTier = "diamond"  // 钻石
	RankMaster   RankTier = "master"   // 大师
	RankPredator RankTier = "predator" // 猎杀
)

// Valid 判断段位取值是否合法（空串表示尚未选择，视为合法）。
func (r RankTier) Valid() bool {
	if r == "" {
		return true
	}
	switch r {
	case RankRookie, RankBronze, RankSilver, RankGold, RankPlatinum, RankDiamond, RankMaster, RankPredator:
		return true
	default:
		return false
	}
}

// Label 是段位的中文名，前端与后台列表直接用。
func (r RankTier) Label() string {
	switch r {
	case RankRookie:
		return "菜鸟"
	case RankBronze:
		return "青铜"
	case RankSilver:
		return "白银"
	case RankGold:
		return "黄金"
	case RankPlatinum:
		return "铂金"
	case RankDiamond:
		return "钻石"
	case RankMaster:
		return "大师"
	case RankPredator:
		return "猎杀"
	default:
		return ""
	}
}

// RankTiers 返回全部段位（低 → 高），供校验与前端下拉使用。
func RankTiers() []RankTier {
	return []RankTier{RankRookie, RankBronze, RankSilver, RankGold, RankPlatinum, RankDiamond, RankMaster, RankPredator}
}

// Position 是选手在战队里的常用位置：一号位、二号位、三号位。
//
// 2026-12-14 起由「五类传奇定位」（突击 / 游击 / 侦察 / 控制 / 支援）改成这三个位置；
// 老数据里的旧值在启动时清掉（见 database.Migrate），玩家重选即可。
type Position string

const (
	PosSlot1 Position = "slot1" // 一号位
	PosSlot2 Position = "slot2" // 二号位
	PosSlot3 Position = "slot3" // 三号位
)

// Positions 返回全部位置（按一、二、三号位排列），供校验与清理旧数据使用。
func Positions() []Position {
	return []Position{PosSlot1, PosSlot2, PosSlot3}
}

// TournamentKind 区分「官方自办」与「用户申请/发布」的赛事。
//
// 为什么要入库而不是靠 created_by 推断：官方赛事也可能由运营代建，
// 社区赛也要在列表上独立成组展示；显式字段最不容易在后续查询里算错。
type TournamentKind string

const (
	KindOfficial  TournamentKind = "official"  // 官方赛事
	KindCommunity TournamentKind = "community" // 社区赛事（用户申请 / 自助发布）
)

// Valid 判断赛事来源是否合法。
func (k TournamentKind) Valid() bool {
	return k == KindOfficial || k == KindCommunity
}

// Label 是来源的中文名。
func (k TournamentKind) Label() string {
	switch k {
	case KindOfficial:
		return "官方赛事"
	case KindCommunity:
		return "社区赛事"
	default:
		return string(k)
	}
}

// TournamentMode 是比赛模式，决定默认队伍数与每队人数：
//
//	battle_royale 大逃杀：20 队 × 3 人（ALGS 标准 lobbies，60 人）
//	casual        娱乐模式：4 队 × 3 人（社区混战 / 娱乐局）
//	arena         竞技场：2 队 × 3 人（3v3）
type TournamentMode string

const (
	ModeBattleRoyale TournamentMode = "battle_royale"
	ModeCasual       TournamentMode = "casual"
	ModeArena        TournamentMode = "arena"
)

// Valid 判断模式取值是否合法。
func (m TournamentMode) Valid() bool {
	switch m {
	case ModeBattleRoyale, ModeCasual, ModeArena:
		return true
	default:
		return false
	}
}

// Label 是模式的中文名。
func (m TournamentMode) Label() string {
	switch m {
	case ModeBattleRoyale:
		return "大逃杀"
	case ModeCasual:
		return "娱乐模式"
	case ModeArena:
		return "竞技场 3v3"
	default:
		return string(m)
	}
}

// DefaultMaxTeams 是模式对应的默认队伍数（可在赛事上覆盖）。
func (m TournamentMode) DefaultMaxTeams() int {
	switch m {
	case ModeCasual:
		return 4
	case ModeArena:
		return 2
	default:
		return 20
	}
}

// TeamSize 是模式对应的每队人数（本产品所有模式都是 3 人小队）。
func (m TournamentMode) TeamSize() int { return 3 }

// TournamentModes 返回全部模式，供校验与前端下拉使用。
func TournamentModes() []TournamentMode {
	return []TournamentMode{ModeBattleRoyale, ModeCasual, ModeArena}
}

// ScoringMode 是赛事的计分模式：积分榜按哪套规则滚动。
//
//	algs  ALGS 名次分 + 击杀分（默认，与历史行为一致）
//	elo   Evo Evaluator 的零和 Elo（名次分位，整场结算一次）
//
// 为什么是赛事级而不是赛制（Format）的一部分：同一个赛点制赛事也可能用 ELO
// 结算，两者是正交的两件事 —— 赛制决定「什么时候结束」，计分模式决定「分怎么算」。
type ScoringMode string

const (
	ScoringModeALGS ScoringMode = "algs"
	ScoringModeELO  ScoringMode = "elo"
)

// Valid 判断计分模式取值是否合法。
func (m ScoringMode) Valid() bool {
	return m == ScoringModeALGS || m == ScoringModeELO
}

// Label 是计分模式的中文名，后台列表与赛事详情直接展示。
func (m ScoringMode) Label() string {
	switch m {
	case ScoringModeELO:
		return "ELO 名次分"
	case ScoringModeALGS:
		return "ALGS 积分"
	default:
		return string(m)
	}
}

// ScoringModes 返回全部计分模式，供校验与前端下拉使用。
func ScoringModes() []ScoringMode {
	return []ScoringMode{ScoringModeALGS, ScoringModeELO}
}

type TournamentStatus string

const (
	TStatusDraft       TournamentStatus = "draft"
	TStatusRegistering TournamentStatus = "registering"
	// TStatusCheckin 的值沿用旧名 "checkin"：2026-12-15 取消签到后，它表示「报名已截止、等开赛」
	// （开赛前 3 小时由定时任务切过来）。改值要动所有旧数据和前端，所以不改。
	TStatusCheckin   TournamentStatus = "checkin"
	TStatusOngoing   TournamentStatus = "ongoing"
	TStatusFinished  TournamentStatus = "finished"
	TStatusCancelled TournamentStatus = "cancelled"
)

type Format string

const (
	FormatPoints     Format = "points"
	FormatMatchPoint Format = "match_point"
)

// NewsStatus 是资讯的发布状态。
type NewsStatus string

const (
	NewsDraft     NewsStatus = "draft"
	NewsPublished NewsStatus = "published"
)

// Valid 判断资讯状态取值是否合法。
func (s NewsStatus) Valid() bool {
	switch s {
	case NewsDraft, NewsPublished:
		return true
	default:
		return false
	}
}

type RegistrationStatus string

const (
	RegPending      RegistrationStatus = "pending"
	RegConfirmed    RegistrationStatus = "confirmed"
	RegWaitlist     RegistrationStatus = "waitlist"
	RegDisqualified RegistrationStatus = "disqualified"
	RegWithdrawn    RegistrationStatus = "withdrawn"
)

// Registration slot 常量：main 正赛占名额，substitute 替补不占名额等晋升。
const (
	RegSlotMain       = "main"
	RegSlotSubstitute = "substitute"
)

type MemberRole string

// MemberSub（替补）已停用：2026-12-15 起不分主力替补，启动时把旧数据里的替补改成 member，
// 留着常量只为读旧数据、旧测试不出错。
const (
	MemberCaptain MemberRole = "captain"
	MemberMember  MemberRole = "member"
	MemberSub     MemberRole = "sub"
)

type InviteStatus string

const (
	InvitePending  InviteStatus = "pending"
	InviteAccepted InviteStatus = "accepted"
	InviteDeclined InviteStatus = "declined"
	InviteExpired  InviteStatus = "expired"
)

type MatchStatus string

const (
	MatchScheduled MatchStatus = "scheduled"
	MatchLive      MatchStatus = "live"
	MatchCompleted MatchStatus = "completed"
)

// StringList 以 JSONB 存储字符串数组（常用位置等）。
type StringList []string

func (s StringList) Value() (driver.Value, error) {
	if s == nil {
		return "[]", nil
	}
	b, err := json.Marshal(s)
	return string(b), err
}

func (s *StringList) Scan(src any) error {
	var raw []byte
	switch v := src.(type) {
	case string:
		raw = []byte(v)
	case []byte:
		raw = v
	case nil:
		*s = StringList{}
		return nil
	default:
		return fmt.Errorf("unsupported type for StringList: %T", src)
	}
	if len(raw) == 0 {
		*s = StringList{}
		return nil
	}
	return json.Unmarshal(raw, s)
}

// IntList 以 JSONB 存储自定义名次分表。
type IntList []int

func (s IntList) Value() (driver.Value, error) {
	if s == nil {
		return "[]", nil
	}
	b, err := json.Marshal(s)
	return string(b), err
}

func (s *IntList) Scan(src any) error {
	var raw []byte
	switch v := src.(type) {
	case string:
		raw = []byte(v)
	case []byte:
		raw = v
	case nil:
		*s = IntList{}
		return nil
	default:
		return fmt.Errorf("unsupported type for IntList: %T", src)
	}
	if len(raw) == 0 {
		*s = IntList{}
		return nil
	}
	return json.Unmarshal(raw, s)
}

// RosterEntry 是报名阵容里的一名选手快照：昵称、EA ID、段位与段位截图。
// 属于报名资料，只对提交者本人与后台可见。
type RosterEntry struct {
	// UserID 是这位上场队员的账号（2026-12-15 起报名时队长从队员里选 3～4 人，记下是谁）。
	// 旧报名和手填的阵容没有它：那时一队最多 4 人、阵容就是整队。
	UserID   string   `json:"userId,omitempty" gorm:"size:36"`
	Nickname string   `json:"nickname" gorm:"size:64"`
	EAID     string   `json:"eaId" gorm:"size:64"`
	RankTier RankTier `json:"rankTier" gorm:"size:16"`
	// BestRankTier 是最高段位：历史上到过的最高一档。空串表示老用户没补填，
	// 前端与赛事组按 rankTier 兜底；历史段位的视觉证据是 HistoryRankScreenshotURL
	// （勋章界面截图，需包含全部段位勋章），两者口径分开写，防止互相误导。
	BestRankTier      RankTier `gorm:"size:16" json:"bestRankTier"`
	RankScreenshotURL string   `json:"rankScreenshotUrl" gorm:"size:512"`
	// Mercenary 标记这条阵容记录是「雇佣兵临时补位」：不占本队固定名额，
	// 每队首发最多 2 名，且只有启用雇佣兵的赛事才允许勾。
	Mercenary bool `json:"mercenary"`
}

type User struct {
	ID             string     `gorm:"type:uuid;primaryKey" json:"id"`
	Username       string     `gorm:"size:32;uniqueIndex;not null" json:"username"`
	Email          string     `gorm:"size:160;uniqueIndex;not null" json:"email"`
	PasswordHash   string     `gorm:"size:120;not null" json:"-"`
	Role           Role       `gorm:"size:32;not null;default:player" json:"role"`
	EAID           string     `gorm:"size:64" json:"eaId"`
	SteamID        string     `gorm:"size:64" json:"steamId"`
	PreferredRoles StringList `gorm:"type:jsonb" json:"preferredRoles"`
	// FavoriteLegends 是选手卡片上的「本命传奇」，玩家自己维护。
	FavoriteLegends StringList `gorm:"type:jsonb" json:"favoriteLegends"`
	// RankTier 是 8 档段位枚举（见 RankTier）；RP 已从产品中移除。
	RankTier          RankTier `gorm:"size:16" json:"rankTier"`
	RankScreenshotURL string   `gorm:"size:512" json:"rankScreenshotUrl"`
	AvatarURL         string   `gorm:"size:512" json:"avatarUrl"`
	Bio               string   `gorm:"size:280" json:"bio"`
	// Nickname 是对外展示的选手昵称（2-24 字符），报名名单与选手卡片都读它；
	// QQ 供赛事组核对身份，只对本人与后台可见。
	Nickname string `gorm:"size:24" json:"nickname"`
	QQ       string `gorm:"size:16" json:"qq"`
	// HistoryRankScreenshotURL 是历史段位截图，与上赛季排位图分开存。
	HistoryRankScreenshotURL string `gorm:"size:512" json:"historyRankScreenshotUrl"`
	// VerifyStatus 是赛事组对该选手资料的审核状态（none/pending/approved/rejected）。
	VerifyStatus VerifyStatus `gorm:"size:16;not null;default:none;index" json:"verifyStatus"`
	VerifyNote   string       `gorm:"size:300" json:"verifyNote"`
	// VerifyRequestNote 是选手提交审核时写给赛事组的备注（选手→审核员单向）。
	// 与 verify_note（赛事组→选手的驳回理由/补充要求）分列：v31 之前两向挤
	// 同一列，玩家备注会覆盖审核员刚提的要求；拆开后互不踩踏。
	// 每次提交时覆盖写入（最新一次提交的话术），审核队列详情透出。
	VerifyRequestNote string     `gorm:"size:300" json:"verifyRequestNote,omitempty"`
	VerifiedAt        *time.Time `json:"verifiedAt,omitempty"`
	VerifiedBy        string     `gorm:"type:uuid;default:null" json:"verifiedBy,omitempty"`
	// LivePlatform 是可选直播平台（douyin / bilibili / douyu）；LiveURL 是直播间或视频链接。
	LivePlatform string `gorm:"size:16" json:"livePlatform"`
	LiveURL      string `gorm:"size:512" json:"liveUrl"`
	// EloRating 是个人 ELO，由 service/elo_replay.go 重算后写回，不要在别处改；EloGames 用于取 K 因子；
	// EloEverTop 表示到过 2400（到过就不再回调大 K）。
	EloRating  float64 `gorm:"not null;default:2400" json:"eloRating"`
	EloGames   int     `gorm:"not null;default:0" json:"eloGames"`
	EloEverTop bool    `gorm:"not null;default:false" json:"eloEverTop"`
	// OpenToTransfer 愿意接受转会邀请；MercenaryAvailable 可作雇佣兵补位。
	OpenToTransfer     bool `gorm:"not null;default:false" json:"openToTransfer"`
	MercenaryAvailable bool `gorm:"not null;default:false" json:"mercenaryAvailable"`
	// LastLoginAt 是最近一次登录成功的时间（LoginUser 成功分支写入）。
	// 从未登录过的账号为 nil —— 管理员页按它标「从未登录」。
	LastLoginAt *time.Time `json:"lastLoginAt,omitempty"`
	// Status 是账号状态（active / suspended，v33 · C9）。
	// suspended 的账号在 Authenticate 解析 JWT 之后被 403 account_suspended 拦下，
	// 语义是「踢出」：token 还在，但每一次请求都会先过这道检查。
	Status string `gorm:"size:16;not null;default:active;index" json:"status"`
	// SuspendedAt 是最近一次停用的时间；恢复（resume）时清回 nil。
	SuspendedAt *time.Time `json:"suspendedAt,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}

type Team struct {
	ID          string `gorm:"type:uuid;primaryKey" json:"id"`
	Name        string `gorm:"size:48;uniqueIndex;not null" json:"name"`
	Tag         string `gorm:"size:8;not null" json:"tag"`
	LogoURL     string `gorm:"size:512" json:"logoUrl"`
	Description string `gorm:"size:280" json:"description"`
	CaptainID   string `gorm:"type:uuid;index;not null" json:"captainId"`
	// InviteCode 保留列以兼容历史数据；入队流程已改为「申请 → 队长同意」，前端不再展示邀请码。
	InviteCode string `gorm:"size:8;uniqueIndex;not null" json:"inviteCode,omitempty"`
	// SoloOwnerID 是单人报名的归属玩家（波 P24）：非空 = 这个队是某人的「单人队」
	// （队名取玩家昵称、tag 固定 SOLO、队长就是本人），一人一队跨赛事复用。
	// 部分唯一索引 idx_teams_solo_owner 兜底（见 database/db.go 与 0028 迁移）。
	SoloOwnerID string `gorm:"size:64;not null;default:'';index" json:"soloOwnerId,omitempty"`
	// VerifyStatus 是赛事组对战队资料（队名/缩写/队徽）的审核状态。
	VerifyStatus VerifyStatus `gorm:"size:16;not null;default:none;index" json:"verifyStatus"`
	VerifyNote   string       `gorm:"size:300" json:"verifyNote"`
	VerifiedAt   *time.Time   `json:"verifiedAt,omitempty"`
	VerifiedBy   string       `gorm:"type:uuid;default:null" json:"verifiedBy,omitempty"`
	// Status 是战队启用状态（active / suspended）：suspended 冻结的是「对外动作」——
	// 发邀请 / 发转会邀请 / 接受入队 / 报名一律 409「战队已停用」；
	// 后台管理（代建 / 改资料 / 审队 / 删队 / 停用恢复本身）不受限，
	// 停用中的队仍要能改资料。
	Status string `gorm:"size:16;not null;default:active;index" json:"status"`
	// SuspendedAt 是最近一次停用的时间；恢复（resume）时清回 nil。
	SuspendedAt *time.Time   `json:"suspendedAt,omitempty"`
	Members     []TeamMember `gorm:"foreignKey:TeamID;constraint:OnDelete:CASCADE" json:"members,omitempty"`
	CreatedAt   time.Time    `json:"createdAt"`
	UpdatedAt   time.Time    `json:"updatedAt"`
}

type TeamMember struct {
	ID       string     `gorm:"type:uuid;primaryKey" json:"id"`
	TeamID   string     `gorm:"type:uuid;uniqueIndex:idx_team_user;not null" json:"teamId"`
	UserID   string     `gorm:"type:uuid;uniqueIndex:idx_team_user;not null" json:"userId"`
	Role     MemberRole `gorm:"size:16;not null;default:member" json:"role"`
	JoinedAt time.Time  `json:"joinedAt"`
	User     *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// TournamentFavorite 赛事收藏（波 P39）：复合主键即去重——同一用户
// 对同一赛事只有一行。收藏用户进 P37 扇出名册：状态变更时顶栏 toast。
type TournamentFavorite struct {
	UserID       string    `gorm:"type:uuid;primaryKey" json:"userId"`
	TournamentID string    `gorm:"type:uuid;primaryKey;index:idx_favorites_tournament" json:"tournamentId"`
	CreatedAt    time.Time `json:"createdAt"`
}

type LFTPost struct {
	ID             string     `gorm:"type:uuid;primaryKey" json:"id"`
	UserID         string     `gorm:"type:uuid;uniqueIndex;not null" json:"userId"`
	Note           string     `gorm:"size:280" json:"note"`
	PreferredRoles StringList `gorm:"type:jsonb" json:"preferredRoles"`
	RankTier       RankTier   `gorm:"size:16" json:"rankTier"`
	Status         string     `gorm:"size:16;not null;default:open" json:"status"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
	User           *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

type TeamInvite struct {
	ID        string       `gorm:"type:uuid;primaryKey" json:"id"`
	TeamID    string       `gorm:"type:uuid;index;not null" json:"teamId"`
	UserID    string       `gorm:"type:uuid;index;not null" json:"userId"`
	Status    InviteStatus `gorm:"size:16;not null;default:pending" json:"status"`
	CreatedAt time.Time    `json:"createdAt"`
	Team      *Team        `gorm:"foreignKey:TeamID" json:"team,omitempty"`
	User      *User        `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

type Tournament struct {
	ID          string `gorm:"type:uuid;primaryKey" json:"id"`
	Slug        string `gorm:"size:80;uniqueIndex;not null" json:"slug"`
	Title       string `gorm:"size:120;not null" json:"title"`
	Description string `gorm:"type:text" json:"description"`
	CoverURL    string `gorm:"size:512" json:"coverUrl"`
	// Brand 是赛事的品牌主题：apexnexus = 站点默认（我们自己的品牌），
	// evo-cup = EVO CUP 专门主题。前端按它挑品牌档案（名称/logo/文案）渲染
	// 赛事页与 SEO；站点其余页面一律用站点默认品牌。
	Brand    string    `gorm:"size:32;not null;default:apexnexus;index" json:"brand"`
	StartsAt time.Time `gorm:"index:idx_tournaments_status_starts_at,priority:2" json:"startsAt"`
	// 两个旧列名沿用签到时代的叫法（2026-12-15 取消签到）：现在 CheckinOpensAt 存报名截止时间
	// （开赛前 3 小时），CheckinClosesAt 存房间码解锁时间（开赛前 5 分钟）。只为数据好查，
	// 程序里一律按 StartsAt 现算（registrationCloseTime / roomCodeLead），不读这两列。
	CheckinOpensAt  time.Time `json:"checkinOpensAt"`
	CheckinClosesAt time.Time `json:"checkinClosesAt"`
	MaxTeams        int       `gorm:"not null;default:20" json:"maxTeams"`
	// Kind / Mode / TeamSize：官方或社区、大逃杀或竞技场、每队人数。
	Kind TournamentKind `gorm:"size:16;not null;default:official;index" json:"kind"`
	Mode TournamentMode `gorm:"size:16;not null;default:battle_royale;index" json:"mode"`
	// DropMap / DropOrder 是「跳点板」：地图槽位与按模式抽出的选点顺序（teamID 列表）。
	DropMap   string     `gorm:"size:48;not null;default:worlds-edge" json:"dropMap"`
	DropOrder StringList `gorm:"type:jsonb" json:"dropOrder"`
	// DropMode 决定选点顺序怎么生成：random 随机 / algs 上局名次 / weak 弱者优先。
	DropMode DropMode `gorm:"size:16;not null;default:random" json:"dropMode"`
	// Map 是本场打的地图（波 P10，P14 恢复多选）：逗号分隔的 id 串，取自
	// tournament_maps.go 的模式白名单，空串 = 没选。白名单本身就是上限
	// （大逃杀六图 / 竞技场六图 / 娱乐并集十二图），不再另设张数限制。
	// 191 够娱乐十二图全勾（12×12+11=155）。
	Map      string `gorm:"size:191;not null;default:''" json:"map"`
	TeamSize int    `gorm:"not null;default:3" json:"teamSize"`
	// MercenaryEnabled 是否允许雇佣兵临时补位（每队首发最多 2 名雇佣兵）。
	MercenaryEnabled bool `gorm:"not null;default:false" json:"mercenaryEnabled"`
	// ReviewRequired 报名审核闸（波 L）：低段位赛要人工过队长材料。
	// 开了之后队长侧新报名先落「待审核」且不占名额，后台 review-approve
	// 之后才向分配器要位置；驳回 / 要求补充可由队长原地重新提交。
	ReviewRequired        bool `gorm:"not null;default:false" json:"reviewRequired"`
	MetalExemptionEnabled bool `gorm:"not null;default:false" json:"metalExemptionEnabled"`
	GreenExemptionEnabled bool `gorm:"not null;default:false" json:"greenExemptionEnabled"`
	// RegistrationMode 报名关闭方式（波 P16）：fill = 报满自动截止（波 P11 老行为，
	// 单向门）；deadline = 只在截止时间关——报满转候补，审核剔除释放席位后
	// 后面的人还能继续报、候补还能继续补，不会一刀切到「报名截止」。
	RegistrationMode string `gorm:"size:16;not null;default:fill" json:"registrationMode"`
	// RegistrationDeadline 显式报名截止时间（波 P16）：nil = 没设，按开赛前 3 小时算。
	// 设了之后所有「报名是否截止」的闸（报名、落点抽签、选点推进）都读它。
	RegistrationDeadline *time.Time `json:"registrationDeadline"`
	// RosterPublishedAt 名单公布时间（波 P23 池化报名）：nil = 还没公布，
	// 公开侧只显示「N 队已报名 + 报名平均 ELO」，名单与候补一律不露——
	// 报满 1/20 的压迫感会劝退队伍，池子先收人，管理员事后圈定名单再公布。
	// 管理员圈完名单按「公布名单」后写时间戳，名单 + 候补对外可见。
	RosterPublishedAt *time.Time `json:"rosterPublishedAt"`
	// 不随报名、邀请等关联赛事序列化，群号只能由授权视图单独返回。
	CaptainQQGroup string `gorm:"column:captain_qq_group;size:12;not null;default:''" json:"-"`
	// PublicTeamSlots 公开报名名额（波 P24）：0 = 不限（跟 MaxTeams 一样）。
	// 例：MaxTeams=20、PublicTeamSlots=15 → 公开池子圈正选最多 15 支，
	// 剩下 5 格留给后台直接添加的自己人（adminRegisterTeam 仍按 MaxTeams 判位）。
	PublicTeamSlots int `gorm:"not null;default:0" json:"publicTeamSlots"`
	// SoloEnabled 单人报名开关（波 P24）：开了之后没有队的玩家也能以个人身份报名，
	// 名额口径从「队」换成「人」。波 P25 起它由 EntryMode 派生（solo/mixed = true）。
	SoloEnabled bool `gorm:"not null;default:false" json:"soloEnabled"`
	// SoloCap 单人名额（波 P24）：单人正选上限，满了落单人候补，缺省 60。
	SoloCap int `gorm:"not null;default:60" json:"soloCap"`
	// EntryMode 报名形态（波 P25）：teams 只战队 / solo 只单人 / mixed 混合。
	// 空串按 SoloEnabled 派生（true=mixed，false=teams），存量数据零风险。
	// 混合形态按总人数配置：队伍进场占 3 人（游戏内固定三人一队），单人占 1 人。
	EntryMode string `gorm:"size:16;not null;default:''" json:"entryMode"`
	// TotalSlots 混合形态总人数（波 P25）：0 = 按 MaxTeams*3+SoloCap 派生。
	// 只战队形态不用它（配额仍是队数），只单人形态配额即 SoloCap。
	TotalSlots int `gorm:"not null;default:0" json:"totalSlots"`
	// RevealLeadHours 名额公开时机（波 P26）：开赛前 N 小时才公开已确认数据
	// （卡片/详情的分子、剩余、候补数）；之前公开侧只露总名额。0 = 全程公开。
	// 建赛 / 编辑对话框可配；缺省 24 由建赛逻辑给（列默认 0——GORM 对带默认值的
	// 列会省略零值 INSERT，列默认 24 会把显式的 0 吃成 24）。已结束 / 已取消照旧全显。
	RevealLeadHours int    `gorm:"not null;default:0" json:"revealLeadHours"`
	Format          Format `gorm:"size:16;not null;default:points" json:"format"`
	// ScoringMode 决定本场的榜单口径：algs = 名次分 + 击杀分；elo = 零和 Elo。
	// 缺省 algs：历史赛事全部按 ALGS 记分，切到 elo 是运营的显式动作。
	ScoringMode ScoringMode `gorm:"size:16;not null;default:algs;index" json:"scoringMode"`
	// MinAverageElo 参赛门槛：上场名单的平均 ELO 至少多少才能报名，0 = 无限制（2026-12-16 起代替组别）。
	MinAverageElo int `gorm:"not null;default:0" json:"minAverageElo"`
	// EloEnabled 这场计不计入 ELO；EloWeight 是系数，重要的比赛可以高一点（2026-12-16 维护者定的）。
	EloEnabled          bool    `gorm:"not null;default:false" json:"eloEnabled"`
	EloWeight           float64 `gorm:"not null;default:1" json:"eloWeight"`
	MatchPointThreshold int     `gorm:"not null;default:50" json:"matchPointThreshold"`
	KillsCapPerMatch    int     `gorm:"not null;default:0" json:"killsCapPerMatch"`
	TotalMatches        int     `gorm:"not null;default:6" json:"totalMatches"`
	CustomPoints        IntList `gorm:"type:jsonb" json:"customPoints"`
	// RewardType / Rewards 是本场奖励（2026-12-16 加的）：明细只有「奖品或现金」才有。
	RewardType RewardType `gorm:"size:16;not null;default:none" json:"rewardType"`
	Rewards    RewardList `gorm:"type:jsonb" json:"rewards"`
	RoomCode   string     `gorm:"size:64" json:"roomCode"`
	// 落点：方式、打哪几张图、选点顺序、开赛前几分钟开始选、每队几秒。见 landing.go。
	LandingMode    string           `gorm:"size:16;not null;default:ship" json:"landingMode"`
	LandingMaps    StringList       `gorm:"type:jsonb" json:"landingMaps"`
	LandingOrder   string           `gorm:"size:16;not null;default:snake" json:"landingOrder"`
	LandingLead    int              `gorm:"not null;default:60" json:"landingLead"`
	LandingSeconds int              `gorm:"not null;default:60" json:"landingSeconds"`
	Status         TournamentStatus `gorm:"size:16;not null;default:draft;index;index:idx_tournaments_status_starts_at,priority:1" json:"status"`
	ChampionTeamID string           `gorm:"type:text" json:"championTeamId"`
	CreatedBy      string           `gorm:"type:uuid" json:"createdBy"`
	CreatedAt      time.Time        `json:"createdAt"`
	UpdatedAt      time.Time        `json:"updatedAt"`
}

// 赛事品牌主题（Tournament.Brand）。
//
// 站点级品牌由前端默认（apexnexus，我们自己的）；EVO CUP 是专门主题，
// 只有挂了 evo-cup 的赛事页面才用 EVO CUP 的名称、logo 与文案。
const (
	TBrandApexNexus = "apexnexus"
	TBrandEvoCup    = "evo-cup"
)

// NewsPost 是站点资讯/公告。公开接口只暴露 published，草稿仅管理员可见。
type NewsPost struct {
	ID          string     `gorm:"type:uuid;primaryKey" json:"id"`
	Slug        string     `gorm:"size:140;uniqueIndex;not null" json:"slug"`
	Title       string     `gorm:"size:120;not null" json:"title"`
	Summary     string     `gorm:"size:280" json:"summary"`
	Body        string     `gorm:"type:text" json:"body"`
	CoverURL    string     `gorm:"size:512" json:"coverUrl"`
	Tags        StringList `gorm:"type:jsonb" json:"tags"`
	Pinned      bool       `gorm:"not null;default:false" json:"pinned"`
	Status      NewsStatus `gorm:"size:16;not null;default:draft;index" json:"status"`
	AuthorID    string     `gorm:"type:uuid;index" json:"authorId"`
	PublishedAt *time.Time `json:"publishedAt"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}

type Registration struct {
	ID           string             `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string             `gorm:"type:uuid;uniqueIndex:idx_tournament_team;index:idx_registrations_tournament_status,priority:1;not null" json:"tournamentId"`
	TeamID       string             `gorm:"type:uuid;uniqueIndex:idx_tournament_team;not null" json:"teamId"`
	Status       RegistrationStatus `gorm:"size:16;not null;default:pending;index:idx_registrations_tournament_status,priority:2" json:"status"`
	// Slot 是赛位类型：main 占正赛名额（分配器判位），substitute 是替补——
	// 不占名额、不进候补队列，正队没来时由后台「替补顶上」晋升回 main。
	Slot string `gorm:"size:16;not null;default:main" json:"slot"`
	// Solo 单人报名（波 P24）：true 时 TeamID 指向报名玩家专属的单人队
	// （Team.SoloOwnerID = 该玩家），名额按「人」数走 SoloCap 而不进分配器——
	// select 数单人正选数判位，bench / 退赛释放后由单人候补队首递补。
	Solo        bool `gorm:"not null;default:false" json:"solo"`
	WaitlistPos int  `gorm:"not null;default:0" json:"waitlistPos"`
	// IsCheckedIn / CheckedInAt：2026-12-15 取消签到后不再写、也不再读，列留着保存以前的记录。
	IsCheckedIn bool       `gorm:"not null;default:false" json:"isCheckedIn"`
	CheckedInAt *time.Time `json:"checkedInAt"`
	PromotedAt  *time.Time `json:"promotedAt"`
	// 报名资料：只在提交者本人（myRegistration）与后台接口返回，公开列表一律留空。
	ContactQQ             string        `gorm:"size:16" json:"contactQq"`
	LastRankScreenshotURL string        `gorm:"size:512" json:"lastRankScreenshotUrl"`
	SeasonBadges          StringList    `gorm:"type:jsonb" json:"seasonBadges"`
	Roster                []RosterEntry `gorm:"serializer:json;type:jsonb" json:"roster"`
	// 审核维度（波 L）：与 Status 分开记——Status 是名额口径（占不占位），
	// ReviewStatus 是人工审核口径。空串 = 本场没开审核闸，历史报名一律这个值。
	ReviewStatus string `gorm:"size:16;not null;default:'';index" json:"reviewStatus"`
	// 区分自动免审、人工通过。赛管退回后再次提交也不能绕过复核。
	MetalAutoApproved    bool        `gorm:"not null;default:false" json:"metalAutoApproved"`
	GreenAutoApproved    bool        `gorm:"not null;default:false" json:"greenAutoApproved"`
	ManualReviewRequired bool        `gorm:"not null;default:false" json:"manualReviewRequired"`
	ReviewNote           string      `gorm:"size:200" json:"reviewNote"`
	ReviewedBy           string      `gorm:"size:36" json:"reviewedBy"`
	ReviewedAt           *time.Time  `json:"reviewedAt"`
	CreatedAt            time.Time   `json:"createdAt"`
	UpdatedAt            time.Time   `json:"updatedAt"`
	Team                 *Team       `gorm:"foreignKey:TeamID" json:"team,omitempty"`
	Tournament           *Tournament `gorm:"foreignKey:TournamentID" json:"tournament,omitempty"`
}

// 报名审核状态：Registration.ReviewStatus 的取值（波 L）。
const (
	RegReviewPending      = "pending"
	RegReviewApproved     = "approved"
	RegReviewRejected     = "rejected"
	RegReviewInfoRequests = "info_requested"
)

type Match struct {
	ID           string        `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string        `gorm:"type:uuid;index;index:idx_matches_tournament_created,priority:1;not null" json:"tournamentId"`
	MatchNumber  int           `gorm:"not null" json:"matchNumber"`
	MapName      string        `gorm:"size:48" json:"mapName"`
	Status       MatchStatus   `gorm:"size:16;not null;default:scheduled" json:"status"`
	Results      []MatchResult `gorm:"foreignKey:MatchID;constraint:OnDelete:CASCADE" json:"results,omitempty"`
	StartedAt    *time.Time    `json:"startedAt"`
	FinishedAt   *time.Time    `json:"finishedAt"`
	CreatedAt    time.Time     `gorm:"index:idx_matches_tournament_created,priority:2" json:"createdAt"`
}

type MatchResult struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"id"`
	MatchID      string    `gorm:"type:uuid;uniqueIndex:idx_match_team;index:idx_match_results_tournament_match,priority:2;not null" json:"matchId"`
	TournamentID string    `gorm:"type:uuid;index;index:idx_match_results_tournament_match,priority:1;not null" json:"tournamentId"`
	TeamID       string    `gorm:"type:uuid;uniqueIndex:idx_match_team;not null" json:"teamId"`
	Placement    int       `gorm:"not null" json:"placement"`
	Kills        int       `gorm:"not null;default:0" json:"kills"`
	Points       int       `gorm:"not null;default:0" json:"points"`
	CreatedAt    time.Time `json:"createdAt"`
}

// MatchLegendPick 记一局比赛里一位选手用了哪个传奇（2026-12-14 加）。
//
// 裁判录分时选填，和成绩一起提交、一起整局覆盖；选手卡片的「比赛常用传奇」从这张表统计。
// 一局里一个人只记一个传奇（match_id + user_id 唯一）。Legend 是 model.Legends() 里的编号。
type MatchLegendPick struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"id"`
	MatchID      string    `gorm:"type:uuid;uniqueIndex:idx_match_legend_user;not null" json:"matchId"`
	TournamentID string    `gorm:"type:uuid;index;not null" json:"tournamentId"`
	TeamID       string    `gorm:"type:uuid;index;not null" json:"teamId"`
	UserID       string    `gorm:"type:uuid;uniqueIndex:idx_match_legend_user;index;not null" json:"userId"`
	Legend       string    `gorm:"size:32;not null" json:"legend"`
	CreatedAt    time.Time `json:"createdAt"`
}

// Notification 是站内通知：报名/候补/判负/结算等关键节点写给队长看的一条消息。
// 只保留最近记录即可，历史通知不做归档。
type Notification struct {
	ID     string `gorm:"type:uuid;primaryKey" json:"id"`
	UserID string `gorm:"type:uuid;index;not null;index:idx_notifications_user_created,priority:1" json:"userId"`
	Type   string `gorm:"size:32;not null" json:"type"`
	Title  string `gorm:"size:120;not null" json:"title"`
	Body   string `gorm:"size:280" json:"body"`
	Link   string `gorm:"size:256" json:"link"`
	// TournamentID（波 P63）：触达历史——收藏三档触达挂赛事 id，组织者端按此列查。
	// 可空：其余通知（报名/审核/申诉/EP…）不挂赛事。default:null 让 GORM 在
	// 零值时省略该列出 INSERT（落 NULL）——plain Notify 的空串进 UUID 列会撞
	// 22P02（P69 实锤：test 库出列后 ShopEPDeletionGuard / ShopHTTPPostgres 连锁挂）。
	TournamentID string    `gorm:"type:uuid;index:idx_notifications_tournament;default:null" json:"tournamentId"`
	IsRead       bool      `gorm:"not null;default:false;index:idx_notifications_user_created,priority:2" json:"isRead"`
	CreatedAt    time.Time `json:"createdAt" gorm:"index:idx_notifications_user_created,priority:3 sort:desc"`
}

// 波 P35 性能索引（0041_perf_indexes.sql 同步）：
// · idx_notifications_user_created (user_id, is_read, created_at DESC)——列表主查询与未读数
// · idx_registrations_tournament_created (tournament_id, created_at DESC)——名单列表
// · idx_audit_logs_actor_created (actor_id, created_at DESC)——审计组合过滤
// 三个部分索引/复合索引走 db.go Migrate 里的 raw CREATE INDEX IF NOT EXISTS
// （GORM tag 表达不了 WHERE 子句，部分索引必须 raw）。

// AuditLog 是管理员关键操作的审计流水：谁、在什么时候、对什么东西做了什么。
type AuditLog struct {
	ID         string    `gorm:"type:uuid;primaryKey" json:"id"`
	ActorID    string    `gorm:"type:uuid;index" json:"actorId"`
	ActorName  string    `gorm:"size:64" json:"actorName"`
	Action     string    `gorm:"size:64;not null" json:"action"`
	TargetType string    `gorm:"size:32" json:"targetType"`
	TargetID   string    `gorm:"size:64" json:"targetId"`
	Detail     string    `gorm:"size:500" json:"detail"`
	CreatedAt  time.Time `json:"createdAt"`
}

// HallPost 是社区大厅的帖子：招募队友（recruit）、找队（lfg）与集锦（clip）。
// TeamID 可空（招募帖可以不挂战队），因此用指针承接 NULL。
type HallPost struct {
	ID           string     `gorm:"type:uuid;primaryKey" json:"id"`
	Type         string     `gorm:"size:16;not null;index" json:"type"`
	Title        string     `gorm:"size:120;not null" json:"title"`
	Body         string     `gorm:"size:2000" json:"body"`
	AuthorID     string     `gorm:"type:uuid;index;not null" json:"authorId"`
	TeamID       *string    `gorm:"type:uuid;index" json:"teamId"`
	RankTier     string     `gorm:"size:32" json:"rankTier"`
	Positions    StringList `gorm:"type:jsonb" json:"positions"`
	Region       string     `gorm:"size:32" json:"region"`
	Contact      string     `gorm:"size:120" json:"contact"`
	MediaURL     string     `gorm:"size:512" json:"mediaUrl"`
	CoverURL     string     `gorm:"size:512" json:"coverUrl"`
	Slots        int        `gorm:"not null;default:0" json:"slots"`
	Status       string     `gorm:"size:16;not null;default:open" json:"status"`
	Likes        int        `gorm:"not null;default:0" json:"likes"`
	CommentCount int        `gorm:"not null;default:0" json:"commentCount"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
}

// HallLike 是大厅帖子的点赞记录，同一用户对同一帖子只能点一次。
type HallLike struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	PostID    string    `gorm:"type:uuid;uniqueIndex:idx_hall_like_post_user;not null" json:"postId"`
	UserID    string    `gorm:"type:uuid;uniqueIndex:idx_hall_like_post_user;not null" json:"userId"`
	CreatedAt time.Time `json:"createdAt"`
}

// HallComment 是大厅帖子的评论。
type HallComment struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	PostID    string    `gorm:"type:uuid;index;not null" json:"postId"`
	UserID    string    `gorm:"type:uuid;index;not null" json:"userId"`
	Body      string    `gorm:"size:500;not null" json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

// Feedback 是站内反馈（Bug / 建议 / 其它），允许匿名提交，故 UserID 可为空。
type Feedback struct {
	ID      string  `gorm:"type:uuid;primaryKey" json:"id"`
	UserID  *string `gorm:"type:uuid;index" json:"userId"`
	Type    string  `gorm:"size:16;not null;index" json:"type"`
	Title   string  `gorm:"size:120;not null" json:"title"`
	Body    string  `gorm:"size:2000" json:"body"`
	Contact string  `gorm:"size:160" json:"contact"`
	Page    string  `gorm:"size:160" json:"page"`
	// AdminNote 是运营在反馈上留的备注（让用户知道要补什么）；用户可见。
	AdminNote string `gorm:"size:500" json:"adminNote"`
	// Target 是「举报开挂 / 炸鱼」时填写的被举报对象（EA ID / 昵称 / 对局信息）。
	Target    string    `gorm:"size:200" json:"target"`
	Status    string    `gorm:"size:16;not null;default:new;index" json:"status"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// AnalyticsEvent 是匿名/登录都可上报的浏览事件，用于后台流量看板。
type AnalyticsEvent struct {
	ID        string  `gorm:"type:uuid;primaryKey" json:"id"`
	Path      string  `gorm:"size:256;not null" json:"path"`
	Referrer  string  `gorm:"size:256" json:"referrer"`
	SessionID string  `gorm:"size:64;index" json:"sessionId"`
	UserID    *string `gorm:"type:uuid;index" json:"userId"`
	// IP 只存脱敏值（1.2.\*.\*），够看地区分布又不至于把完整地址落库。
	IP string `gorm:"size:48;index" json:"ip"`

	// Region 来自 CDN 的 CF-IPCountry / X-Vercel-IP-Country，没有就走语言推断。
	Region       string `gorm:"size:16;index" json:"region"`
	ReferrerHost string `gorm:"size:120" json:"referrerHost"`
	// SourceType 是来源五分类（direct/search/social/referral/internal），
	// 写入时由 classifySource 按 referrer host 判定；
	// 空串表示「历史事件、还没跑 0009 回填」。来源看板按它聚合，不再数 referrer 字面量。
	SourceType string `gorm:"size:16;index" json:"sourceType"`
	// Bot 是爬虫/脚本标记（v33 · C10）：TrackAnalytics 按 UA 特征判定。
	// 报表默认 WHERE bot = false 挤水分，被滤掉的量走 botCount 角标。
	Bot       bool      `gorm:"not null;default:false;index" json:"bot"`
	UserAgent string    `gorm:"size:280" json:"userAgent"`
	Device    string    `gorm:"size:16;index" json:"device"`
	CreatedAt time.Time `gorm:"index" json:"createdAt"`
}

// ApplicationStatus 是社区办赛申请的审核状态。
type ApplicationStatus string

const (
	ApplicationPending  ApplicationStatus = "pending"  // 待审核
	ApplicationApproved ApplicationStatus = "approved" // 已通过（自动落地一场 draft 赛事）
	ApplicationRejected ApplicationStatus = "rejected" // 已拒绝
)

// Valid 判断审核状态取值是否合法。
func (s ApplicationStatus) Valid() bool {
	switch s {
	case ApplicationPending, ApplicationApproved, ApplicationRejected:
		return true
	default:
		return false
	}
}

// TournamentApplication 是社区玩家提交的办赛申请。
// 审核通过时后台据此自动创建一场 draft 赛事（见 service.ReviewTournamentApplication）。
type TournamentApplication struct {
	ID          string         `gorm:"type:uuid;primaryKey" json:"id"`
	ApplicantID string         `gorm:"type:uuid;index;not null" json:"applicantId"`
	Title       string         `gorm:"size:120;not null" json:"title"`
	Description string         `gorm:"size:2000" json:"description"`
	Format      Format         `gorm:"size:16;not null;default:points" json:"format"`
	Mode        TournamentMode `gorm:"size:16;not null;default:battle_royale" json:"mode"`
	// Map 是申请里选定的地图（波 P10）：审核通过落草稿时带进赛事。
	Map         string            `gorm:"size:48;not null;default:''" json:"map"`
	MaxTeams    int               `gorm:"not null;default:20" json:"maxTeams"`
	ScheduledAt time.Time         `json:"scheduledAt"`
	Contact     string            `gorm:"size:160" json:"contact"`
	Status      ApplicationStatus `gorm:"size:16;not null;default:pending;index" json:"status"`
	ReviewNote  string            `gorm:"size:500" json:"reviewNote"`
	CreatedAt   time.Time         `json:"createdAt"`
	UpdatedAt   time.Time         `json:"updatedAt"`
}

// SpectatorStatus 是观战申请的审核状态。
// 观战走自动通过，因此正常流程只产出 approved；rejected / withdrawn 供后台留痕与用户撤回。
type SpectatorStatus string

const (
	SpectatorApproved  SpectatorStatus = "approved"  // 已通过（可查看房间码）
	SpectatorRejected  SpectatorStatus = "rejected"  // 已拒绝
	SpectatorWithdrawn SpectatorStatus = "withdrawn" // 用户已撤回
)

// Valid 判断观战状态取值是否合法。
func (s SpectatorStatus) Valid() bool {
	switch s {
	case SpectatorApproved, SpectatorRejected, SpectatorWithdrawn:
		return true
	default:
		return false
	}
}

// SpectatorApplication 是「观战」申请：与报名参赛完全分流，不占队伍名额。
// 同一用户在同一赛事只有一条记录（tournament_id + user_id 唯一），撤回后可重新激活。
type SpectatorApplication struct {
	ID           string          `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string          `gorm:"type:uuid;uniqueIndex:idx_spectator_tournament_user,priority:1;index:idx_spectator_tournament_status,priority:1;not null" json:"tournamentId"`
	UserID       string          `gorm:"type:uuid;uniqueIndex:idx_spectator_tournament_user,priority:2;index;not null" json:"userId"`
	Status       SpectatorStatus `gorm:"size:16;not null;default:approved;index:idx_spectator_tournament_status,priority:2" json:"status"`
	CreatedAt    time.Time       `json:"createdAt"`
	UpdatedAt    time.Time       `json:"updatedAt"`
	User         *User           `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// PenaltyType 是判罚类型：把已有的几个动作（取消资格、移出报名、单局置零）
// 统一记成一条时间线，后台才能回答「这个人/这支队被怎么处理过」。
type PenaltyType string

const (
	PenaltyDisqualify PenaltyType = "disqualify"  // 取消报名资格
	PenaltyWithdraw   PenaltyType = "withdraw"    // 移出报名
	PenaltyZeroResult PenaltyType = "zero_result" // 单局成绩置零（判负）
	PenaltyChatMute   PenaltyType = "chat_mute"   // 聊天禁言
)

// Valid 判断判罚类型是否合法。
func (p PenaltyType) Valid() bool {
	switch p {
	case PenaltyDisqualify, PenaltyWithdraw, PenaltyZeroResult, PenaltyChatMute:
		return true
	default:
		return false
	}
}

// Penalty 是一条判罚记录。
//
// 只增不改：撤销用 RevokedAt/RevokedBy 标记，而不是删除或改原记录 ——
// 判罚本身是「发生过的事实」，撤销是「后来发生的另一件事」，两者都要留痕。
type Penalty struct {
	ID           string      `gorm:"type:uuid;primaryKey" json:"id"`
	Type         PenaltyType `gorm:"size:24;not null;index" json:"type"`
	TournamentID string      `gorm:"type:uuid;index" json:"tournamentId"`
	TeamID       string      `gorm:"type:uuid;index" json:"teamId"`
	UserID       string      `gorm:"type:uuid;index" json:"userId"`
	Reason       string      `gorm:"size:300" json:"reason"`
	EvidenceURL  string      `gorm:"size:512" json:"evidenceUrl"`
	CreatedBy    string      `gorm:"type:uuid" json:"createdBy"`
	CreatedAt    time.Time   `gorm:"index" json:"createdAt"`
	RevokedAt    *time.Time  `json:"revokedAt,omitempty"`
	RevokedBy    string      `gorm:"type:uuid" json:"revokedBy,omitempty"`
}

// TeamApplication 是「玩家申请加入战队」，由队长审批。
//
// 取消邀请码后，加入从「队长发码、队员输入」反转为「队员申请、队长同意」：
// 邀请码是单向凭据，队长不知道谁在用；申请可审核、可拒绝、可留痕。
type TeamApplication struct {
	ID      string `gorm:"type:uuid;primaryKey" json:"id"`
	TeamID  string `gorm:"type:uuid;uniqueIndex:idx_team_app_user;index;not null" json:"teamId"`
	UserID  string `gorm:"type:uuid;uniqueIndex:idx_team_app_user;index;not null" json:"userId"`
	Message string `gorm:"size:200" json:"message"`
	// Note 是队长处理时留下的拒绝理由（通过时可为空）。
	Note      string     `gorm:"size:300" json:"note"`
	Status    string     `gorm:"size:16;not null;default:pending;index" json:"status"`
	HandledAt *time.Time `json:"handledAt,omitempty"`
	HandledBy string     `gorm:"type:uuid;default:null" json:"handledBy,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
	User      *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
	Team      *Team      `gorm:"foreignKey:TeamID" json:"team,omitempty"`
}

// TransferOffer 是队长对「接受转会」选手发出的转会邀请。
//
// FromTeamID 为空 = 自由身（没有战队）：default:null 让空串写成 NULL（uuid 列不收空串）。
type TransferOffer struct {
	ID         string     `gorm:"type:uuid;primaryKey" json:"id"`
	UserID     string     `gorm:"type:uuid;index;not null" json:"userId"`
	FromTeamID string     `gorm:"type:uuid;index;default:null" json:"fromTeamId"`
	ToTeamID   string     `gorm:"type:uuid;index;not null" json:"toTeamId"`
	Message    string     `gorm:"size:200" json:"message"`
	Status     string     `gorm:"size:16;not null;default:pending;index" json:"status"`
	CreatedAt  time.Time  `json:"createdAt"`
	HandledAt  *time.Time `json:"handledAt,omitempty"`
	User       *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
	ToTeam     *Team      `gorm:"foreignKey:ToTeamID" json:"toTeam,omitempty"`
	FromTeam   *Team      `gorm:"foreignKey:FromTeamID" json:"fromTeam,omitempty"`
}

// Transfer 是转会成功的记录（只增不改，供转会大厅与后台留档）。
//
// FromTeamID 为空 = 自由身转入，同 TransferOffer。
type Transfer struct {
	ID         string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID     string    `gorm:"type:uuid;index;not null" json:"userId"`
	FromTeamID string    `gorm:"type:uuid;index;default:null" json:"fromTeamId"`
	ToTeamID   string    `gorm:"type:uuid;index;not null" json:"toTeamId"`
	CreatedAt  time.Time `json:"createdAt"`
	User       *User     `gorm:"foreignKey:UserID" json:"user,omitempty"`
	FromTeam   *Team     `gorm:"foreignKey:FromTeamID" json:"fromTeam,omitempty"`
	ToTeam     *Team     `gorm:"foreignKey:ToTeamID" json:"toTeam,omitempty"`
}

// MercenaryLoan 是「雇佣兵临时入队」的租借记录。
//
// 报名名单上只标 mercenary 不够：租借必须知道「为哪场赛事、进了哪支队伍、
// 什么时候该归还」。赛事结束（或取消）时按这张表把雇佣兵移出队伍、发通知。
type MercenaryLoan struct {
	ID           string     `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string     `gorm:"type:uuid;index;not null" json:"tournamentId"`
	TeamID       string     `gorm:"type:uuid;index;not null" json:"teamId"`
	UserID       string     `gorm:"type:uuid;index;not null" json:"userId"`
	CreatedAt    time.Time  `json:"createdAt"`
	ReleasedAt   *time.Time `json:"releasedAt,omitempty"`
	User         *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
	Team         *Team      `gorm:"foreignKey:TeamID" json:"team,omitempty"`
}

// MercenaryContract 是选手和战队之间的长期雇佣兵关系（2026-12-15 维护者定的）。
//
// 和 MercenaryLoan 的分工：关系是长期的「这名选手是这支队的雇佣兵」，
// 队长邀请、选手同意后成立，直到一方解除；租借是某一场赛事的上场记录，赛事结束就归还。
// 规则：一名选手同时最多是 3 支战队的雇佣兵；战队或选手都能单方面解除，
// 但雇佣兵在还没结束的赛事上场名单里时不能解除。
type MercenaryContract struct {
	ID     string `gorm:"type:uuid;primaryKey" json:"id"`
	TeamID string `gorm:"type:uuid;index;not null" json:"teamId"`
	UserID string `gorm:"type:uuid;index;not null" json:"userId"`
	// Status：pending 邀请中 / active 生效 / declined 选手拒绝 / cancelled 队长撤回邀请 / ended 已解除。
	Status    string `gorm:"size:16;not null;index" json:"status"`
	Message   string `gorm:"size:200" json:"message"`
	InvitedBy string `gorm:"type:uuid" json:"invitedBy"`
	// EndedBy 是解除的人（队长或选手本人）；选手转会加入这支队时自动解除，记成选手本人。
	EndedBy     string     `gorm:"size:36" json:"endedBy,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	RespondedAt *time.Time `json:"respondedAt,omitempty"`
	EndedAt     *time.Time `json:"endedAt,omitempty"`
	User        *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
	Team        *Team      `gorm:"foreignKey:TeamID" json:"team,omitempty"`
}

// AppealStatus 是申诉处理状态。
type AppealStatus string

const (
	AppealPending  AppealStatus = "pending"
	AppealApproved AppealStatus = "approved"
	AppealRejected AppealStatus = "rejected"
)

// Appeal 是对一条判罚的申诉。
//
// 申诉不改判罚本身：通过了由管理员显式撤销判罚（留撤销人），
// 这样「谁判的、谁撤的、谁申诉的」三条线都能追溯。
type Appeal struct {
	ID          string       `gorm:"type:uuid;primaryKey" json:"id"`
	PenaltyID   string       `gorm:"type:uuid;index;not null" json:"penaltyId"`
	UserID      string       `gorm:"type:uuid;index;not null" json:"userId"`
	TeamID      string       `gorm:"type:uuid;index" json:"teamId"`
	Reason      string       `gorm:"size:300;not null" json:"reason"`
	EvidenceURL string       `gorm:"size:512" json:"evidenceUrl"`
	Status      AppealStatus `gorm:"size:16;not null;default:pending;index" json:"status"`
	HandledBy   string       `gorm:"type:uuid;default:null" json:"handledBy,omitempty"`
	HandledAt   *time.Time   `json:"handledAt,omitempty"`
	CreatedAt   time.Time    `json:"createdAt"`
	Penalty     *Penalty     `gorm:"foreignKey:PenaltyID" json:"penalty,omitempty"`
	User        *User        `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// EloHistory 是一名选手的一次 ELO 变化：打完一场比赛，或管理员手动改分。
//
// 这张表是算出来的：每次导入、撤销、改分、绑定账号，都按时间顺序把全部比赛重算一遍再整表重写
// （见 service/elo_replay.go），不要手改。原始数据在 overstat_imports 和 elo_adjustments。
type EloHistory struct {
	ID     string `gorm:"type:uuid;primaryKey" json:"id"`
	UserID string `gorm:"type:uuid;index;not null" json:"userId"`
	// Kind：match（比赛）/ adjust（手动改分）；空的是 2026-12-16 以前按局结算的旧记录，启动时会清掉。
	Kind string `gorm:"size:16;not null;default:''" json:"kind"`
	// ImportID 指向 overstat_imports；TournamentID 只有网站上有的赛事才有。
	ImportID     string `gorm:"type:uuid;index;default:null" json:"importId"`
	TournamentID string `gorm:"type:uuid;index;default:null" json:"tournamentId"`
	// MatchID 是按局结算时代的字段，现在整场结算一次，不再写。
	MatchID          string    `gorm:"type:uuid;index;default:null" json:"matchId"`
	Title            string    `gorm:"size:240" json:"title"`
	RatingBefore     float64   `json:"ratingBefore"`
	RatingAfter      float64   `json:"ratingAfter"`
	Delta            float64   `json:"delta"`
	PlacementScore   float64   `json:"placementScore"`
	ExpectedScore    float64   `json:"expectedScore"`
	PerformanceScore float64   `json:"performanceScore"`
	KFactor          float64   `json:"kFactor"`
	StageWeight      float64   `json:"stageWeight"`
	CreatedAt        time.Time `json:"createdAt"`
}

// RolePermission 是对某个角色默认权限的「显式覆盖」。
//
// 默认矩阵写在代码里（见 service/permission.go），数据库只存被改过的格子：
// 不存全矩阵，升级新增权限时不会出现「旧库缺一行 → 权限忽然消失」。
type RolePermission struct {
	Role       string    `gorm:"size:32;primaryKey" json:"role"`
	Permission string    `gorm:"size:32;primaryKey" json:"permission"`
	Allowed    bool      `gorm:"not null;default:false" json:"allowed"`
	UpdatedBy  string    `gorm:"type:uuid;default:null" json:"updatedBy,omitempty"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// Setting 是站点级配置（键值对）。目前用于 EVO 域名与锁定开关。
type Setting struct {
	Key       string    `gorm:"size:64;primaryKey" json:"key"`
	Value     string    `gorm:"size:4096;not null;default:''" json:"value"`
	UpdatedBy string    `gorm:"type:uuid;default:null" json:"updatedBy,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Role 是后台角色：内置五级 + 运营自建的合作方/主播等。
//
// Base 决定「进不进后台、能不能用 organizer 路由」：custom 角色继承一个内置
// 基础角色，具体能做什么仍由 role_permissions 逐格决定。
//
// v33 · C6：内置五个角色也从本表起一行（启动时 EnsureBuiltinRoleRows 补种），
// 名称 / 继承 / 说明可以在后台改 —— 代码定义退位成「首次种子 + 兜底」。
// DeletedAt 是内置角色的墓碑：内置行被删时写这里而不是物理删，
// 否则下次启动补种会把行填回来；补种与解析都以「有行就算数（墓碑除外）」为准。
type RoleDefinition struct {
	Key         string     `gorm:"size:32;primaryKey" json:"key"`
	Label       string     `gorm:"size:32;not null" json:"label"`
	Base        string     `gorm:"size:16;not null;default:player" json:"base"`
	Description string     `gorm:"size:160" json:"description"`
	Builtin     bool       `gorm:"not null;default:false" json:"builtin"`
	CreatedBy   string     `gorm:"type:uuid;default:null" json:"createdBy,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	DeletedAt   *time.Time `gorm:"index" json:"deletedAt,omitempty"`
}

// TableName 把 RoleDefinition 固定到 roles（默认会复数成 role_definitions）。
func (RoleDefinition) TableName() string { return "roles" }

// FeedbackReply 是反馈的二次回复：用户补充、运营追问，构成一条时间线。
type FeedbackReply struct {
	ID         string    `gorm:"type:uuid;primaryKey" json:"id"`
	FeedbackID string    `gorm:"type:uuid;index;not null" json:"feedbackId"`
	UserID     string    `gorm:"type:uuid;default:null" json:"userId,omitempty"`
	AuthorType string    `gorm:"size:16;not null;default:user" json:"authorType"`
	Body       string    `gorm:"size:1000;not null" json:"body"`
	CreatedAt  time.Time `json:"createdAt"`
	// LastSeenAt 是提交人「读过这条回复」的水位（v33 · E-2）：
	// 用户打开反馈页时把名下反馈的全部 staff 回复一次性刷成当前时间；
	// 未读数 = staff 回复里 last_seen_at 为空、或早于回复自身的 created_at 的条数。
	// 只对运营回复有意义：用户自己的补充不存在「已读未读」。
	LastSeenAt *time.Time `json:"lastSeenAt,omitempty"`
	User       *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// TableName 明确表名，避免 GORM 复数命名在迁移间漂移。
func (User) TableName() string         { return "users" }
func (Team) TableName() string         { return "teams" }
func (TeamMember) TableName() string   { return "team_members" }
func (LFTPost) TableName() string      { return "lft_posts" }
func (TeamInvite) TableName() string   { return "team_invites" }
func (Tournament) TableName() string   { return "tournaments" }
func (NewsPost) TableName() string     { return "news_posts" }
func (Registration) TableName() string { return "registrations" }
func (Match) TableName() string        { return "matches" }
func (MatchResult) TableName() string  { return "match_results" }

func (Notification) TableName() string { return "notifications" }
func (AuditLog) TableName() string     { return "audit_logs" }

func (HallPost) TableName() string       { return "hall_posts" }
func (HallLike) TableName() string       { return "hall_likes" }
func (HallComment) TableName() string    { return "hall_comments" }
func (Feedback) TableName() string       { return "feedbacks" }
func (AnalyticsEvent) TableName() string { return "analytics_events" }

func (TournamentApplication) TableName() string { return "tournament_applications" }

func (SpectatorApplication) TableName() string { return "spectator_applications" }

var ErrNotFound = errors.New("not found")

// ---- 回灌：EVO 剪掉的 chat / drop 模型块（大版本功能保留） ----

// ChatRoomType 是聊天频道类型。
//
// 为什么只有三种：社区赛的场景就三类 —— 全站大厅、某支战队内部、某场赛事的参赛/观战群。
// 私聊需要好友关系与更细的权限，等有真实需求再加，不在第一版里挖坑。

type ChatRoomType string

// DropPick 是跳点板上的一条选点：每支队每场赛事只能选一个点位。

type DropPick struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string    `gorm:"type:uuid;uniqueIndex:idx_drop_pick_team;not null" json:"tournamentId"`
	TeamID       string    `gorm:"type:uuid;uniqueIndex:idx_drop_pick_team;not null" json:"teamId"`
	POI          string    `gorm:"column:poi;size:64;not null" json:"poi"`
	PickOrder    int       `gorm:"not null;default:0" json:"pickOrder"`
	PickedAt     time.Time `json:"pickedAt"`
}

// ChatReportStatus 是举报的处理状态。

type ChatReportStatus string

func (DropPick) TableName() string            { return "drop_picks" }
func (ChatMessage) TableName() string         { return "chat_messages" }
func (ChatMute) TableName() string            { return "chat_mutes" }
func (ChatModerationEvent) TableName() string { return "chat_moderation_events" }

// ---- 回灌二：chat/drop 家族块补齐 ----

// DropMode 是跳点板选点顺序的生成模式。
//
//   - random：完全随机（默认，适合赛前娱乐局）
//   - algs：按上一局名次升序，没打完的按当前排名（贴近 ALGS 的“上局名次优先”）
//   - weak：按当前总积分升序（弱者先选，照顾弱队）

type DropMode string

// DropModes 返回全部合法选点模式，供校验与文档使用。

// DropModeLabel 是模式的中文名。

// ChatMessage 是一条聊天消息。

type ChatMessage struct {
	ID        string       `gorm:"type:uuid;primaryKey" json:"id"`
	RoomType  ChatRoomType `gorm:"size:16;not null;index:idx_chat_room_created,priority:1" json:"roomType"`
	RoomID    string       `gorm:"type:uuid;not null;index:idx_chat_room_created,priority:2" json:"roomId"`
	UserID    string       `gorm:"type:uuid;not null;index" json:"userId"`
	Body      string       `gorm:"size:300;not null" json:"body"`
	CreatedAt time.Time    `gorm:"index:idx_chat_room_created,priority:3" json:"createdAt"`
	// 软删除：保留行是为了审计（谁删的、什么时候），查询侧过滤 deleted_at IS NULL。
	DeletedAt *time.Time `json:"deletedAt,omitempty"`
	DeletedBy string     `gorm:"type:uuid" json:"deletedBy,omitempty"`
	User      *User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// ChatMute 是聊天禁言记录：一人一条，续期覆盖。

type ChatMute struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID    string    `gorm:"type:uuid;uniqueIndex;not null" json:"userId"`
	Reason    string    `gorm:"size:200" json:"reason"`
	CreatedBy string    `gorm:"type:uuid" json:"createdBy"`
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
	User      *User     `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// ChatModerationEvent 是一次「被拦下的发言」留档，供后台看屏蔽词命中情况。
//
// 只存片段与分类，不存完整原文：过滤命中的内容本身往往就是违规文本，
// 没必要在库里再复制一份；片段足够复盘「为什么拦」。

type ChatModerationEvent struct {
	ID       string       `gorm:"type:uuid;primaryKey" json:"id"`
	UserID   string       `gorm:"type:uuid;index;not null" json:"userId"`
	RoomType ChatRoomType `gorm:"size:16;not null" json:"roomType"`
	RoomID   string       `gorm:"type:uuid;not null" json:"roomId"`
	Category string       `gorm:"size:24;not null;index" json:"category"`
	Snippet  string       `gorm:"size:120" json:"snippet"`
	// Matched 是命中的词（逗号分隔，最多 3 个），后台据此统计「该补哪些词」。
	Matched   string    `gorm:"size:120" json:"matched"`
	CreatedAt time.Time `gorm:"index" json:"createdAt"`
	User      *User     `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// ChatBlocklist 是后台维护的「追加词库」：静态词表在代码里，运营补的词入库。
//
// 为什么不直接改代码里的词表：补词是运营动作，不该要求发版；
// 静态词表保留为「基线」，后台加的词只增不减地叠加，删错了也不至于把基线弄丢。

type ChatBlocklist struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	Word      string    `gorm:"size:64;uniqueIndex;not null" json:"word"`
	Category  string    `gorm:"size:24;not null" json:"category"`
	CreatedBy string    `gorm:"type:uuid" json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
}

// ChatReport 是一条聊天举报。

type ChatReport struct {
	ID         string           `gorm:"type:uuid;primaryKey" json:"id"`
	MessageID  string           `gorm:"type:uuid;index;not null" json:"messageId"`
	ReporterID string           `gorm:"type:uuid;index;not null" json:"reporterId"`
	Reason     string           `gorm:"size:32;not null" json:"reason"`
	Note       string           `gorm:"size:300" json:"note"`
	Status     ChatReportStatus `gorm:"size:16;not null;default:open;index" json:"status"`
	HandledBy  string           `gorm:"type:uuid" json:"handledBy,omitempty"`
	HandledAt  *time.Time       `json:"handledAt,omitempty"`
	CreatedAt  time.Time        `json:"createdAt"`
}

// ---- 回灌三：chat room 常量 ----

const (
	RoomGlobal     ChatRoomType = "global"     // 全站大厅（RoomID 固定为全零 UUID）
	RoomTeam       ChatRoomType = "team"       // 战队频道（仅队员可读写）
	RoomTournament ChatRoomType = "tournament" // 赛事频道（参赛 / 观战 / 主办方可读写）
)

const GlobalRoomID = "00000000-0000-0000-0000-000000000000"

// ---- 回灌四：chat report 状态常量 ----

const (
	ReportOpen      ChatReportStatus = "open"      // 待处理
	ReportResolved  ChatReportStatus = "resolved"  // 已处理（删消息 / 禁言）
	ReportDismissed ChatReportStatus = "dismissed" // 驳回（不违规）
)

// ---- 回灌五：DropMode.Label ----

func (m DropMode) Label() string {
	switch m {
	case DropModeALGS:
		return "上局名次优先"
	case DropModeWeak:
		return "弱者优先"
	case DropModeRandom:
		return "随机"
	default:
		return string(m)
	}
}

// ---- 回灌六b：DropMode 常量 ----

const (
	DropModeRandom DropMode = "random"
	DropModeALGS   DropMode = "algs"
	DropModeWeak   DropMode = "weak"
)

// ---- 回灌六c：DropMode.Valid ----

func (m DropMode) Valid() bool {
	switch m {
	case DropModeRandom, DropModeALGS, DropModeWeak:
		return true
	default:
		return false
	}
}

// ---- 回灌(2026-12-17):Division 组别类型(EVO 重写时整块摘掉,积分/赛事汇总仍用) ----
// Division 是赛事组别：同一个赛季内按水平分层的三条赛道。
type Division string

const (
	DivisionAll        Division = "all"        // 全组别（筛选用；不是可报名的组别）
	DivisionElite      Division = "elite"      // 精英组
	DivisionChallenger Division = "challenger" // 挑战者组（默认组别）
	DivisionRookie     Division = "rookie"     // 新人组
)

// Valid 判断组别取值是否合法。
//
// 除三个内置组别外，允许运营自定义组别（如 major / open-qualifier）：
// 规则是 2-24 位小写字母、数字或中划线，且不能以符号开头。
// 数据库列本来就是字符串，自定义组别不需要迁移。
func (d Division) Valid() bool {
	if d == DivisionElite || d == DivisionChallenger || d == DivisionRookie || d == DivisionAll {
		return true
	}
	raw := string(d)
	if len(raw) < 2 || len(raw) > 24 {
		return false
	}
	for i, r := range raw {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
		case r == '-':
			if i == 0 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// Divisions 返回内置组别（不含 all：它是筛选值，不是可创建的组别）。
func Divisions() []Division {
	return []Division{DivisionElite, DivisionChallenger, DivisionRookie}
}

// Label 返回组别中文名；自定义组别原样返回。
func (d Division) Label() string {
	switch d {
	case DivisionAll:
		return "全组别"
	case DivisionElite:
		return "精英组"
	case DivisionChallenger:
		return "挑战者组"
	case DivisionRookie:
		return "新人组"
	default:
		return string(d)
	}
}

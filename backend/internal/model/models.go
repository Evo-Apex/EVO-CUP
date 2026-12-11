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

// Position 对应 Apex 英雄的五类传奇定位。
type Position string

const (
	PosAssault    Position = "assault"    // 突击
	PosSkirmisher Position = "skirmisher" // 游击
	PosRecon      Position = "recon"      // 侦察
	PosController Position = "controller" // 控制
	PosSupport    Position = "support"    // 支援
)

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

type TournamentStatus string

const (
	TStatusDraft       TournamentStatus = "draft"
	TStatusRegistering TournamentStatus = "registering"
	TStatusCheckin     TournamentStatus = "checkin"
	TStatusOngoing     TournamentStatus = "ongoing"
	TStatusFinished    TournamentStatus = "finished"
	TStatusCancelled   TournamentStatus = "cancelled"
)

type Format string

const (
	FormatPoints     Format = "points"
	FormatMatchPoint Format = "match_point"
)

// Division 是赛事组别：同一个赛季内按水平分层的三条赛道。
type Division string

const (
	DivisionElite      Division = "elite"      // 精英组
	DivisionChallenger Division = "challenger" // 挑战者组（默认组别）
	DivisionRookie     Division = "rookie"     // 新人组
)

// Valid 判断组别取值是否合法。
func (d Division) Valid() bool {
	switch d {
	case DivisionElite, DivisionChallenger, DivisionRookie:
		return true
	default:
		return false
	}
}

// Divisions 返回全部合法组别，供校验与文档使用。
func Divisions() []Division {
	return []Division{DivisionElite, DivisionChallenger, DivisionRookie}
}

// DropMode 是跳点板选点顺序的生成模式。
//
//   - random：完全随机（默认，适合赛前娱乐局）
//   - algs：按上一局名次升序，没打完的按当前排名（贴近 ALGS 的“上局名次优先”）
//   - weak：按当前总积分升序（弱者先选，照顾弱队）
type DropMode string

const (
	DropModeRandom DropMode = "random"
	DropModeALGS   DropMode = "algs"
	DropModeWeak   DropMode = "weak"
)

// Valid 判断选点模式取值是否合法。
func (m DropMode) Valid() bool {
	switch m {
	case DropModeRandom, DropModeALGS, DropModeWeak:
		return true
	default:
		return false
	}
}

// DropModes 返回全部合法选点模式，供校验与文档使用。
func DropModes() []DropMode {
	return []DropMode{DropModeRandom, DropModeALGS, DropModeWeak}
}

// DropModeLabel 是模式的中文名。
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

type MemberRole string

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
	Nickname          string   `json:"nickname" gorm:"size:64"`
	EAID              string   `json:"eaId" gorm:"size:64"`
	RankTier          RankTier `json:"rankTier" gorm:"size:16"`
	RankScreenshotURL string   `json:"rankScreenshotUrl" gorm:"size:512"`
}

type User struct {
	ID             string     `gorm:"type:uuid;primaryKey" json:"id"`
	Username       string     `gorm:"size:32;uniqueIndex;not null" json:"username"`
	Email          string     `gorm:"size:160;uniqueIndex;not null" json:"email"`
	PasswordHash   string     `gorm:"size:120;not null" json:"-"`
	Role           Role       `gorm:"size:16;not null;default:player" json:"role"`
	EAID           string     `gorm:"size:64" json:"eaId"`
	SteamID        string     `gorm:"size:64" json:"steamId"`
	PreferredRoles StringList `gorm:"type:jsonb" json:"preferredRoles"`
	// FavoriteLegends 是选手卡片上的「本命传奇」，玩家自己维护。
	FavoriteLegends StringList `gorm:"type:jsonb" json:"favoriteLegends"`
	// RankTier 是 8 档段位枚举（见 RankTier）；RP 已从产品中移除。
	RankTier          RankTier  `gorm:"size:16" json:"rankTier"`
	RankScreenshotURL string    `gorm:"size:512" json:"rankScreenshotUrl"`
	AvatarURL         string    `gorm:"size:512" json:"avatarUrl"`
	Bio               string    `gorm:"size:280" json:"bio"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type Team struct {
	ID          string       `gorm:"type:uuid;primaryKey" json:"id"`
	Name        string       `gorm:"size:48;uniqueIndex;not null" json:"name"`
	Tag         string       `gorm:"size:8;not null" json:"tag"`
	LogoURL     string       `gorm:"size:512" json:"logoUrl"`
	Description string       `gorm:"size:280" json:"description"`
	CaptainID   string       `gorm:"type:uuid;index;not null" json:"captainId"`
	InviteCode  string       `gorm:"size:8;uniqueIndex;not null" json:"inviteCode"`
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
	ID              string    `gorm:"type:uuid;primaryKey" json:"id"`
	Slug            string    `gorm:"size:80;uniqueIndex;not null" json:"slug"`
	Title           string    `gorm:"size:120;not null" json:"title"`
	Description     string    `gorm:"type:text" json:"description"`
	CoverURL        string    `gorm:"size:512" json:"coverUrl"`
	StartsAt        time.Time `gorm:"index:idx_tournaments_status_starts_at,priority:2" json:"startsAt"`
	CheckinOpensAt  time.Time `json:"checkinOpensAt"`
	CheckinClosesAt time.Time `json:"checkinClosesAt"`
	MaxTeams        int       `gorm:"not null;default:20" json:"maxTeams"`
	// Kind / Mode / TeamSize：官方或社区、大逃杀或竞技场、每队人数。
	Kind                TournamentKind `gorm:"size:16;not null;default:official;index" json:"kind"`
	Mode                TournamentMode `gorm:"size:16;not null;default:battle_royale;index" json:"mode"`
	TeamSize            int            `gorm:"not null;default:3" json:"teamSize"`
	Format              Format         `gorm:"size:16;not null;default:points" json:"format"`
	Division            Division       `gorm:"size:16;not null;default:challenger;index" json:"division"`
	MatchPointThreshold int            `gorm:"not null;default:50" json:"matchPointThreshold"`
	KillsCapPerMatch    int            `gorm:"not null;default:0" json:"killsCapPerMatch"`
	TotalMatches        int            `gorm:"not null;default:6" json:"totalMatches"`
	CustomPoints        IntList        `gorm:"type:jsonb" json:"customPoints"`
	RoomCode            string         `gorm:"size:64" json:"roomCode"`
	// DropMap / DropOrder 是「跳点板」：地图槽位与按模式抽出的选点顺序（teamID 列表）。
	DropMap string `gorm:"size:48;not null;default:worlds-edge" json:"dropMap"`
	// DropMode 决定选点顺序怎么生成：random 随机 / algs 上局名次 / weak 弱者优先。
	DropMode       DropMode         `gorm:"size:16;not null;default:random" json:"dropMode"`
	DropOrder      StringList       `gorm:"type:jsonb" json:"dropOrder"`
	Status         TournamentStatus `gorm:"size:16;not null;default:draft;index;index:idx_tournaments_status_starts_at,priority:1" json:"status"`
	ChampionTeamID string           `gorm:"type:text" json:"championTeamId"`
	CreatedBy      string           `gorm:"type:uuid" json:"createdBy"`
	CreatedAt      time.Time        `json:"createdAt"`
	UpdatedAt      time.Time        `json:"updatedAt"`
}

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
	WaitlistPos  int                `gorm:"not null;default:0" json:"waitlistPos"`
	IsCheckedIn  bool               `gorm:"not null;default:false" json:"isCheckedIn"`
	CheckedInAt  *time.Time         `json:"checkedInAt"`
	PromotedAt   *time.Time         `json:"promotedAt"`
	// 报名资料：只在提交者本人（myRegistration）与后台接口返回，公开列表一律留空。
	ContactQQ             string        `gorm:"size:16" json:"contactQq"`
	LastRankScreenshotURL string        `gorm:"size:512" json:"lastRankScreenshotUrl"`
	SeasonBadges          StringList    `gorm:"type:jsonb" json:"seasonBadges"`
	Roster                []RosterEntry `gorm:"serializer:json;type:jsonb" json:"roster"`
	CreatedAt             time.Time     `json:"createdAt"`
	UpdatedAt             time.Time     `json:"updatedAt"`
	Team                  *Team         `gorm:"foreignKey:TeamID" json:"team,omitempty"`
	Tournament            *Tournament   `gorm:"foreignKey:TournamentID" json:"tournament,omitempty"`
}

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

// Notification 是站内通知：报名/候补/判负/结算等关键节点写给队长看的一条消息。
// 只保留最近记录即可，历史通知不做归档。
type Notification struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID    string    `gorm:"type:uuid;index;not null" json:"userId"`
	Type      string    `gorm:"size:32;not null" json:"type"`
	Title     string    `gorm:"size:120;not null" json:"title"`
	Body      string    `gorm:"size:280" json:"body"`
	Link      string    `gorm:"size:256" json:"link"`
	IsRead    bool      `gorm:"not null;default:false" json:"isRead"`
	CreatedAt time.Time `json:"createdAt"`
}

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
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID    *string   `gorm:"type:uuid;index" json:"userId"`
	Type      string    `gorm:"size:16;not null;index" json:"type"`
	Title     string    `gorm:"size:120;not null" json:"title"`
	Body      string    `gorm:"size:2000" json:"body"`
	Contact   string    `gorm:"size:160" json:"contact"`
	Page      string    `gorm:"size:160" json:"page"`
	Status    string    `gorm:"size:16;not null;default:new;index" json:"status"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// DropPick 是跳点板上的一条选点：每支队每场赛事只能选一个点位。
type DropPick struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string    `gorm:"type:uuid;uniqueIndex:idx_drop_pick_team;not null" json:"tournamentId"`
	TeamID       string    `gorm:"type:uuid;uniqueIndex:idx_drop_pick_team;not null" json:"teamId"`
	POI          string    `gorm:"column:poi;size:64;not null" json:"poi"`
	PickOrder    int       `gorm:"not null;default:0" json:"pickOrder"`
	PickedAt     time.Time `json:"pickedAt"`
}

// AnalyticsEvent 是匿名/登录都可上报的浏览事件，用于后台流量看板。
type AnalyticsEvent struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	Path      string    `gorm:"size:256;not null" json:"path"`
	Referrer  string    `gorm:"size:256" json:"referrer"`
	SessionID string    `gorm:"size:64;index" json:"sessionId"`
	UserID    *string   `gorm:"type:uuid;index" json:"userId"`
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
	ID          string            `gorm:"type:uuid;primaryKey" json:"id"`
	ApplicantID string            `gorm:"type:uuid;index;not null" json:"applicantId"`
	Title       string            `gorm:"size:120;not null" json:"title"`
	Description string            `gorm:"size:2000" json:"description"`
	Format      Format            `gorm:"size:16;not null;default:points" json:"format"`
	Mode        TournamentMode    `gorm:"size:16;not null;default:battle_royale" json:"mode"`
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

// ChatRoomType 是聊天频道类型。
//
// 为什么只有三种：社区赛的场景就三类 —— 全站大厅、某支战队内部、某场赛事的参赛/观战群。
// 私聊需要好友关系与更细的权限，等有真实需求再加，不在第一版里挖坑。
type ChatRoomType string

const (
	RoomGlobal     ChatRoomType = "global"     // 全站大厅（RoomID 固定为全零 UUID）
	RoomTeam       ChatRoomType = "team"       // 战队频道（仅队员可读写）
	RoomTournament ChatRoomType = "tournament" // 赛事频道（参赛 / 观战 / 主办方可读写）
)

// Valid 判断频道类型是否合法。
func (r ChatRoomType) Valid() bool {
	switch r {
	case RoomGlobal, RoomTeam, RoomTournament:
		return true
	default:
		return false
	}
}

// Label 是频道的中文名。
func (r ChatRoomType) Label() string {
	switch r {
	case RoomGlobal:
		return "世界频道"
	case RoomTeam:
		return "战队频道"
	case RoomTournament:
		return "赛事频道"
	default:
		return string(r)
	}
}

// GlobalRoomID 是大厅频道的固定 RoomID。
//
// 用固定 UUID 而不是空串：RoomID 是 uuid 列，空串在 Postgres 里会直接
// 报 invalid input syntax，历史上 team_members 就踩过一次这个坑。
const GlobalRoomID = "00000000-0000-0000-0000-000000000000"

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

// PenaltyType 是判罚类型：把已有的几个动作（取消资格、移出报名、单局置零、
// 聊天禁言）统一记成一条时间线，后台才能回答「这个人/这支队被怎么处理过」。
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

// ChatReportStatus 是举报的处理状态。
type ChatReportStatus string

const (
	ReportOpen      ChatReportStatus = "open"      // 待处理
	ReportResolved  ChatReportStatus = "resolved"  // 已处理（删消息 / 禁言）
	ReportDismissed ChatReportStatus = "dismissed" // 驳回（不违规）
)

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
func (DropPick) TableName() string       { return "drop_picks" }
func (AnalyticsEvent) TableName() string { return "analytics_events" }

func (TournamentApplication) TableName() string { return "tournament_applications" }

func (SpectatorApplication) TableName() string { return "spectator_applications" }
func (ChatMessage) TableName() string          { return "chat_messages" }
func (ChatMute) TableName() string             { return "chat_mutes" }
func (ChatModerationEvent) TableName() string  { return "chat_moderation_events" }

var ErrNotFound = errors.New("not found")

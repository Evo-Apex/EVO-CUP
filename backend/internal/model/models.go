package model

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

type Role string

const (
	RolePlayer Role = "player"
	RoleAdmin  Role = "admin"
)

// Position 对应 Apex 英雄的五类传奇定位。
type Position string

const (
	PosAssault    Position = "assault"    // 突击
	PosSkirmisher Position = "skirmisher" // 游击
	PosRecon      Position = "recon"      // 侦察
	PosController Position = "controller" // 控制
	PosSupport    Position = "support"    // 支援
)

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
	Nickname          string `json:"nickname" gorm:"size:64"`
	EAID              string `json:"eaId" gorm:"size:64"`
	RankTier          string `json:"rankTier" gorm:"size:32"`
	RankScreenshotURL string `json:"rankScreenshotUrl" gorm:"size:512"`
}

type User struct {
	ID                string     `gorm:"type:uuid;primaryKey" json:"id"`
	Username          string     `gorm:"size:32;uniqueIndex;not null" json:"username"`
	Email             string     `gorm:"size:160;uniqueIndex;not null" json:"email"`
	PasswordHash      string     `gorm:"size:120;not null" json:"-"`
	Role              Role       `gorm:"size:16;not null;default:player" json:"role"`
	EAID              string     `gorm:"size:64" json:"eaId"`
	SteamID           string     `gorm:"size:64" json:"steamId"`
	PreferredRoles    StringList `gorm:"type:jsonb" json:"preferredRoles"`
	RankTier          string     `gorm:"size:32" json:"rankTier"`
	RankRP            int        `json:"rankRp"`
	RankScreenshotURL string     `gorm:"size:512" json:"rankScreenshotUrl"`
	AvatarURL         string     `gorm:"size:512" json:"avatarUrl"`
	Bio               string     `gorm:"size:280" json:"bio"`
	CreatedAt         time.Time  `json:"createdAt"`
	UpdatedAt         time.Time  `json:"updatedAt"`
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
	RankTier       string     `gorm:"size:32" json:"rankTier"`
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
	ID                  string           `gorm:"type:uuid;primaryKey" json:"id"`
	Slug                string           `gorm:"size:80;uniqueIndex;not null" json:"slug"`
	Title               string           `gorm:"size:120;not null" json:"title"`
	Description         string           `gorm:"type:text" json:"description"`
	CoverURL            string           `gorm:"size:512" json:"coverUrl"`
	StartsAt            time.Time        `json:"startsAt"`
	CheckinOpensAt      time.Time        `json:"checkinOpensAt"`
	CheckinClosesAt     time.Time        `json:"checkinClosesAt"`
	MaxTeams            int              `gorm:"not null;default:20" json:"maxTeams"`
	Format              Format           `gorm:"size:16;not null;default:points" json:"format"`
	Division            Division         `gorm:"size:16;not null;default:challenger;index" json:"division"`
	MatchPointThreshold int              `gorm:"not null;default:50" json:"matchPointThreshold"`
	KillsCapPerMatch    int              `gorm:"not null;default:0" json:"killsCapPerMatch"`
	TotalMatches        int              `gorm:"not null;default:6" json:"totalMatches"`
	CustomPoints        IntList          `gorm:"type:jsonb" json:"customPoints"`
	RoomCode            string           `gorm:"size:64" json:"roomCode"`
	Status              TournamentStatus `gorm:"size:16;not null;default:draft;index" json:"status"`
	ChampionTeamID      string           `gorm:"type:text" json:"championTeamId"`
	CreatedBy           string           `gorm:"type:uuid" json:"createdBy"`
	CreatedAt           time.Time        `json:"createdAt"`
	UpdatedAt           time.Time        `json:"updatedAt"`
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
	TournamentID string             `gorm:"type:uuid;uniqueIndex:idx_tournament_team;not null" json:"tournamentId"`
	TeamID       string             `gorm:"type:uuid;uniqueIndex:idx_tournament_team;not null" json:"teamId"`
	Status       RegistrationStatus `gorm:"size:16;not null;default:pending" json:"status"`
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
	TournamentID string        `gorm:"type:uuid;index;not null" json:"tournamentId"`
	MatchNumber  int           `gorm:"not null" json:"matchNumber"`
	MapName      string        `gorm:"size:48" json:"mapName"`
	Status       MatchStatus   `gorm:"size:16;not null;default:scheduled" json:"status"`
	Results      []MatchResult `gorm:"foreignKey:MatchID;constraint:OnDelete:CASCADE" json:"results,omitempty"`
	StartedAt    *time.Time    `json:"startedAt"`
	FinishedAt   *time.Time    `json:"finishedAt"`
	CreatedAt    time.Time     `json:"createdAt"`
}

type MatchResult struct {
	ID           string    `gorm:"type:uuid;primaryKey" json:"id"`
	MatchID      string    `gorm:"type:uuid;uniqueIndex:idx_match_team;not null" json:"matchId"`
	TournamentID string    `gorm:"type:uuid;index;not null" json:"tournamentId"`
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

var ErrNotFound = errors.New("not found")

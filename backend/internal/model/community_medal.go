package model

import "time"

// CommunityMedal 在撤销后保留原记录，结算只能首次插入，不能越过人工撤销。
type CommunityMedal struct {
	UserID     string    `gorm:"type:uuid;primaryKey"`
	Kind       string    `gorm:"size:16;primaryKey"`
	Active     bool      `gorm:"not null"`
	AwardedAt  time.Time `gorm:"not null"`
	ReviewerID string    `gorm:"type:uuid;not null"`
	UpdatedAt  time.Time `gorm:"not null"`
}

// PostReview 是单场复核记录。违规标记整场共用，绿玩和金属杯各结算一次、互不影响。
type PostReview struct {
	TournamentID string               `gorm:"type:uuid;primaryKey"`
	Revision     int                  `gorm:"not null"`
	Tags         map[string]ReviewTag `gorm:"serializer:json;type:jsonb"`
	Green        ReviewSettlement     `gorm:"embedded"`
	Metal        ReviewSettlement     `gorm:"embedded;embeddedPrefix:metal_"`
	UpdatedAt    time.Time
}

// ReviewSettlement 冻结一种勋章结算时的出场名单、标记和发放结果。
type ReviewSettlement struct {
	Missing   int         `gorm:"not null;default:0"`
	Results   []ReviewRow `gorm:"serializer:json;type:jsonb"`
	SettledAt *time.Time
	SettledBy string `gorm:"size:64"`
}
type ReviewTag struct {
	Reason    string    `json:"reason"`
	Note      string    `json:"note,omitempty"`
	Reviewer  string    `json:"reviewer"`
	UpdatedAt time.Time `json:"updatedAt"`
}
type ReviewRow struct {
	UserID   string     `json:"userId"`
	Username string     `json:"username"`
	EAID     string     `json:"eaId"`
	TeamID   string     `json:"teamId"`
	TeamName string     `json:"teamName"`
	Games    int        `json:"games"`
	Tag      *ReviewTag `json:"tag,omitempty"`
	Outcome  string     `json:"outcome"`
	// Held 是所发勋章的持有状态。已结算的旧记录用的是 green 这个键，所以沿用。
	Held string `json:"green"`
}

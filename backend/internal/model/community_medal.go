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

// PostReview 是单场复核记录。草稿只持久化标记，结算后冻结出场名单和当时的发放结果。
type PostReview struct {
	TournamentID string               `gorm:"type:uuid;primaryKey"`
	Revision     int                  `gorm:"not null"`
	Missing      int                  `gorm:"not null;default:0"`
	Tags         map[string]ReviewTag `gorm:"serializer:json;type:jsonb"`
	Results      []ReviewRow          `gorm:"serializer:json;type:jsonb"`
	SettledAt    *time.Time
	SettledBy    string `gorm:"size:64"`
	UpdatedAt    time.Time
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
	Green    string     `json:"green"`
}

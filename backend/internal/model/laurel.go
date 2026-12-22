package model

import "time"

// LaurelOverride 只保存赛管对出场证据的更正。冠军易主后旧队的调整不适用于新队。
type LaurelOverride struct {
	TournamentID string    `gorm:"type:uuid;primaryKey"`
	TeamID       string    `gorm:"type:uuid;primaryKey"`
	UserID       string    `gorm:"type:uuid;primaryKey;index"`
	Granted      bool      `gorm:"not null"`
	MatchNumber  int       `gorm:"not null"`
	Note         string    `gorm:"size:300;not null"`
	ReviewerID   string    `gorm:"type:uuid;not null"`
	UpdatedAt    time.Time `gorm:"not null"`
}

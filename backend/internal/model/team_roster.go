package model

import "time"

// TeamRosterDraft 仅供赛管预排正选。公布前不改报名状态，不占名额。
type TeamRosterDraft struct {
	TournamentID string     `gorm:"type:uuid;primaryKey"`
	SelectedIDs  StringList `gorm:"type:jsonb;not null"`
	Snapshot     string     `gorm:"size:64;not null"`
	Revision     string     `gorm:"type:uuid;not null"`
	UpdatedBy    string     `gorm:"type:uuid;not null"`
	UpdatedAt    time.Time  `gorm:"not null"`
}

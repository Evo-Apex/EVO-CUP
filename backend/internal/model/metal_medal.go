package model

import "time"

// MetalMedal 仅在 Exempt 为真时有效。撤章与取消免审同步，重新颁发时更新授予日期。
type MetalMedal struct {
	UserID     string    `gorm:"type:uuid;primaryKey"`
	Exempt     bool      `gorm:"not null"`
	AwardedAt  time.Time `gorm:"not null"`
	UpdatedAt  time.Time `gorm:"not null"`
	ReviewerID string    `gorm:"type:uuid;not null"`
}

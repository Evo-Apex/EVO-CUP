package model

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/overstat"
)

// OverstatImport 是导入的一场比赛（Overstat 的 CSV）。ELO 和积分榜都从这里算，所以原始数据整份存着：
// 以后重导、撤销前面的某一场，后面的能照着重算。一个赛事最多一条，重新导入就覆盖。
type OverstatImport struct {
	ID string `gorm:"type:uuid;primaryKey" json:"id"`
	// TournamentID 为空表示网站上没有这场赛事（例如网站上线前的训练赛），只算 ELO。
	TournamentID string    `gorm:"type:uuid;index;default:null" json:"tournamentId"`
	Title        string    `gorm:"size:120;not null" json:"title"`
	PlayedAt     time.Time `gorm:"index" json:"playedAt"`
	// EloEnabled / EloWeight 从赛事设置带过来；Final 为 false 是边打边导，只更新积分榜。
	// 这两个不要写 default:true：GORM 新建时会把 false 当成没填，存成 true。
	EloEnabled bool    `gorm:"not null" json:"eloEnabled"`
	EloWeight  float64 `gorm:"not null;default:1" json:"eloWeight"`
	Final      bool    `gorm:"not null" json:"final"`
	// Fingerprint 用来发现同一份数据导了两次。
	Fingerprint string          `gorm:"size:64;index" json:"-"`
	Data        *overstat.Match `gorm:"serializer:json;type:jsonb" json:"-"`
	// Teams：Overstat 的队名 → 网站的战队 ID；空字符串表示这支队没在网站报名。
	Teams     map[string]string `gorm:"serializer:json;type:jsonb" json:"-"`
	CreatedBy string            `gorm:"type:uuid;default:null" json:"createdBy"`
	CreatedAt time.Time         `json:"createdAt"`
	UpdatedAt time.Time         `json:"updatedAt"`
}

// OverstatPlayer 是 Overstat 上的一名选手，以及他绑定的网站账号。
// 没注册网站的人 UserID 为空，分数先存在这里，绑定以后归到账号上；一个账号可以绑几个编号（换过号）。
type OverstatPlayer struct {
	OverstatID string `gorm:"size:32;primaryKey" json:"overstatId"`
	Name       string `gorm:"size:64" json:"name"`
	Team       string `gorm:"size:80" json:"team"`
	UserID     string `gorm:"type:uuid;index;default:null" json:"userId"`
	// 下面三个是重算出来的，同一个账号的几个编号是同一份。
	Rating        float64   `gorm:"not null;default:2400" json:"rating"`
	Games         int       `gorm:"not null;default:0" json:"games"`
	Best          float64   `gorm:"not null;default:2400" json:"best"`
	BindingSource string    `gorm:"size:16;not null;default:unknown" json:"-"`
	BoundBy       string    `gorm:"type:uuid;default:null" json:"-"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// OverstatClaim 是选手自己填的 Overstat 账号，等管理员确认；通过后写进 OverstatPlayer.UserID，这一行就删掉。
type OverstatClaim struct {
	ID         string `gorm:"type:uuid;primaryKey" json:"id"`
	OverstatID string `gorm:"size:32;not null;uniqueIndex:idx_overstat_claim_user" json:"overstatId"`
	UserID     string `gorm:"type:uuid;not null;index;uniqueIndex:idx_overstat_claim_user" json:"userId"`
	Name       string `gorm:"size:64" json:"name"`
	// Status：pending 待确认 / rejected 没通过（Note 是原因，选手看得到）。
	Status     string     `gorm:"size:16;not null;index" json:"status"`
	Note       string     `gorm:"size:200" json:"note"`
	ReviewedBy string     `gorm:"type:uuid;default:null" json:"-"`
	ReviewedAt *time.Time `json:"reviewedAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

// EloAdjustment 是管理员手动改的一次分：UserID 和 OverstatID 有一个就行。
type EloAdjustment struct {
	ID         string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID     string    `gorm:"type:uuid;index;default:null" json:"userId"`
	OverstatID string    `gorm:"size:32;index" json:"overstatId"`
	Delta      float64   `gorm:"not null" json:"delta"`
	Reason     string    `gorm:"size:200;not null" json:"reason"`
	CreatedBy  string    `gorm:"type:uuid;default:null" json:"createdBy"`
	CreatedAt  time.Time `gorm:"index" json:"createdAt"`
}

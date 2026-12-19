package model

import "time"

// Announcement 是后台公告：管理员写一条，发布后全站用户打开网页时弹窗一次。
//
// 设计取舍：
//   - 不做「已读表」：弹窗是否见过记在用户浏览器 localStorage（按公告 id），
//     公告量级是个位数，不值得为它加一张用户已读关联表；
//   - 弹窗只弹「最新一条已发布」：历史公告不回溯轰炸，旧的关掉就关掉；
//   - Published 是开关而不是状态机：下架一条公告就是改回 false，行留着可再发布。
type Announcement struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	Title     string    `gorm:"size:160;not null" json:"title"`
	Body      string    `gorm:"type:text;not null;default:''" json:"body"`
	Published bool      `gorm:"not null;default:false" json:"published"`
	CreatedBy string    `gorm:"type:uuid;index" json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

func (Announcement) TableName() string { return "announcements" }
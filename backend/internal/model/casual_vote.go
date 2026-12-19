package model

import "time"

// CasualVote 是「开黑时间投票」：玩家投自己想在哪天、哪个时段打娱乐赛，
// 主办（staff / organizer / 持 casualVotes.manage 的人）按投票热度开娱乐赛。
//
// 设计取舍：
//   - 一人一（日期 × 时段）一行：重复提交按 upsert 落 note 与 updated_at，
//     不做多行计数——投票是「档期意愿」不是点赞，行数等于意愿格数；
//   - Slot 走白名单六个时段而不是自由文本：后台按档期开赛后要能把
//     同档的票归到一起，自由文本会把「19点 / 19:00 / 晚上七点」拆成三堆；
//   - 不设状态机：开完赛主办删行即可，deleted 标记没有下游消费方。
type CasualVote struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID    string    `gorm:"type:uuid;not null;index:idx_casual_votes_user_date_slot,unique,priority:1" json:"userId"`
	PlayDate  string    `gorm:"size:10;not null;index:idx_casual_votes_user_date_slot,unique,priority:2" json:"playDate"`
	Slot      string    `gorm:"size:16;not null;index:idx_casual_votes_user_date_slot,unique,priority:3" json:"slot"`
	Note      string    `gorm:"size:200;not null;default:''" json:"note"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`

	User *User `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

func (CasualVote) TableName() string { return "casual_votes" }

// CasualVoteSlots 是时段白名单：与前台下拉、后台归并同一份。
var CasualVoteSlots = []string{
	"12:00-14:00",
	"14:00-16:00",
	"16:00-18:00",
	"18:00-20:00",
	"20:00-22:00",
	"22:00-24:00",
}

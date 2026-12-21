package model

import "time"

// 战队级赛事邀请的状态（波 P10）：主办邀请一支队，队长回应。
const (
	TeamInvitePending  = "pending"  // 等队长回应
	TeamInviteAccepted = "accepted" // 接受：队伍已报名进赛事
	TeamInviteDeclined = "declined" // 拒绝：留痕不删行
)

// TournamentTeamInvite 是战队级的赛事邀请（波 P10）：
// 队长 / 组织者在「我的赛事」里邀请一支战队，对方队长在邀请弹窗里接受或拒绝。
// 与 team_invites（队员入队邀请）是两套东西：这套邀的是**队**，接受后走报名。
type TournamentTeamInvite struct {
	ID           string      `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string      `gorm:"type:uuid;index;not null" json:"tournamentId"`
	TeamID       string      `gorm:"type:uuid;index;not null" json:"teamId"`
	InvitedBy    string      `gorm:"type:uuid;not null" json:"invitedBy"`
	Status       string      `gorm:"size:16;not null;default:pending;index" json:"status"`
	CreatedAt    time.Time   `json:"createdAt"`
	UpdatedAt    time.Time   `json:"updatedAt"`
	Tournament   *Tournament `gorm:"foreignKey:TournamentID" json:"tournament,omitempty"`
	Team         *Team       `gorm:"foreignKey:TeamID" json:"team,omitempty"`
}

// TableName 是 gorm 的表名口。
func (TournamentTeamInvite) TableName() string { return "tournament_team_invites" }

package service

import (
	"context"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/captcha"
	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

// Service 汇总所有业务用例依赖。
type Service struct {
	DB        *gorm.DB
	Alloc     lobby.Allocator
	Hub       *events.Hub
	JWTSecret []byte
	TokenTTL  time.Duration
	// Cache 是热点只读接口的 JSON 读缓存；为 nil 时全部走数据库（见 SetCache/AttachCache）。
	Cache *Cache
	// Captcha 是注册验证码存储。默认进程内，main 在 Redis 可用时换成 Redis 实现。
	Captcha CaptchaStore
	// SignupGuard 是「同一 IP 每天最多注册几个账号」的软闸门。
	SignupGuard SignupLimiter
}

// CaptchaStore 是验证码存储的抽象：内存实现与 Redis 实现都满足它。
type CaptchaStore interface {
	Issue(ip string) (id, code, svg string)
	Verify(id, answer, ip string) error
}

// SignupLimiter 是注册日配额的抽象。
type SignupLimiter interface {
	Allow(ip string) bool
	Record(ip string)
	Count(ip string) int
}

// New 构造业务层。
//
// 默认值面向生产：5 分钟有效、5 次尝试、每 IP 每天 5 个注册。
// 本地联调可以在 main 里覆盖 DevCode 与日配额（见 cmd/api/main.go）。
func New(db *gorm.DB, alloc lobby.Allocator, hub *events.Hub, jwtSecret string) *Service {
	return &Service{
		DB:          db,
		Alloc:       alloc,
		Hub:         hub,
		JWTSecret:   []byte(jwtSecret),
		TokenTTL:    72 * time.Hour,
		Captcha:     captcha.New(captcha.Options{}),
		SignupGuard: captcha.NewSignupGuard(10),
	}
}

func (s *Service) publish(tournamentID, eventType string, payload any) {
	if s.Hub != nil {
		s.Hub.Publish(tournamentID, eventType, payload)
	}
}

// publishUser 把事件推给某用户的全部 SSE 连接（波 P36 通知推送）。
func (s *Service) publishUser(userID, eventType string, payload any) {
	if s.Hub != nil {
		s.Hub.PublishUser(userID, eventType, payload)
	}
}

// publishTournamentEvent 把赛事事件扇出两路（波 P37 全站事件总线）：
//
//  1. 赛事频道——详情页挂着的观众（原有行为）；
//  2. 用户频道——该赛事全部报名队伍的队员（波 P37 新增，仅 "tournament"
//     类型）。状态变更（开赛/结算/删除）发生时，报名选手即使不在详情页
//     也能收到顶栏级更新。
//
// 为什么只有 "tournament" 类型扇出：match/standings 是录分高频事件，
// 详情页的赛事频道已经实时覆盖；registration 大多伴随站内通知。
// tournament 状态变更低频且对报名者最有意义，扇出成本一次索引查询。
func (s *Service) publishTournamentEvent(tournamentID, eventType string, payload any) {
	s.publish(tournamentID, eventType, payload)
	if eventType != "tournament" || tournamentID == "" {
		return
	}
	for _, userID := range s.tournamentParticipantIDs(tournamentID) {
		s.publishUser(userID, eventType, payload)
	}
}

// tournamentParticipantIDs 返回某赛事全部报名队伍的相关用户 ID（去重、封顶）。
//
// 两路并集：
//  1. team_members 成员行——常规队伍的全部队员；
//  2. teams.solo_owner_id——单人队的归属玩家。E2E 抓出来的坑：solo 队
//     可以没有 team_members 行（归属只记在 solo_owner_id / captain_id），
//     只查成员行会把所有单人报名者漏掉。
//
// 封顶 500：扇出是给「在线挂流的人」推消息，不是广播系统——超过 500 人
// 的赛事（当前上限 20 队 × 5 人 = 100，远够）说明数据形态变了，宁可少推。
func (s *Service) tournamentParticipantIDs(tournamentID string) []string {
	seen := map[string]struct{}{}
	ids := make([]string, 0, 16)
	var members []string
	if err := s.DB.Table("team_members AS tm").
		Select("DISTINCT tm.user_id").
		Joins("JOIN teams AS t ON t.id = tm.team_id").
		Joins("JOIN registrations AS r ON r.tournament_id = ? AND r.team_id = t.id", tournamentID).
		Pluck("tm.user_id", &members).Error; err == nil {
		for _, id := range members {
			if id == "" {
				continue
			}
			if _, dup := seen[id]; !dup {
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
	}
	var solos []string
	if err := s.DB.Table("teams AS t").
		Select("DISTINCT t.solo_owner_id").
		Joins("JOIN registrations AS r ON r.team_id = t.id AND r.tournament_id = ?", tournamentID).
		Where("t.solo_owner_id <> ''").
		Pluck("t.solo_owner_id", &solos).Error; err == nil {
		for _, id := range solos {
			if id == "" {
				continue
			}
			if _, dup := seen[id]; !dup {
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
	}
	// 第三路（波 P39）：收藏者——不报名也收状态变更 toast。
	for _, id := range s.favoriteUserIDs(tournamentID) {
		if id == "" {
			continue
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	if len(ids) > 500 {
		ids = ids[:500]
	}
	return ids
}

// TeamBrief 是赛事/积分榜中展示队伍所需的最小信息。
type TeamBrief struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	LogoURL string `json:"logoUrl"`
}

func briefFromTeam(team *model.Team) *TeamBrief {
	if team == nil {
		return nil
	}
	return &TeamBrief{ID: team.ID, Name: team.Name, Tag: team.Tag, LogoURL: team.LogoURL}
}

func (s *Service) ctx() context.Context { return context.Background() }

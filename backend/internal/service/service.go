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

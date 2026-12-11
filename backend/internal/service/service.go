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
	// Captcha 是注册验证码的进程内存储；main 会按配置覆盖（TTL / 联调固定答案）。
	Captcha *captcha.Store
	// SignupGuard 是「同一 IP 每天最多注册几个账号」的软闸门。
	SignupGuard *captcha.SignupGuard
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
		SignupGuard: captcha.NewSignupGuard(5),
	}
}

func (s *Service) publish(tournamentID, eventType string, payload any) {
	if s.Hub != nil {
		s.Hub.Publish(tournamentID, eventType, payload)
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

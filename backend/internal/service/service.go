package service

import (
	"context"
	"time"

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
}

// New 构造业务层。
func New(db *gorm.DB, alloc lobby.Allocator, hub *events.Hub, jwtSecret string) *Service {
	return &Service{
		DB:        db,
		Alloc:     alloc,
		Hub:       hub,
		JWTSecret: []byte(jwtSecret),
		TokenTTL:  72 * time.Hour,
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

package service

import (
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// SetStoreManagers 只在服务启动时配置。EP 和履约分开授权，不能借用 admin 的通用放行逻辑。
func (s *Service) SetStoreManagers(ep, shop []string) {
	allowed := func(ids []string) map[string]bool {
		set := make(map[string]bool, len(ids))
		for _, id := range ids {
			if id = strings.TrimSpace(id); id != "" {
				set[id] = true
			}
		}
		return set
	}
	s.epManagers, s.shopManagers = allowed(ep), allowed(shop)
}

func (s *Service) CanManageEP(user *model.User) bool {
	return user != nil && user.Role == model.RoleAdmin && s.epManagers[user.ID]
}

func (s *Service) CanManageShop(user *model.User) bool {
	return user != nil && user.Role == model.RoleAdmin && s.shopManagers[user.ID]
}

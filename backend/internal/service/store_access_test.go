package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestStoreManagersFailClosed(t *testing.T) {
	s := new(Service)
	ep := &model.User{ID: "a", Role: model.RoleAdmin}
	shop := &model.User{ID: "b", Role: model.RoleAdmin}
	if s.CanManageEP(ep) || s.CanManageShop(shop) {
		t.Fatal("空配置不能给普通管理员授予商城或 EP 权限")
	}
	s.SetStoreManagers([]string{" a ", ""}, []string{"b"})
	if !s.CanManageEP(ep) || s.CanManageShop(ep) || !s.CanManageShop(shop) || s.CanManageEP(shop) {
		t.Fatal("EP 和商城权限须独立")
	}
	ep.Role, shop.Role = model.RolePlayer, model.RoleMaintainer
	for _, u := range []*model.User{nil, ep, shop, {Role: model.RoleAdmin}} {
		if s.CanManageEP(u) || s.CanManageShop(u) {
			t.Fatal("未登录、空 ID 和降级用户均不可操作")
		}
	}
}

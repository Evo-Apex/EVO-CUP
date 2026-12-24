package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// TestStoreAccessMatrixGates 是波 P31 的授权口径单测：EP / 商城两键走权限
// 矩阵，不再有 env 白名单。纯逻辑路径（&Service{} 不接库）——
// PermissionsForUser 对 admin 短路直出角色默认矩阵，对非 admin 走
// nil-DB 分支只回角色列，两边都不碰数据库。
func TestStoreAccessMatrixGates(t *testing.T) {
	s := new(Service)

	// admin 默认矩阵全 true：部署即得两把钥匙，零配置。
	admin := &model.User{ID: "a", Role: model.RoleAdmin}
	if !s.CanManageEP(admin) || !s.CanManageShop(admin) {
		t.Fatal("admin 应经角色默认矩阵持有 ep.manage 与 shop.manage")
	}

	// 其余内置角色：两键要经矩阵页逐角色勾选或个人抽屉逐人发放才生效。
	player := &model.User{ID: "p", Role: model.RolePlayer}
	maintainer := &model.User{ID: "m", Role: model.RoleMaintainer}
	organizer := &model.User{ID: "o", Role: model.RoleOrganizer}
	for _, u := range []*model.User{nil, player, maintainer, organizer} {
		if s.CanManageEP(u) || s.CanManageShop(u) {
			t.Fatal("未登录与未发放的非 admin 角色不得管理 EP / 商城")
		}
	}
}

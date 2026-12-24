package service

import (
	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// ---------------------------------------------------------------------------
// EP / 商城的授权判定
//
// 波 P31：从 EVO 的「env 白名单独占」毕业进权限体系。
//
// ep.manage / shop.manage 两键登记在 permissionCatalog（运营组），与其它
// 后台键同一条判定链（PermissionsForUser）：
//   - admin 角色默认矩阵全 true —— 部署即得，无需任何配置；
//   - maintainer / organizer / 自建角色在权限矩阵页逐角色勾选；
//   - 任何角色可在个人抽屉逐人发放或撤销（user_permissions 覆盖行）；
//   - EP 与商城是两把独立钥匙：结算管账本，履约管发货与兑换码。
//
// 热路径成本：PermissionsForUser 对 admin 短路（角色缓存直出、不查覆盖表）；
// 非 admin 多一次 user_id 主键前缀的单行索引查询，与后台其它权限闸同口径。
//
// EVO 时代的 EP_MANAGER_IDS / SHOP_MANAGER_IDS 白名单随波 P31 退役：
// 它与权限矩阵表达同一件事，留着只会多一条绕开审计的旁路。
// ---------------------------------------------------------------------------

func (s *Service) canManageStore(user *model.User, key string) bool {
	if user == nil {
		return false
	}
	return s.PermissionsForUser(user)[key]
}

func (s *Service) CanManageEP(user *model.User) bool {
	return s.canManageStore(user, PermEPManage)
}

func (s *Service) CanManageShop(user *model.User) bool {
	return s.canManageStore(user, PermShopManage)
}

package service

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 后台用户视图是纯函数 buildAdminUserView 的投影，不碰数据库，
// 因此这里直接锁两件事：段位枚举 + 中文名同时下发，以及 RP 字段彻底消失。
// 前后端契约靠它兜底：漏掉 rankTierLabel 会让后台列表只能显示 "master"。

func TestBuildAdminUserViewRankTierLabel(t *testing.T) {
	view := buildAdminUserView(&model.User{
		ID:       "u1",
		Username: "ace",
		Email:    "ace@example.com",
		Role:     model.RoleMaintainer,
		RankTier: model.RankMaster,
	})
	if view == nil {
		t.Fatal("非空用户必须产出视图")
	}
	if view.RankTier != "master" {
		t.Fatalf("rankTier 应为枚举字符串 master，got %q", view.RankTier)
	}
	if view.RankTierLabel != "大师" {
		t.Fatalf("rankTierLabel 应为中文名 大师，got %q", view.RankTierLabel)
	}
	if view.RoleLabel != model.RoleMaintainer.Label() {
		t.Fatalf("roleLabel 应与 Role.Label() 一致，got %q", view.RoleLabel)
	}

	// 还没选段位的用户：两个字段都合法地留空，前端据此显示「未选择」。
	empty := buildAdminUserView(&model.User{ID: "u2", Username: "newbie"})
	if empty.RankTier != "" || empty.RankTierLabel != "" {
		t.Fatalf("空段位应输出空串，got %q / %q", empty.RankTier, empty.RankTierLabel)
	}

	if buildAdminUserView(nil) != nil {
		t.Fatal("nil 用户必须返回 nil 视图")
	}
}

func TestAdminUserViewJSONContract(t *testing.T) {
	view := buildAdminUserView(&model.User{
		ID:             "u1",
		Username:       "ace",
		Email:          "ace@example.com",
		Role:           model.RolePlayer,
		RankTier:       model.RankPredator,
		PreferredRoles: model.StringList{"assault"},
	})
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(raw)
	for _, key := range []string{`"rankTier":`, `"rankTierLabel":`} {
		if !strings.Contains(body, key) {
			t.Errorf("契约字段 %s 缺失：%s", key, body)
		}
	}
	// RP 已从产品移除：再出现 rankRp 就说明旧字段没清干净。
	if strings.Contains(body, `"rankRp":`) {
		t.Errorf("rankRp 不应出现在后台用户视图：%s", body)
	}
}

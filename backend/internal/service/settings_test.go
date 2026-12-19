package service

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这一组测试只吃解析 / 校验 / 闸门这些纯函数，不接 Postgres：
// 备份键的「写严格、读宽松」口径是站点设置的真正逻辑，
// 把它和数据库可用性绑在一起测，会让人分不清「规则错了」还是「没起库」。

// boolPtr 造一个 bool 指针：BackupDaily 用指针表达「没传 / 传了 false」。
func boolPtr(v bool) *bool { return &v }

// setting 造一行设置。
func setting(key, value string) model.Setting { return model.Setting{Key: key, Value: value} }

// TestUpdateSettingsGuards 走 UpdateSettings 的三条纯校验路径：
// 空输入（400）、越界保留天数（400）、没接库（503）。
// 这三条都不碰数据库，闸门与格式校验的回归全在这里。
func TestUpdateSettingsGuards(t *testing.T) {
	svc := New(nil, nil, nil, "settings-guard")

	// 玩家 / 维护员没有 settings.manage：先回 403，不碰参数。
	player := &model.User{ID: "u1", Role: model.RolePlayer}
	if _, err := svc.UpdateSettings(player, SettingsInput{BackupDaily: boolPtr(true)}); err == nil {
		t.Fatal("玩家改备份开关应被拒")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("玩家应回 403，got %d", appErr.Status)
	}

	maintainer := &model.User{ID: "u2", Role: model.RoleMaintainer}
	if _, err := svc.UpdateSettings(maintainer, SettingsInput{BackupKeep: intPtr(14)}); err == nil {
		t.Fatal("维护员改保留天数应被拒")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("维护员应回 403，got %d", appErr.Status)
	}

	// 管理员：权限放行之后才轮到参数校验。
	admin := &model.User{ID: "u3", Role: model.RoleAdmin}

	// 空输入：不知道要改什么，先回 400（不依赖数据库）。
	if _, err := svc.UpdateSettings(admin, SettingsInput{}); err == nil {
		t.Fatal("空输入应回 400")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
		t.Fatalf("空输入应回 400，got %d", appErr.Status)
	}

	// 越界保留天数：0 / 负数 / 超过上限都是 400。
	for _, bad := range []int{0, -1, backupKeepMax + 1} {
		if _, err := svc.UpdateSettings(admin, SettingsInput{BackupKeep: intPtr(bad)}); err == nil {
			t.Fatalf("保留天数 %d 应回 400", bad)
		} else if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("保留天数 %d 应回 400，got %d", bad, appErr.Status)
		}
	}

	// 合法参数 + 没接库：503（不是 500，也不是「假装写成功」）。
	if _, err := svc.UpdateSettings(admin, SettingsInput{BackupDaily: boolPtr(true)}); err == nil {
		t.Fatal("没接库应报错")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("没接库应回 503，got %d", appErr.Status)
	}

	// 没有 actor：401，不是 403。
	if _, err := svc.UpdateSettings(nil, SettingsInput{BackupDaily: boolPtr(true)}); err == nil {
		t.Fatal("未登录应报错")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("未登录应回 401，got %d", appErr.Status)
	}
}

// TestAdminSettingsFromRows 走投影的「脏库」路径：
// 备份键缺省给默认值，脏值不炸整个读口。
func TestAdminSettingsFromRows(t *testing.T) {
	view := adminSettingsFromRows([]model.Setting{
		setting(SettingBackupDaily, "true"),
		setting(SettingBackupKeep, "14"),
	})
	if !view.BackupDaily || view.BackupKeep != 14 {
		t.Fatalf("正常行投影不对：%+v", view)
	}

	// 空表：false / 7 默认值。
	empty := adminSettingsFromRows(nil)
	if empty.BackupDaily || empty.BackupKeep != backupKeepDefault {
		t.Fatalf("空表应回默认值，got %+v", empty)
	}

	// 脏值：开关解析不了就按关闭、天数解析不了就回默认、越界就夹回上限。
	dirty := adminSettingsFromRows([]model.Setting{
		setting(SettingBackupDaily, "nope"),
		setting(SettingBackupKeep, "abc"),
	})
	if dirty.BackupDaily {
		t.Fatal("脏值应回落 false")
	}
	if dirty.BackupKeep != backupKeepDefault {
		t.Fatalf("解析不了的天数应回默认 %d，got %d", backupKeepDefault, dirty.BackupKeep)
	}
	clamped := adminSettingsFromRows([]model.Setting{setting(SettingBackupKeep, "31")})
	if clamped.BackupKeep != backupKeepMax {
		t.Fatalf("31 应夹回 %d，got %d", backupKeepMax, clamped.BackupKeep)
	}

	// JSON 形状：两个键都要在，且没有夹带别人的键。
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("序列化失败：%v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("反序列化失败：%v", err)
	}
	for _, key := range []string{"backupDaily", "backupKeep"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("响应缺 %s：%s", key, raw)
		}
	}
	if _, leaked := decoded["smtp"]; leaked {
		t.Fatal("不该出现的键漏进了响应")
	}
}

// TestAdminSettingsRequiresSettingsManage 走闸门本身：
// nil 401、普通玩家 403、维护员 403（默认没有 settings.manage）、管理员过闸。
func TestAdminSettingsRequiresSettingsManage(t *testing.T) {
	svc := New(nil, nil, nil, "settings-gate")

	if _, err := svc.AdminSettings(nil); err == nil {
		t.Fatal("nil actor 应报错")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("nil actor 应回 401，got %d", appErr.Status)
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u1", Role: model.RolePlayer}); err == nil {
		t.Fatal("普通玩家应读到后台设置")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("普通玩家应回 403，got %d", appErr.Status)
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u3", Role: model.RoleMaintainer}); err == nil {
		t.Fatal("维护员应读到后台设置")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("维护员应回 403，got %d", appErr.Status)
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u2", Role: model.RoleAdmin}); err == nil {
		t.Fatal("管理员不该直接成功")
	} else if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("管理员过闸后应回 503（没接库），got %d", appErr.Status)
	}
}

// intPtr 造一个 int 指针。
func intPtr(v int) *int { return &v }

// 编译期占位：fmt 只被错误文案用到，钉住 import。
var _ = fmt.Sprintf

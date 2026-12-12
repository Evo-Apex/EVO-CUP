package service

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这一组测试只吃解析 / 校验 / 闸门这些纯函数，不接 Postgres：
// 域名规则与「写严格、读宽松」的口径是站点设置的真正逻辑，
// 把它和数据库可用性绑在一起测，会让人分不清「规则错了」还是「没起库」。

// boolPtr 造一个 bool 指针：EVOLock 用指针表达「没传 / 传了 false」。
func boolPtr(v bool) *bool { return &v }

// evoDomains 生成 n 个互不相同的合法域名（用于数量上限）。
func evoDomains(n int) []string {
	out := make([]string, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, fmt.Sprintf("s%d.apex.gg", i))
	}
	return out
}

// TestNormalizeEVODomains 钉住写路径的归一与校验。
func TestNormalizeEVODomains(t *testing.T) {
	got, err := normalizeEVODomains([]string{
		" APEX.GG ", "evo.example.com", "", "apex.gg", "*.sub.apex.gg",
	})
	if err != nil {
		t.Fatalf("合法域名不该报错：%v", err)
	}
	want := []string{"apex.gg", "evo.example.com", "*.sub.apex.gg"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("归一结果不对：want %v, got %v", want, got)
	}

	// 边界值：正好 120 字符要收下，121 字符要拒绝。
	if _, err := normalizeEVODomains([]string{strings.Repeat("a", evoDomainMaxLen)}); err != nil {
		t.Fatalf("120 字符的域名应当合法：%v", err)
	}

	rejects := []struct {
		name    string
		domains []string
	}{
		{"通配符缺 *. 前缀", []string{"*apex.gg"}},
		{"通配符后面没域名", []string{"*."}},
		{"路径注入", []string{"apex.gg/evil"}},
		{"空格", []string{"apex gg.com"}},
		{"下划线", []string{"apex_gg.com"}},
		{"非 ASCII", []string{"例子.com"}},
		{"超过 120 字符", []string{strings.Repeat("a", evoDomainMaxLen+1)}},
	}
	for _, tc := range rejects {
		if _, err := normalizeEVODomains(tc.domains); err == nil {
			t.Fatalf("%s：非法域名不该通过", tc.name)
		} else if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("%s：应回 400，got %d", tc.name, appErr.Status)
		}
	}

	// 数量上限：正好 50 个要收下，51 个要拒绝（报错文案里带限制值）。
	if _, err := normalizeEVODomains(evoDomains(evoDomainMaxCount)); err != nil {
		t.Fatalf("%d 个域名应当合法：%v", evoDomainMaxCount, err)
	}
	if _, err := normalizeEVODomains(evoDomains(evoDomainMaxCount + 1)); err == nil {
		t.Fatalf("%d 个域名应当拒绝", evoDomainMaxCount+1)
	}

	// nil 输入归一为空列表（不是 nil）：调用方用 nil 表示「这次不改」，
	// 所以「传了空数组」必须能表达「清空」。
	if out, err := normalizeEVODomains(nil); err != nil || out == nil || len(out) != 0 {
		t.Fatalf("空输入应归一为空列表，got %#v / %v", out, err)
	}

	// 重复项要去重，且去重后不占用「数量上限」的名额。
	dup := make([]string, 0, evoDomainMaxCount*2)
	for _, domain := range evoDomains(evoDomainMaxCount) {
		dup = append(dup, domain, strings.ToUpper(domain))
	}
	if out, err := normalizeEVODomains(dup); err != nil || len(out) != evoDomainMaxCount {
		t.Fatalf("重复项应去重后仍为 %d 个，got %d / %v", evoDomainMaxCount, len(out), err)
	}
}

// TestParseEVODomains 钉住读路径的「尽力解析」：
// 脏项只跳过、不报错，公开接口不能因为库里有两条手写错的行就 500。
func TestParseEVODomains(t *testing.T) {
	got := parseEVODomains("apex.gg, , BAD DOMAIN,*.ok.gg,apex.gg,_bad.com")
	want := []string{"apex.gg", "*.ok.gg"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("读路径应跳过脏项并去重：want %v, got %v", want, got)
	}

	// 空串 / 全脏：回空数组而不是 nil（JSON 里是 []，前端能直接遍历）。
	if out := parseEVODomains(""); out == nil || len(out) != 0 {
		t.Fatalf("空串应回空数组，got %#v", out)
	}
	if out := parseEVODomains(", ,"); out == nil || len(out) != 0 {
		t.Fatalf("全空段应回空数组，got %#v", out)
	}

	// 读路径也要尊重数量上限：库里被手工贴了 60 条，公开接口只回前 50 条。
	if out := parseEVODomains(strings.Join(evoDomains(evoDomainMaxCount+10), ",")); len(out) != evoDomainMaxCount {
		t.Fatalf("读路径应截到 %d 条，got %d", evoDomainMaxCount, len(out))
	}
}

// TestParseEVOLock 钉住锁定开关的解析口径：
// "true"/"TRUE"/"1" 为真，空串与脏值一律按 false，绝不让公开接口 500。
func TestParseEVOLock(t *testing.T) {
	cases := []struct {
		raw  string
		want bool
	}{
		{"true", true},
		{"TRUE", true},
		{"1", true},
		{"t", true},
		{" true ", true},
		{"false", false},
		{"0", false},
		{"", false},
		{" ", false},
		{"不锁", false},
	}
	for _, tc := range cases {
		if got := parseEVOLock(tc.raw); got != tc.want {
			t.Fatalf("parseEVOLock(%q) = %v，want %v", tc.raw, got, tc.want)
		}
	}
}

// TestSettingsFromRows 验证「设置行 → 公开投影」只透出白名单里的两个键。
func TestSettingsFromRows(t *testing.T) {
	out := settingsFromRows([]model.Setting{
		{Key: SettingEVODomains, Value: "apex.gg,*.evo.gg"},
		{Key: SettingEVOLock, Value: "TRUE"},
		// 设置表以后会放密钥：投影是白名单，这一类键绝不能出现在公开响应里。
		{Key: "smtp.password", Value: "leaked"},
	})
	want := PublicSettings{EVODomains: []string{"apex.gg", "*.evo.gg"}, EVOLock: true}
	if !reflect.DeepEqual(out, want) {
		t.Fatalf("投影结果不对：want %+v, got %+v", want, out)
	}

	// 一行都没有（首次部署）：空数组 + false，而不是 nil / 404。
	empty := settingsFromRows(nil)
	if empty.EVODomains == nil || len(empty.EVODomains) != 0 {
		t.Fatalf("缺键应回空数组，got %#v", empty.EVODomains)
	}
	if empty.EVOLock {
		t.Fatal("缺键时锁定应为 false")
	}
}

// TestUpdateSettingsGuards 钉住「空输入 → 权限 → 参数格式 → 数据库」的校验顺序。
//
// 两组字段的闸门不同：
//   - EVO 域名 / 锁定要 theme.manage（外观权限）；
//   - 自动备份 / 保留天数要 settings.manage（通用设置，maintainer 默认没有）。
//
// 403 必须发生在任何参数校验与查库之前：否则「有 settings.manage 就能改域名」
// 会把外观与通用设置重新绑回同一格；反过来，只有 theme.manage 的人也不能
// 靠一次「顺手带上 backupDaily」的 PATCH 打开自动备份。
func TestUpdateSettingsGuards(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: "u1", Role: model.RolePlayer}
	maintainer := &model.User{ID: "u3", Role: model.RoleMaintainer}
	admin := &model.User{ID: "u2", Role: model.RoleAdmin}

	// 普通玩家两组都没有：先回 403。
	_, err := svc.UpdateSettings(player, SettingsInput{EVOLock: boolPtr(true)})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("player 改 EVO 设置应回 403，got %d：%s", appErr.Status, appErr.Message)
	}
	if _, err := svc.UpdateSettings(player, SettingsInput{BackupDaily: boolPtr(true)}); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
			t.Fatalf("player 改备份设置应回 403，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("player 不该改自动备份")
	}

	// 维护员默认也没有 theme.manage：站点外观不该跟着日常维护能力一起放开。
	_, err = svc.UpdateSettings(maintainer, SettingsInput{EVODomains: []string{"apex.gg"}})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("maintainer 改 EVO 设置应回 403，got %d：%s", appErr.Status, appErr.Message)
	}
	// 维护员默认也没有 settings.manage：不能顺手打开「每天往卷里写整库快照」。
	keep := 7
	_, err = svc.UpdateSettings(maintainer, SettingsInput{BackupKeep: &keep})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
		t.Fatalf("maintainer 改备份设置应回 403，got %d：%s", appErr.Status, appErr.Message)
	}

	// 什么都没传：400，而不是「悄悄什么也没改」（前端漏字段时必须能发现）。
	// 空输入不知道该问 theme 还是 settings，所以先回 400。
	_, err = svc.UpdateSettings(admin, SettingsInput{})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
		t.Fatalf("空输入应回 400，got %d：%s", appErr.Status, appErr.Message)
	}

	// 域名格式 / 保留天数先于数据库可用性：参数问题是参数问题，
	// 不该因为没接库变成 503。
	_, err = svc.UpdateSettings(admin, SettingsInput{EVODomains: []string{"apex.gg/evil"}})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
		t.Fatalf("非法域名应回 400，got %d：%s", appErr.Status, appErr.Message)
	}
	for _, bad := range []int{0, -1, backupKeepMax + 1} {
		value := bad
		_, err = svc.UpdateSettings(admin, SettingsInput{BackupKeep: &value})
		if appErr := mustAppError(t, err); appErr.Status != http.StatusBadRequest {
			t.Fatalf("保留天数 %d 应回 400，got %d：%s", bad, appErr.Status, appErr.Message)
		}
	}

	// 合法参数 + 没接数据库：503（而不是 nil pointer panic）。
	_, err = svc.UpdateSettings(admin, SettingsInput{EVOLock: boolPtr(false)})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
	}
	_, err = svc.UpdateSettings(admin, SettingsInput{EVODomains: []string{"apex.gg"}})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
	}
	_, err = svc.UpdateSettings(admin, SettingsInput{BackupDaily: boolPtr(true), BackupKeep: &keep})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
	}
	_, err = svc.UpdateSettings(admin, SettingsInput{
		EVODomains: []string{"apex.gg"}, BackupDaily: boolPtr(true), BackupKeep: &keep,
	})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("两组一起 + 没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
	}

	// 未登录：401。
	_, err = svc.UpdateSettings(nil, SettingsInput{EVOLock: boolPtr(true)})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("未登录应回 401，got %d：%s", appErr.Status, appErr.Message)
	}
	_, err = svc.UpdateSettings(nil, SettingsInput{BackupDaily: boolPtr(true)})
	if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
		t.Fatalf("未登录改备份应回 401，got %d：%s", appErr.Status, appErr.Message)
	}
}

// TestAdminSettingsFromRows 钉住后台视图：公开块 + 自动备份默认值 / 解析。
//
// 三条契约：
//  1. 缺键回 {evoDomains: [], evoLock: false, backupDaily: false, backupKeep: 7}；
//  2. 脏 keep 走读路径的宽容解析（0 / 非数字 → 7，31 → 30）；
//  3. 公开投影（settingsFromRows）里没有任何备份字段。
func TestAdminSettingsFromRows(t *testing.T) {
	rows := []model.Setting{
		{Key: SettingEVODomains, Value: "apex.gg,*.evo.gg"},
		{Key: SettingEVOLock, Value: "TRUE"},
		{Key: SettingBackupDaily, Value: "1"},
		{Key: SettingBackupKeep, Value: " 14 "},
		// 设置表以后会放密钥：后台 / 公开投影都只认白名单。
		{Key: "smtp.password", Value: "leaked"},
	}
	view := adminSettingsFromRows(rows)
	if !reflect.DeepEqual(view.EVODomains, []string{"apex.gg", "*.evo.gg"}) || !view.EVOLock {
		t.Fatalf("EVO 投影不对：%+v", view.PublicSettings)
	}
	if !view.BackupDaily || view.BackupKeep != 14 {
		t.Fatalf("备份投影应为 true/14，got %+v", view)
	}

	// 首次部署：一行都没有时后台页也要能显示默认值，而不是 0 / 空。
	empty := adminSettingsFromRows(nil)
	if empty.EVODomains == nil || len(empty.EVODomains) != 0 || empty.EVOLock {
		t.Fatalf("缺键的 EVO 投影不对：%+v", empty.PublicSettings)
	}
	if empty.BackupDaily || empty.BackupKeep != backupKeepDefault {
		t.Fatalf("缺键的备份投影应为 false/%d，got %+v", backupKeepDefault, empty)
	}

	// 脏值走读路径：0 / 非数字 → 默认 7，31 → 截到 30。
	dirty := adminSettingsFromRows([]model.Setting{
		{Key: SettingBackupDaily, Value: "nope"},
		{Key: SettingBackupKeep, Value: "0"},
	})
	if dirty.BackupDaily || dirty.BackupKeep != backupKeepDefault {
		t.Fatalf("脏备份设置应回落 false/%d，got %+v", backupKeepDefault, dirty)
	}
	if got := adminSettingsFromRows([]model.Setting{
		{Key: SettingBackupKeep, Value: "31"},
	}).BackupKeep; got != backupKeepMax {
		t.Fatalf("31 天应截到 %d，got %d", backupKeepMax, got)
	}

	// 公开投影绝不能带备份字段：/api/public/settings 对匿名开放。
	payload, err := json.Marshal(settingsFromRows(rows))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(payload), "backup") || strings.Contains(string(payload), "smtp") {
		t.Fatalf("公开投影漏了后台键：%s", payload)
	}

	// 后台视图的 JSON 必须把嵌套的公开块摊平，并把备份两个键固定带上。
	payload, err = json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(payload)
	for _, key := range []string{"evoDomains", "evoLock", "backupDaily", "backupKeep"} {
		if !strings.Contains(body, `"`+key+`"`) {
			t.Fatalf("后台视图缺键 %q：%s", key, body)
		}
	}
	if strings.Contains(body, "smtp") {
		t.Fatalf("后台视图漏了密钥：%s", body)
	}
}

// TestPublicSettingsWithoutDB 验证没接数据库时的读路径是 503 而不是 panic。
func TestPublicSettingsWithoutDB(t *testing.T) {
	svc := &Service{}
	if _, err := svc.PublicSettings(); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
			t.Fatalf("没接数据库应回 503，got %d：%s", appErr.Status, appErr.Message)
		}
	} else {
		t.Fatal("没接数据库不该返回成功")
	}
}

// TestAdminSettingsRequiresThemeManage 钉住后台设置读口的 theme.manage 闸门。
//
// 读口也是 theme.manage（不再是 staff）：这页同时展示域名 / 外观
// 与自动备份的当前值，能看「EVO 入口配了哪些域名」的人应当与能改它的人
// 同一批；maintainer 默认没有这一格，不能靠「staff 能进后台」顺带看到。
// 备份只读：能读到当前开关值，不等于能改（改要 settings.manage）。
func TestAdminSettingsRequiresThemeManage(t *testing.T) {
	svc := &Service{}

	if _, err := svc.AdminSettings(nil); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusUnauthorized {
			t.Fatalf("未登录应回 401，got %d", appErr.Status)
		}
	} else {
		t.Fatal("未登录不该读到后台设置")
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u1", Role: model.RolePlayer}); err != nil {
		if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
			t.Fatalf("普通玩家应回 403，got %d", appErr.Status)
		}
	} else {
		t.Fatal("普通玩家不该读到后台设置")
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u3", Role: model.RoleMaintainer}); err != nil {
		// maintainer 默认没有 theme.manage：读口也回 403（不是「staff 就放行」）。
		if appErr := mustAppError(t, err); appErr.Status != http.StatusForbidden {
			t.Fatalf("维护员应回 403，got %d", appErr.Status)
		}
	} else {
		t.Fatal("维护员不该读到后台的域名 / 外观设置")
	}

	if _, err := svc.AdminSettings(&model.User{ID: "u2", Role: model.RoleAdmin}); err != nil {
		// theme.manage 通过之后才会碰数据库：没接库就是 503。
		if appErr := mustAppError(t, err); appErr.Status != http.StatusServiceUnavailable {
			t.Fatalf("通过 theme.manage 后应回 503（没接库），got %d", appErr.Status)
		}
	} else {
		t.Fatal("没接数据库不该返回成功")
	}
}

package service

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

// 备份 / 恢复同样只测纯逻辑：哈希剥离、表名白名单、缺 id、表内重复跳过、
// 模式与版本校验都不需要数据库 —— 这样「哪些备份会被拒绝」可以几毫秒跑完，
// 也不必在 CI 里为这两条入口起一个 Postgres。
//
// 真正落库的那一段（restoreStep 的「已存在则跳过 + 批量插入」）需要事务与外键，
// 按本仓库的单测约定不在这里伪造：它的正确性由「所有校验都在 decode 阶段完成」
// 这一结构保证 —— 能走到事务里的数据，形状必然已经合法。

// TestBackupExportOmitsPasswordHash 锁死「备份不携带可登录凭据」。
//
// 这是本文件最重要的一条：备份会被下载、转发、放进工单附件。
// 它一旦带上 password_hash（哪怕是 bcrypt 串），拿到文件的人就能离线爆破；
// 而恢复端也会把「备份里的哈希」当成真密码写回去，等于把泄露面又扩大一倍。
func TestBackupExportOmitsPasswordHash(t *testing.T) {
	user := model.User{
		ID:           uuid.NewString(),
		Username:     "ace_pro",
		Email:        "ace@example.com",
		PasswordHash: "$2a$10$abcdefghijklmnopqrstuv",
		Role:         model.RolePlayer,
	}
	payload, err := json.Marshal(BackupExport{
		Version:    backupVersion,
		ExportedAt: time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC),
		Tables:     BackupTables{Users: []model.User{user}},
	})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(payload)
	if strings.Contains(body, "passwordHash") || strings.Contains(body, "password_hash") {
		t.Fatalf("备份不该出现密码字段：%s", body)
	}
	if strings.Contains(body, user.PasswordHash) {
		t.Fatalf("备份不该出现密码哈希本身：%s", body)
	}
	// 用户本身仍然要导出：只剩一个空 users 数组的备份是没用的。
	if !strings.Contains(body, `"username":"ace_pro"`) || !strings.Contains(body, `"email":"ace@example.com"`) {
		t.Fatalf("用户的基本字段必须导出：%s", body)
	}

	// 反向也一样：即使有人在备份里手写一个 passwordHash，解码也读不进来
	// （model.User 的 json tag 是 "-"），恢复端只认自己生成的随机密码。
	var parsed BackupTables
	if err := json.Unmarshal([]byte(`{"users":[{"id":"`+user.ID+
		`","username":"ace_pro","passwordHash":"$2a$10$injected"}]}`), &parsed); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(parsed.Users) != 1 {
		t.Fatalf("应解析出 1 个用户，got %d", len(parsed.Users))
	}
	if parsed.Users[0].PasswordHash != "" {
		t.Fatalf("备份里的 passwordHash 必须被忽略，got %q", parsed.Users[0].PasswordHash)
	}
}

// TestBackupFilename 锁死导出文件名：只由时间拼装、可直接进 Content-Disposition。
func TestBackupFilename(t *testing.T) {
	exportedAt := time.Date(2026, 12, 12, 20, 6, 14, 0, time.FixedZone("CST", 8*3600))
	if got := BackupFilename(exportedAt); got != "apexnexus-backup-20261212-120614.json" {
		t.Fatalf("导出文件名不对：%q", got)
	}
}

// TestNormalizeRestoreMode 锁死恢复模式：只认 merge，空串按 merge 处理。
func TestNormalizeRestoreMode(t *testing.T) {
	for _, raw := range []string{"", "  ", "merge", " MERGE "} {
		got, err := normalizeRestoreMode(raw)
		if err != nil {
			t.Fatalf("normalizeRestoreMode(%q) 不该报错：%v", raw, err)
		}
		if got != "merge" {
			t.Fatalf("normalizeRestoreMode(%q) = %q，want merge", raw, got)
		}
	}
	// replace 必须 400：静默当成 merge 会让运营以为覆盖动作生效了，
	// 而线上数据其实一条都没被改。
	for _, raw := range []string{"replace", "overwrite", "append"} {
		if _, err := normalizeRestoreMode(raw); err == nil {
			t.Fatalf("normalizeRestoreMode(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// restoreEnvelope 造一份恢复用的 JSON：tables 只放测试需要的那几张表。
func restoreEnvelope(t *testing.T, version string, tables map[string]any) []byte {
	t.Helper()
	payload, err := json.Marshal(map[string]any{
		"version":    version,
		"exportedAt": "2026-12-12T12:00:00Z",
		"tables":     tables,
	})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return payload
}

// TestDecodeBackupTablesWhitelist 锁死表名白名单与「部分表」的语义。
func TestDecodeBackupTablesWhitelist(t *testing.T) {
	// 白名单之外的表（包括本该出现在别处的 penalties / audit_logs）一律 400：
	// 静默忽略会让「恢复成功」的提示与真实结果不一致。
	for _, key := range []string{"penalties", "audit_logs", "feebacks", "Users", "user"} {
		raw := restoreEnvelope(t, backupVersion, map[string]any{key: []any{}})
		var envelope backupEnvelope
		if err := json.Unmarshal(raw, &envelope); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if _, err := decodeBackupTables(envelope.Tables); err == nil {
			t.Fatalf("未知表 %q 应该 400", key)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
			if !strings.Contains(err.Error(), key) {
				t.Fatalf("错误文案要带上运营传的表名 %q：%q", key, err.Error())
			}
		}
	}

	// 没有 tables（或 tables 是空对象）：400，而不是「成功恢复 0 条」。
	for _, raw := range [][]byte{
		restoreEnvelope(t, backupVersion, map[string]any{}),
		[]byte(`{"version":"1"}`),
	} {
		var envelope backupEnvelope
		if err := json.Unmarshal(raw, &envelope); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if _, err := decodeBackupTables(envelope.Tables); err == nil {
			t.Fatal("空 tables 应该 400")
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}

	// 只恢复部分表是合法的：缺省的表按空数组处理（允许按赛事裁剪备份）。
	teamID := uuid.NewString()
	raw := restoreEnvelope(t, backupVersion, map[string]any{
		"teams": []map[string]any{{"id": teamID, "name": "Ghost", "tag": "GHO"}},
	})
	var envelope backupEnvelope
	if err := json.Unmarshal(raw, &envelope); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	plan, err := decodeBackupTables(envelope.Tables)
	if err != nil {
		t.Fatalf("部分表不该报错：%v", err)
	}
	if len(plan.Teams.items) != 1 || plan.Teams.items[0].ID != teamID {
		t.Fatalf("战队没解出来：%+v", plan.Teams)
	}
	if len(plan.Users.items) != 0 || len(plan.Tournaments.items) != 0 {
		t.Fatal("缺省的表应为空，而不是被别的表填上")
	}

	// 表必须是数组：一个对象（比如原本是导出的 {version, exportedAt} 整包）
	// 说明调用方把 data 传错了层级，要 400 而不是「解出 0 条就成功」。
	bad := restoreEnvelope(t, backupVersion, map[string]any{"users": map[string]any{"id": "x"}})
	var badEnvelope backupEnvelope
	if err := json.Unmarshal(bad, &badEnvelope); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, err := decodeBackupTables(badEnvelope.Tables); err == nil {
		t.Fatal("非数组的表应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestDecodeBackupTablesIDs 是「缺 id / id 非法 / 表内重复」的校验矩阵。
func TestDecodeBackupTablesIDs(t *testing.T) {
	id := uuid.NewString()

	decode := func(t *testing.T, users []map[string]any) (restorePlan, error) {
		t.Helper()
		raw := restoreEnvelope(t, backupVersion, map[string]any{"users": users})
		var envelope backupEnvelope
		if err := json.Unmarshal(raw, &envelope); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		plan, err := decodeBackupTables(envelope.Tables)
		if plan == nil {
			return restorePlan{}, err
		}
		return *plan, err
	}

	// 缺 id：400 且带上表名与第几条，运营才知道去改哪一行。
	for _, missing := range []map[string]any{
		{"username": "no-id"},
		{"id": "", "username": "blank-id"},
		{"id": "   ", "username": "space-id"},
	} {
		if _, err := decode(t, []map[string]any{missing}); err == nil {
			t.Fatalf("缺 id 应该 400：%+v", missing)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
			if !strings.Contains(err.Error(), "用户") || !strings.Contains(err.Error(), "第 1 条") {
				t.Fatalf("错误文案要指出表名与行号：%q", err.Error())
			}
		}
	}

	// id 不是 uuid：必须在写入之前就 400（否则 Postgres 会以 22P02 顶回来，
	// 整份事务回滚，运营只看到一句看不懂的 SQL 报错）。
	if _, err := decode(t, []map[string]any{{"id": "abc"}}); err == nil {
		t.Fatal("非法 id 应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "UUID") {
			t.Fatalf("错误文案要说明 id 不是 UUID：%q", err.Error())
		}
	}

	// 表内同一个 id 出现两次：只留第一条，其余计入 duplicated（按「已存在」跳过）。
	// 继续插会撞主键并让整份回滚，而恢复的语义是「尽量补齐缺失」。
	plan, err := decode(t, []map[string]any{
		{"id": id, "username": "first"},
		{"id": id, "username": "second"},
		{"id": uuid.NewString(), "username": "third"},
	})
	if err != nil {
		t.Fatalf("重复 id 不该让整份失败：%v", err)
	}
	if len(plan.Users.items) != 2 {
		t.Fatalf("重复 id 应只留第一条，got %d 条", len(plan.Users.items))
	}
	if plan.Users.items[0].Username != "first" {
		t.Fatalf("应保留先出现的那一条，got %q", plan.Users.items[0].Username)
	}
	if plan.Users.duplicated != 1 {
		t.Fatalf("重复条数应为 1，got %d", plan.Users.duplicated)
	}

	// 顺序必须保持：恢复是逐条插入，前端回包的计数也按表顺序展示。
	if plan.Users.items[1].Username != "third" {
		t.Fatalf("顺序应保持，got %q", plan.Users.items[1].Username)
	}
}

// TestRestoreBackupGuards 锁死恢复的整批级拒绝路径（这些都在事务之前返回，不碰数据库）。
func TestRestoreBackupGuards(t *testing.T) {
	svc := &Service{}
	super := &model.User{ID: "root-1", Role: model.RoleAdmin}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	valid := restoreEnvelope(t, backupVersion, map[string]any{
		"users": []map[string]any{{"id": uuid.NewString(), "username": "ace_pro"}},
	})

	cases := []struct {
		name   string
		actor  *model.User
		mode   string
		data   []byte
		status int
	}{
		{"未登录", nil, "merge", valid, http.StatusUnauthorized},
		{"普通玩家", player, "merge", valid, http.StatusForbidden},
		// 恢复会新建账号与赛事，属于「能改结构」的运维动作：maintainer 也不够。
		{"维护员", staff, "merge", valid, http.StatusForbidden},
		{"覆盖模式", super, "replace", valid, http.StatusBadRequest},
		{"缺少备份数据", super, "merge", nil, http.StatusBadRequest},
		{"不是 JSON", super, "merge", []byte("{"), http.StatusBadRequest},
		{"版本不对", super, "merge", restoreEnvelope(t, "2", map[string]any{"users": []any{}}), http.StatusBadRequest},
		{"未知表", super, "merge", restoreEnvelope(t, backupVersion, map[string]any{"penalties": []any{}}),
			http.StatusBadRequest},
		{"缺 id", super, "merge", restoreEnvelope(t, backupVersion,
			map[string]any{"users": []map[string]any{{"username": "no-id"}}}), http.StatusBadRequest},
	}
	for _, tc := range cases {
		if _, err := svc.RestoreBackup(tc.actor, tc.mode, tc.data); err == nil {
			t.Fatalf("%s：应该被拒绝", tc.name)
		} else {
			assertAppErrorStatus(t, err, tc.status)
		}
	}

	// 20 MB 上限：多一个字节就 413（体积校验必须发生在解析与事务之前）。
	if _, err := svc.RestoreBackup(super, "merge", make([]byte, MaxRestoreJSONBytes+1)); err == nil {
		t.Fatal("超过 20 MB 应该 413")
	} else {
		assertAppErrorStatus(t, err, http.StatusRequestEntityTooLarge)
	}
	if MaxRestoreJSONBytes != 20<<20 {
		t.Fatalf("恢复上限必须与契约一致（20 MB），got %d", MaxRestoreJSONBytes)
	}
}

// TestPrepareRestoreUsers 锁死「恢复用户的密码是重新生成的」。
func TestPrepareRestoreUsers(t *testing.T) {
	items := []model.User{
		{ID: uuid.NewString(), Username: "a", PasswordHash: "$2a$10$old-hash-a"},
		{ID: uuid.NewString(), Username: "b", PasswordHash: ""},
	}
	out, err := prepareRestoreUsers(items)
	if err != nil {
		t.Fatalf("生成密码失败：%v", err)
	}
	if len(out) != 2 {
		t.Fatalf("条数不该变：got %d", len(out))
	}
	// 原切片不能被改写：调用方可能还在用 plan 里的旧值做日志。
	if items[0].PasswordHash != "$2a$10$old-hash-a" {
		t.Fatal("prepareRestoreUsers 不该改写入参切片")
	}

	for i := range out {
		if out[i].PasswordHash == "" {
			t.Fatalf("第 %d 个用户没有生成哈希", i)
		}
		if out[i].PasswordHash == items[i].PasswordHash {
			t.Fatalf("第 %d 个用户的哈希不该被沿用", i)
		}
		cost, err := bcrypt.Cost([]byte(out[i].PasswordHash))
		if err != nil {
			t.Fatalf("第 %d 个用户的哈希不合法：%v", i, err)
		}
		// 用 MinCost 的原因：随机密码本身不可枚举，恢复上万个用户不该跑成十几分钟。
		if cost != bcrypt.MinCost {
			t.Fatalf("第 %d 个用户的哈希 cost 应为 MinCost，got %d", i, cost)
		}
	}
	// 每个用户拿到的随机密码都不同：两条相同的哈希会让「一个泄露 = 全部沦陷」。
	if out[0].PasswordHash == out[1].PasswordHash {
		t.Fatal("不同用户不该拿到同一份哈希")
	}
	// 用户名等其它字段必须原样保留（恢复是补齐记录，不是重建记录）。
	if out[0].Username != "a" || out[1].Username != "b" {
		t.Fatalf("其它字段被改动了：%+v", out)
	}

	// 空入参不报错、不造记录。
	if got, err := prepareRestoreUsers(nil); err != nil || len(got) != 0 {
		t.Fatalf("空入参应原样返回：%v %d", err, len(got))
	}
}

// TestNewRestoreResult 锁死回包形状：九张表都在，缺省的键回 0 而不是消失。
func TestNewRestoreResult(t *testing.T) {
	result := newRestoreResult()
	if len(result.Inserted) != len(backupTableKeys) || len(result.Skipped) != len(backupTableKeys) {
		t.Fatalf("inserted/skipped 应各有 %d 个键，got %d/%d",
			len(backupTableKeys), len(result.Inserted), len(result.Skipped))
	}
	for _, key := range backupTableKeys {
		if _, ok := result.Inserted[key]; !ok {
			t.Fatalf("inserted 缺键 %q", key)
		}
		if _, ok := result.Skipped[key]; !ok {
			t.Fatalf("skipped 缺键 %q", key)
		}
	}
	if result.Note != "" {
		t.Fatalf("没有恢复用户时不该提示重置密码，got %q", result.Note)
	}

	// JSON 里必须稳定出现九张表的键（前端按固定表格渲染，缺键会让那一格变空白）。
	payload, err := json.Marshal(result)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, key := range backupTableKeys {
		if !strings.Contains(string(payload), `"`+key+`"`) {
			t.Fatalf("回包缺表 %q：%s", key, payload)
		}
	}
}

// TestExportBackupGuards 锁死导出的权限闸门（不碰数据库）。
//
// 导出与恢复的鉴权级别故意不同：导出是只读快照（staff），
// 恢复会新建账号与赛事（超管，见 TestRestoreBackupGuards）。
func TestExportBackupGuards(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}
	if _, err := svc.ExportBackup(nil); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.ExportBackup(player); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
}

// TestRestoreBackupUnwrapsEnvelope 锁死「整包 {data: ...} 也能恢复」这条兼容。
//
// 前端如果用会 unwrap 的 api helper 下载备份，拿到的是 {data: {version, tables}}；
// 运营把它原样贴回恢复接口时，必须能剥出一层 —— 否则文件是对的、界面却只回
// 一句「备份数据里没有 tables」，最后只能让人重导一次。
func TestRestoreBackupUnwrapsEnvelope(t *testing.T) {
	userID := uuid.NewString()
	wrapped := []byte(`{"data":{"version":"1","tables":{"users":[{"id":"` + userID +
		`","username":"ace"}]}}}`)
	envelope, ok := unwrapBackupEnvelope(wrapped)
	if !ok {
		t.Fatal("整包 {data: ...} 应该被剥开")
	}
	if envelope.Version != backupVersion {
		t.Fatalf("剥出来的版本不对：%q", envelope.Version)
	}
	if _, exists := envelope.Tables[backupTableUsers]; !exists {
		t.Fatalf("剥出来的 users 表丢了：%+v", envelope.Tables)
	}

	// 已经是一个正常的备份对象时不能被误剥：剥错了会让「tables 里的 users
	// 变成外层 data」，整份恢复直接失败。
	plain := restoreEnvelope(t, backupVersion, map[string]any{
		"users": []map[string]any{{"id": userID, "username": "ace"}},
	})
	if _, ok := unwrapBackupEnvelope(plain); ok {
		t.Fatal("正常备份对象不该被剥开")
	}
}

// TestNormalizeRestorePayload 锁死三种导入形态：导出文件 / 整包响应 / 手写平铺快照。
//
// 前端导入框三种都放行；后端只认一种就会变成「前端接受、后端 400」，
// 运营只会以为文件坏了，而重新导出一遍也一样过不去。
func TestNormalizeRestorePayload(t *testing.T) {
	userID := uuid.NewString()
	backup := `{"version":"1","exportedAt":"2026-12-12T12:00:00Z","tables":{"users":[{"id":"` +
		userID + `","username":"ace"}]}}`

	// 形态 1：GET /api/admin/backup 的原样输出。
	envelope, err := normalizeRestorePayload([]byte(backup))
	if err != nil {
		t.Fatalf("导出文件应被接受：%v", err)
	}
	if envelope.Version != backupVersion || len(envelope.Tables) != 1 {
		t.Fatalf("形态 1 解错了：%+v", envelope)
	}

	// 形态 2：被包了一层的整包响应（下载用了会 unwrap 的 api helper）。
	envelope, err = normalizeRestorePayload([]byte(`{"data":` + backup + `}`))
	if err != nil {
		t.Fatalf("整包响应应被接受：%v", err)
	}
	if _, exists := envelope.Tables[backupTableUsers]; !exists {
		t.Fatalf("形态 2 没剥出 users：%+v", envelope.Tables)
	}

	// 形态 3：手写的平铺快照（省掉 version/tables 两层壳）。
	envelope, err = normalizeRestorePayload([]byte(
		`{"version":"1","users":[{"id":"` + userID + `","username":"ace"}],"teams":[]}`))
	if err != nil {
		t.Fatalf("平铺快照应被接受：%v", err)
	}
	if envelope.Version != backupVersion || len(envelope.Tables) != 2 {
		t.Fatalf("形态 3 解错了：%+v", envelope)
	}

	// 平铺形态里的未知键仍然是「未知表」：拼错的表名不能被当成噪声忽略，
	// 否则那张表一条都没恢复，界面却提示成功。
	if _, err := normalizeRestorePayload([]byte(`{"feebacks":[]}`)); err == nil {
		t.Fatal("平铺形态里的未知表应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "feebacks") {
			t.Fatalf("错误文案要带上运营传的表名：%q", err.Error())
		}
	}

	// 既没有 tables、也不是任何一张表：仍然是「没有 tables」，而不是静默成功。
	if _, err := normalizeRestorePayload([]byte(`{"version":"1"}`)); err == nil {
		t.Fatal("空备份应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "tables") {
			t.Fatalf("错误文案要指出缺少 tables：%q", err.Error())
		}
	}
}

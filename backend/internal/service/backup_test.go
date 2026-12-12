package service

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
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

// TestNormalizeBackupFilter 锁死备份筛选的互斥优先级与 RFC3339 口径。
//
// 这条判错的两个线上后果：tournamentId 与 from/to 同时传时报 400，
// 运营只会看到「参数冲突」而不知道该发哪个；而把没有时区的
// 「2026-12-12T10:00:00」按服务器时区解释，导出的增量会整体偏 8 小时。
func TestNormalizeBackupFilter(t *testing.T) {
	// 不带参数：三个字段都空，服务层走整库导出。
	filter, err := normalizeBackupFilter(BackupFilter{})
	if err != nil {
		t.Fatalf("空筛选不该报错：%v", err)
	}
	if filter.TournamentID != "" || filter.From != nil || filter.To != nil {
		t.Fatalf("空筛选应原样为空：%+v", filter)
	}
	if !(BackupFilter{}).Empty() {
		t.Fatal("空筛选应被判成 Empty")
	}
	if !(BackupFilter{TournamentID: "  ", From: " ", To: "\t"}).Empty() {
		t.Fatal("全空白的筛选也应被判成 Empty")
	}
	if (BackupFilter{TournamentID: " t-1 "}).Empty() {
		t.Fatal("带 tournamentId 的筛选不该被判成 Empty")
	}

	// tournamentId 优先：同时带 from/to（甚至非法的 from）也直接忽略时间窗。
	filter, err = normalizeBackupFilter(BackupFilter{
		TournamentID: " t-1 ",
		From:         "not-a-time",
		To:           "also-bad",
	})
	if err != nil {
		t.Fatalf("tournamentId 优先时不该校验时间：%v", err)
	}
	if filter.TournamentID != "t-1" || filter.From != nil || filter.To != nil {
		t.Fatalf("tournamentId 应原样保留、时间窗应被忽略：%+v", filter)
	}

	// RFC3339 单侧 / 双侧：统一折算到 UTC（+08:00 的 20:00 就是 UTC 的 12:00）。
	filter, err = normalizeBackupFilter(BackupFilter{
		From: "2026-12-12T20:00:00+08:00",
		To:   "2026-12-13T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("合法的 RFC3339 不该报错：%v", err)
	}
	wantFrom := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	wantTo := time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC)
	if filter.From == nil || !filter.From.Equal(wantFrom) {
		t.Fatalf("from 应折算成 UTC 12:00，got %v", filter.From)
	}
	if filter.To == nil || !filter.To.Equal(wantTo) {
		t.Fatalf("to 应折算成 UTC 00:00，got %v", filter.To)
	}

	// 只给一侧是合法的（「某天之后 / 之前」）。
	if _, err := normalizeBackupFilter(BackupFilter{From: "2026-12-12T00:00:00Z"}); err != nil {
		t.Fatalf("只给 from 应该合法：%v", err)
	}
	if _, err := normalizeBackupFilter(BackupFilter{To: "2026-12-12T00:00:00Z"}); err != nil {
		t.Fatalf("只给 to 应该合法：%v", err)
	}

	// 非法 RFC3339 / 反向区间一律 400：静默按本地时区解释会让增量整体偏移。
	for _, raw := range []BackupFilter{
		{From: "2026-12-12"},                                       // 少了时间部分
		{From: "2026-12-12 10:00:00"},                              // 少了时区、也不是 T 分隔
		{To: "2026/12/12 10:00:00Z"},                               // 日期分隔符不对
		{From: "2026-12-13T00:00:00Z", To: "2026-12-12T00:00:00Z"}, // 反向
	} {
		if _, err := normalizeBackupFilter(raw); err == nil {
			t.Fatalf("非法筛选 %+v 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// TestPartialBackupExportJSON 锁死裁剪快照的形状：表数组在顶层、空表是 []。
//
// 这三条都是 e2e 与恢复端直接依赖的形状：
//  1. 顶层有 tournaments（不是 tables.tournaments）；
//  2. 不再包 tables 一层（平铺形态本身就在说明「这是裁剪快照」）；
//  3. 空表是 [] 而不是 null（前端按数组遍历）。
func TestPartialBackupExportJSON(t *testing.T) {
	tournamentID := uuid.NewString()
	out := &PartialBackupExport{
		Version:      backupVersion,
		ExportedAt:   time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC),
		BackupTables: newBackupTables(),
	}
	out.Tournaments = []model.Tournament{{ID: tournamentID, Title: "E2E ELO"}}
	payload, err := json.Marshal(out)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}

	var flat map[string]json.RawMessage
	if err := json.Unmarshal(payload, &flat); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, ok := flat["tables"]; ok {
		t.Fatalf("裁剪快照不该再包一层 tables：%s", payload)
	}
	var tournaments []model.Tournament
	if err := json.Unmarshal(flat["tournaments"], &tournaments); err != nil {
		t.Fatalf("tournaments 应是数组：%v", err)
	}
	if len(tournaments) != 1 || tournaments[0].ID != tournamentID {
		t.Fatalf("只该有 1 场赛事：%+v", tournaments)
	}
	for _, key := range backupTableKeys {
		if string(flat[key]) != "[]" && key != backupTableTournaments {
			t.Fatalf("空表 %q 应是 [] 而不是 null：%s", key, flat[key])
		}
	}

	// 恢复端必须能把这份平铺快照直接当成 data 读回来（下载 → 恢复不用再拆一层）。
	envelope, err := normalizeRestorePayload(payload)
	if err != nil {
		t.Fatalf("裁剪快照应能被恢复端接受：%v", err)
	}
	if _, ok := envelope.Tables[backupTableTournaments]; !ok {
		t.Fatalf("恢复端没读出 tournaments：%+v", envelope.Tables)
	}
}

// TestExportBackupFilteredGuards 锁死裁剪导出的权限闸门与参数校验（不碰数据库）。
func TestExportBackupFilteredGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}

	if _, err := svc.ExportBackupFiltered(nil, BackupFilter{}); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.ExportBackupFiltered(player, BackupFilter{}); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
	// 非法 RFC3339 在权限之后、查库之前就 400（不会带着坏参数去查库）。
	if _, err := svc.ExportBackupFiltered(staff, BackupFilter{From: "bad"}); err == nil {
		t.Fatal("非法 from 应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestBuildRestoreDiff 锁死「试运行」的差异计算（纯函数，不碰数据库）。
//
// 三个必须钉住的点：
//  1. missing / existing 与 id 是否已在库里一一对应；
//  2. 表内重复的 id 也算「会被跳过」，与 restoreStep 的 skipped 口径一致；
//  3. 样例 id 最多 restorePreviewSamples 条，不能把整份备份塞进预览。
func TestBuildRestoreDiff(t *testing.T) {
	existing := map[string]bool{"u-2": true, "u-9": true}
	items := []model.User{
		{ID: "u-1"}, {ID: "u-2"}, {ID: "u-3"}, {ID: "u-4"}, {ID: "u-5"}, {ID: "u-6"}, {ID: "u-7"},
	}
	batch := restoreBatch[model.User]{items: items, duplicated: 2}
	diff := buildRestoreDiff(backupTableUsers, batch, existing,
		func(u *model.User) string { return u.ID })

	if diff.Table != backupTableUsers {
		t.Fatalf("表名不对：%q", diff.Table)
	}
	// 7 条里 1 条已存在 → 6 条缺失；existing 还加上表内重复的 2 条。
	if diff.Missing != 6 || diff.Existing != 3 {
		t.Fatalf("missing/existing 不对：%+v", diff)
	}
	if len(diff.MissingIDs) != restorePreviewSamples {
		t.Fatalf("缺失样例应封顶 %d 条，got %d", restorePreviewSamples, len(diff.MissingIDs))
	}
	if diff.MissingIDs[0] != "u-1" {
		t.Fatalf("缺失样例应从第一条缺失开始，got %q", diff.MissingIDs[0])
	}
	if len(diff.ExistingIDs) != 1 || diff.ExistingIDs[0] != "u-2" {
		t.Fatalf("已存在样例应只有 u-2：%+v", diff.ExistingIDs)
	}

	// 空表：0/0，且不带样例（omitempty 会把它省略掉）。
	empty := buildRestoreDiff(backupTableNews, restoreBatch[model.NewsPost]{}, nil,
		func(p *model.NewsPost) string { return p.ID })
	if empty.Missing != 0 || empty.Existing != 0 || empty.MissingIDs != nil || empty.ExistingIDs != nil {
		t.Fatalf("空表差异应为零值：%+v", empty)
	}
}

// TestPreviewRestoreBackupGuards 锁死试运行的整批级拒绝路径（都在查库之前返回）。
//
// dryRun 与真恢复共用同一套校验：预览通过、真恢复 400 的错位比「没有预览」更糟。
func TestPreviewRestoreBackupGuards(t *testing.T) {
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
		// dryRun 也是恢复入口：预览整库同样要超管。
		{"维护员", staff, "merge", valid, http.StatusForbidden},
		{"覆盖模式", super, "replace", valid, http.StatusBadRequest},
		{"缺少备份数据", super, "merge", nil, http.StatusBadRequest},
		{"不是 JSON", super, "merge", []byte("{"), http.StatusBadRequest},
		{"版本不对", super, "merge", restoreEnvelope(t, "2", map[string]any{"users": []any{}}),
			http.StatusBadRequest},
		{"未知表", super, "merge", restoreEnvelope(t, backupVersion, map[string]any{"penalties": []any{}}),
			http.StatusBadRequest},
		{"缺 id", super, "merge", restoreEnvelope(t, backupVersion,
			map[string]any{"users": []map[string]any{{"username": "no-id"}}}), http.StatusBadRequest},
	}
	for _, tc := range cases {
		if _, err := svc.PreviewRestoreBackup(tc.actor, tc.mode, tc.data); err == nil {
			t.Fatalf("%s：应该被拒绝", tc.name)
		} else {
			assertAppErrorStatus(t, err, tc.status)
		}
	}

	// 20 MB 上限与真恢复共用：多一个字节就 413（且不生成随机密码、不查库）。
	if _, err := svc.PreviewRestoreBackup(super, "merge", make([]byte, MaxRestoreJSONBytes+1)); err == nil {
		t.Fatal("超过 20 MB 应该 413")
	} else {
		assertAppErrorStatus(t, err, http.StatusRequestEntityTooLarge)
	}
}

// TestParseBackupKeep 锁死保留天数的解析：缺省 / 脏值 / 非正数回 7，超过上限截到 30。
//
// "0" 故意不按「保留 0 天」解释：那会让 tick 把刚写下的备份也删掉，
// 运营想停掉清理应当写一个很大的 keep，而不是把天数归零。
func TestParseBackupKeep(t *testing.T) {
	cases := []struct {
		raw  string
		want int
	}{
		{"", backupKeepDefault},
		{"   ", backupKeepDefault},
		{"7", 7},
		{" 14 ", 14},
		{"0", backupKeepDefault},
		{"-3", backupKeepDefault},
		{"abc", backupKeepDefault},
		{"7d", backupKeepDefault},
		{"30", backupKeepMax},
		{"31", backupKeepMax},
		{"9999", backupKeepMax},
	}
	for _, tc := range cases {
		if got := parseBackupKeep(tc.raw); got != tc.want {
			t.Fatalf("parseBackupKeep(%q) = %d，want %d", tc.raw, got, tc.want)
		}
	}

	// 写路径严格：1-30 收下，0 / 31 一律 400（不静默截断）。
	for _, value := range []int{backupKeepMin, 7, backupKeepMax} {
		if got, err := normalizeBackupKeep(value); err != nil || got != value {
			t.Fatalf("normalizeBackupKeep(%d) = %d / %v，want %d", value, got, err, value)
		}
	}
	for _, value := range []int{0, -1, backupKeepMax + 1} {
		if _, err := normalizeBackupKeep(value); err == nil {
			t.Fatalf("normalizeBackupKeep(%d) 应该 400", value)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}

	// 开关默认关闭：空串 / 脏值不能把自动备份意外打开。
	for _, raw := range []string{"", " ", "false", "0", "nope"} {
		if parseBackupDaily(raw) {
			t.Fatalf("parseBackupDaily(%q) 应为 false", raw)
		}
	}
	for _, raw := range []string{"true", "TRUE", "1", "t"} {
		if !parseBackupDaily(raw) {
			t.Fatalf("parseBackupDaily(%q) 应为 true", raw)
		}
	}
}

// TestBackupDailyFilename 锁死自动备份文件名：UTC 日期 + YYYY-MM-DD.json。
//
// 用 UTC 而不是服务器本地时区：容器在 UTC、运营在 +08:00，
// 按本地日期命名会让同一份「今天」在两台机器上写成两个文件。
func TestBackupDailyFilename(t *testing.T) {
	cst := time.FixedZone("CST", 8*3600)
	if got := backupDailyFilename(time.Date(2026, 12, 12, 23, 30, 0, 0, cst)); got != "2026-12-12.json" {
		t.Fatalf("+08:00 的 12-12 23:30 应写成 2026-12-12.json，got %q", got)
	}
	if got := backupDailyFilename(time.Date(2026, 12, 13, 0, 30, 0, 0, cst)); got != "2026-12-12.json" {
		t.Fatalf("+08:00 的 12-13 00:30（UTC 仍是 12-12）应写成 2026-12-12.json，got %q", got)
	}
	if got := backupDailyFilename(time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)); got != "2026-01-05.json" {
		t.Fatalf("个位月 / 日必须补零：got %q", got)
	}
}

// TestBackupPruneCandidates 锁死清理窗口：今天 + 前 keep-1 天，差一天都不行。
//
// 三个必须钉住的边界：
//  1. keep=7、今天 12-12 → 保留 12-06，删除 12-05（off-by-one 的最典型位置）；
//  2. 未来日期与认不出的文件名一律保留（不删手工文件、不删别人的东西）；
//  3. keep=1 只保留今天；keep<=0 回落到默认 7（而不是删光）。
func TestBackupPruneCandidates(t *testing.T) {
	today := time.Date(2026, 12, 12, 15, 30, 0, 0, time.UTC)
	names := []string{
		"2026-12-12.json",
		"2026-12-06.json",
		"2026-12-05.json",
		"2026-12-01.json",
		"notes.txt",
		"2026-12-13.json",
		"backup-2025-01-01.json",
		"2026-12-05.json.bak",
		"2026-1-1.json",
	}
	got := backupPruneCandidates(names, 7, today)
	want := []string{"2026-12-05.json", "2026-12-01.json"}
	if len(got) != len(want) {
		t.Fatalf("应删除 %v，got %v", want, got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("应删除 %v，got %v", want, got)
		}
	}

	// keep=1：只保留今天，昨天必须删。
	if got := backupPruneCandidates([]string{"2026-12-12.json", "2026-12-11.json"}, 1, today); len(got) != 1 ||
		got[0] != "2026-12-11.json" {
		t.Fatalf("keep=1 应只删昨天，got %v", got)
	}
	// keep<=0 回落到默认 7：12-06 仍在窗口里（不是「删光」）。
	if got := backupPruneCandidates([]string{"2026-12-06.json"}, 0, today); len(got) != 0 {
		t.Fatalf("keep<=0 应回落到默认 7，got %v", got)
	}
}

// TestAutoBackupRun 锁死自动备份的三条行为（不接 Postgres，用临时目录）。
//
//  1. 禁用时一个字节都不写、连目录都不创建；
//  2. 今天已有文件时不再导出（每小时一次 tick 不重复覆盖）；
//  3. 启用且今天没有时原子落盘、写审计、清理超期文件；
//  4. 导出失败时不留半截文件、不清理旧备份。
func TestAutoBackupRun(t *testing.T) {
	today := time.Date(2026, 12, 12, 15, 30, 0, 0, time.UTC)
	enabled := []model.Setting{
		{Key: SettingBackupDaily, Value: "true"},
		{Key: SettingBackupKeep, Value: "7"},
	}

	// 1. 禁用：export 不该被调用，目录不该被创建。
	disabledDir := filepath.Join(t.TempDir(), "backup")
	exportCalls := 0
	auditCalls := 0
	export := func() (*BackupExport, error) {
		exportCalls++
		return fakeAutoBackup(today), nil
	}
	audit := func(filename, detail string) {
		auditCalls++
		if filename == "" || detail == "" {
			t.Fatalf("审计文件名 / 详情不能为空：%q / %q", filename, detail)
		}
	}
	err := autoBackupRun([]model.Setting{{Key: SettingBackupDaily, Value: "false"}},
		disabledDir, today, export, audit)
	if err != nil {
		t.Fatalf("禁用时不该报错：%v", err)
	}
	if exportCalls != 0 || auditCalls != 0 {
		t.Fatalf("禁用时不该导出 / 写审计：export=%d audit=%d", exportCalls, auditCalls)
	}
	if _, statErr := os.Stat(disabledDir); !os.IsNotExist(statErr) {
		t.Fatalf("禁用时不该创建目录：%v", statErr)
	}

	// 2. 启用但今天已有文件：不再导出、不再审计。
	existingDir := t.TempDir()
	todayFile := filepath.Join(existingDir, backupDailyFilename(today))
	if err := os.WriteFile(todayFile, []byte("already"), 0o644); err != nil {
		t.Fatalf("准备已有备份失败：%v", err)
	}
	exportCalls, auditCalls = 0, 0
	if err := autoBackupRun(enabled, existingDir, today, export, audit); err != nil {
		t.Fatalf("已有今日备份时不该报错：%v", err)
	}
	if exportCalls != 0 || auditCalls != 0 {
		t.Fatalf("已有今日备份时不该重复导出 / 审计：export=%d audit=%d", exportCalls, auditCalls)
	}
	if body, err := os.ReadFile(todayFile); err != nil || string(body) != "already" {
		t.Fatalf("已有备份不该被覆盖：%q / %v", body, err)
	}

	// 3. 启用且今天没有：原子落盘 + 审计 + 清理超期（12-06 保留、12-01 删除）。
	dir := t.TempDir()
	for _, name := range []string{"2026-12-01.json", "2026-12-06.json", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("old"), 0o644); err != nil {
			t.Fatalf("准备旧文件失败：%v", err)
		}
	}
	exportCalls, auditCalls = 0, 0
	var auditedFilename, auditedDetail string
	audit = func(filename, detail string) {
		auditCalls++
		auditedFilename, auditedDetail = filename, detail
	}
	if err := autoBackupRun(enabled, dir, today, export, audit); err != nil {
		t.Fatalf("自动备份失败：%v", err)
	}
	if exportCalls != 1 || auditCalls != 1 {
		t.Fatalf("应导出 / 审计各一次：export=%d audit=%d", exportCalls, auditCalls)
	}
	if auditedFilename != backupDailyFilename(today) {
		t.Fatalf("审计文件名应为今日文件，got %q", auditedFilename)
	}
	if !strings.Contains(auditedDetail, "保留 7 天") || !strings.Contains(auditedDetail, "共 1 条") {
		t.Fatalf("审计详情应带保留天数与条数：%q", auditedDetail)
	}
	body, err := os.ReadFile(todayFileFor(dir, today))
	if err != nil {
		t.Fatalf("今日备份没写成：%v", err)
	}
	var backup BackupExport
	if err := json.Unmarshal(body, &backup); err != nil {
		t.Fatalf("今日备份不是合法 JSON：%v", err)
	}
	if backup.Version != backupVersion || len(backup.Tables.Users) != 1 {
		t.Fatalf("今日备份内容不对：%+v", backup)
	}
	// 旧文件按窗口清理：12-01 删除、12-06 保留、手工 notes.txt 保留。
	if _, statErr := os.Stat(filepath.Join(dir, "2026-12-01.json")); !os.IsNotExist(statErr) {
		t.Fatal("超过 keep 天的备份应被删除")
	}
	for _, name := range []string{"2026-12-06.json", "notes.txt"} {
		if _, statErr := os.Stat(filepath.Join(dir, name)); statErr != nil {
			t.Fatalf("%s 不该被删除：%v", name, statErr)
		}
	}
	// 临时文件不该残留。
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("读目录失败：%v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".backup-") {
			t.Fatalf("临时文件不该残留：%s", entry.Name())
		}
	}

	// 4. 导出失败：不留今天的半截文件、不清理旧备份、不写审计。
	failDir := t.TempDir()
	oldName := "2026-12-01.json"
	if err := os.WriteFile(filepath.Join(failDir, oldName), []byte("old"), 0o644); err != nil {
		t.Fatalf("准备旧文件失败：%v", err)
	}
	auditCalls = 0
	failExport := func() (*BackupExport, error) {
		return nil, assertExportFailure{}
	}
	err = autoBackupRun(enabled, failDir, today, failExport, audit)
	if err == nil {
		t.Fatal("导出失败应该返回 error（由 tick 记日志）")
	}
	if auditCalls != 0 {
		t.Fatalf("导出失败不该写审计，got %d", auditCalls)
	}
	if _, statErr := os.Stat(filepath.Join(failDir, backupDailyFilename(today))); !os.IsNotExist(statErr) {
		t.Fatal("导出失败不该留下今天的文件")
	}
	if _, statErr := os.Stat(filepath.Join(failDir, oldName)); statErr != nil {
		t.Fatalf("导出失败时旧备份不该被清理：%v", statErr)
	}
}

// fakeAutoBackup 造一份最小的导出快照（一张 users 表 + 其余空表）。
func fakeAutoBackup(now time.Time) *BackupExport {
	tables := newBackupTables()
	tables.Users = []model.User{{ID: uuid.NewString(), Username: "auto_backup"}}
	return &BackupExport{Version: backupVersion, ExportedAt: now, Tables: tables}
}

// todayFileFor 拼出「今天」的备份路径（测试内复用同一套命名规则）。
func todayFileFor(dir string, now time.Time) string {
	return filepath.Join(dir, backupDailyFilename(now))
}

// assertExportFailure 是一个哨兵 error，用来确认「导出失败」被原样带出。
type assertExportFailure struct{}

func (assertExportFailure) Error() string { return "export failed" }

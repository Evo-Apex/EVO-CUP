package service

import (
	"net/http"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

// 这一组用例只覆盖改密的纯逻辑：当前密码比对、新密码边界、与旧密码相同，
// 以及「后台改密的权限闸门」。
//
// 需要 Postgres 的那一段（真正 UPDATE password_hash）不在这里伪造：
// 校验与落库被拆成 preparePasswordChange / ChangePassword 两半，
// 就是为了让「哪些输入会被拒绝」能在这里几毫秒跑完；
// 只要测试能证明「校验全部发生在碰数据库之前」，落库那一句就只剩一句 UPDATE。

// TestChangePasswordMatrix 钉住自助改密的整个错误矩阵与成功路径。
//
// 三种错误码的选择都写在服务层注释里，这里只钉住「改错密码不会把人踢下线」
// 这件事：全部 400，不是 401。
func TestChangePasswordMatrix(t *testing.T) {
	const oldPassword = "apex-2026"
	oldHash, err := bcrypt.GenerateFromPassword([]byte(oldPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("准备旧哈希失败：%v", err)
	}
	user := &model.User{
		ID:           uuid.NewString(),
		Username:     "ace",
		PasswordHash: string(oldHash),
	}

	cases := []struct {
		name    string
		user    *model.User
		current string
		next    string
		status  int
		message string
	}{
		{"未登录", nil, oldPassword, "apex-2027", http.StatusUnauthorized, "请先登录"},
		{"当前密码错误", user, "apex-1111", "apex-2027", http.StatusBadRequest, "当前密码不正确"},
		{"当前密码为空", user, "", "apex-2027", http.StatusBadRequest, "请输入当前密码与新密码"},
		{"新密码为空", user, oldPassword, "", http.StatusBadRequest, "请输入当前密码与新密码"},
		{"新密码太短", user, oldPassword, "short12", http.StatusBadRequest, "新密码至少 8 位"},
		{
			"新密码超过 bcrypt 上限",
			user, oldPassword, strings.Repeat("a", passwordMaxBytes+1),
			http.StatusBadRequest, "新密码过长",
		},
		{
			"新密码与旧密码相同",
			user, oldPassword, oldPassword,
			http.StatusBadRequest, "新密码不能与当前密码相同",
		},
	}
	for _, tc := range cases {
		hash, err := preparePasswordChange(tc.user, tc.current, tc.next)
		if err == nil {
			t.Fatalf("%s：应该被拒绝（拿到哈希 %q）", tc.name, hash)
		}
		assertAppErrorStatus(t, err, tc.status)
		if !strings.Contains(err.Error(), tc.message) {
			t.Fatalf("%s：错误文案应含 %q，got %q", tc.name, tc.message, err.Error())
		}
		if hash != "" {
			t.Fatalf("%s：被拒绝时不该返回哈希，got %q", tc.name, hash)
		}
	}

	// 成功：返回的哈希能用新密码打开，并且 cost 与注册（DefaultCost）一致。
	nextHash, err := preparePasswordChange(user, oldPassword, "apex-2027")
	if err != nil {
		t.Fatalf("合法改密不该报错：%v", err)
	}
	if bcrypt.CompareHashAndPassword([]byte(nextHash), []byte("apex-2027")) != nil {
		t.Fatal("新哈希打不开新密码")
	}
	cost, err := bcrypt.Cost([]byte(nextHash))
	if err != nil || cost != bcrypt.DefaultCost {
		t.Fatalf("新哈希 cost 应等于注册口径（DefaultCost=%d），got %d / %v",
			bcrypt.DefaultCost, cost, err)
	}
	// 不原地改写调用方手上的用户：写库是 ChangePassword 那一句的事。
	if user.PasswordHash != string(oldHash) {
		t.Fatal("preparePasswordChange 不该改写传入的用户")
	}
}

// TestChangePasswordNeedsDatabaseOnlyAfterValidation 钉住「校验先于落库」。
//
// nil DB 是一颗探针：如果哪条校验被挪到 UPDATE 之后，这里会 panic 而不是
// 返回 400/503 —— 让人一眼看出「参数错误居然先查了一次库」。
func TestChangePasswordNeedsDatabaseOnlyAfterValidation(t *testing.T) {
	const oldPassword = "apex-2026"
	oldHash, err := bcrypt.GenerateFromPassword([]byte(oldPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("准备旧哈希失败：%v", err)
	}
	user := &model.User{ID: uuid.NewString(), PasswordHash: string(oldHash)}
	svc := &Service{}

	// 错误密码：400（不碰数据库，不会因为 nil DB panic）。
	if err := svc.ChangePassword(user, "apex-1111", "apex-2027"); err == nil {
		t.Fatal("错误密码应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
	// 校验通过后才需要数据库：这里回 503「数据库不可用」，而不是 panic。
	if err := svc.ChangePassword(user, oldPassword, "apex-2027"); err == nil {
		t.Fatal("没有数据库时应该 503")
	} else {
		assertAppErrorStatus(t, err, http.StatusServiceUnavailable)
	}
}

// TestAdminSetPasswordGuards 钉住后台改密的权限闸门与校验顺序。
//
// 权限键是 users.password（不是 users.manage）：能改资料 ≠ 能接管账号。
// 默认矩阵里 admin / maintainer 有它，organizer / player 没有。
// 这一格还挂在 permissionAliases 上（users.manage 会展开它），
// 所以「本来只有批量用户管理」的维护员不会因为拆分而丢掉改密能力。
func TestAdminSetPasswordGuards(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}
	organizer := &model.User{ID: "o-1", Role: model.RoleOrganizer}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	super := &model.User{ID: "root-1", Role: model.RoleAdmin}
	target := uuid.NewString()

	// 未登录 → 401；普通玩家 / 主播 → 403（都在查库之前）。
	if err := svc.AdminSetPassword(nil, target, "apex-2027"); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	for _, actor := range []*model.User{player, organizer} {
		if err := svc.AdminSetPassword(actor, target, "apex-2027"); err == nil {
			t.Fatalf("角色 %s 应该 403", actor.Role)
		} else {
			assertAppErrorStatus(t, err, http.StatusForbidden)
		}
	}

	// 维护员有 users.password：密码太短时在查库之前就 400（证明闸门放行了）。
	if err := svc.AdminSetPassword(staff, target, "short"); err == nil {
		t.Fatal("太短的密码应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
		if !strings.Contains(err.Error(), "密码至少 8 位") {
			t.Fatalf("错误文案应说明长度：%q", err.Error())
		}
	}
	// 通过校验后才需要数据库：nil DB 回 503（admin / maintainer 都走到了这一步）。
	for _, actor := range []*model.User{staff, super} {
		if err := svc.AdminSetPassword(actor, target, "apex-2027"); err == nil {
			t.Fatalf("角色 %s 没有数据库时应该 503", actor.Role)
		} else {
			assertAppErrorStatus(t, err, http.StatusServiceUnavailable)
		}
	}

	// 审计动作名与通知类型是跨端契约（审计页按 action 精确筛、通知按 type 选图标）。
	if AuditActionUserPassword != "user.password" {
		t.Fatalf("审计动作名应为 user.password，got %q", AuditActionUserPassword)
	}
	if notifyPasswordReset != "password_reset" {
		t.Fatalf("通知类型应为 password_reset，got %q", notifyPasswordReset)
	}
}

package service

import (
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

func TestMetalMedalValidation(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: uuid.NewString(), Role: model.RolePlayer}
	admin := &model.User{ID: uuid.NewString(), Role: model.RoleAdmin}
	_, err := svc.AdminMetalMedals(player, "", "all", 25, 0)
	assertAppErrorStatus(t, err, http.StatusForbidden)
	assertAppErrorStatus(t, svc.AdjustMetalMedal(player, player.ID, MetalMedalAdjustment{Action: "grant"}), http.StatusForbidden)
	assertAppErrorStatus(t, svc.AdjustMetalMedal(admin, "invalid", MetalMedalAdjustment{Action: "grant"}), http.StatusBadRequest)
	assertAppErrorStatus(t, svc.AdjustMetalMedal(admin, player.ID, MetalMedalAdjustment{Action: "delete"}), http.StatusBadRequest)
	_, err = svc.PlayerMetalMedal("invalid")
	assertAppErrorStatus(t, err, http.StatusBadRequest)
	for _, action := range []string{"revoke-exemption", "restore-exemption"} {
		assertAppErrorStatus(t, (MetalMedalAdjustment{Action: action}).validate(), http.StatusBadRequest)
	}
	for _, action := range []string{"grant", "revoke"} {
		in := MetalMedalAdjustment{Action: action, Note: strings.Repeat("字", 120)}
		if err := in.validate(); err != nil {
			t.Fatal(err)
		}
		in.Note += "字"
		assertAppErrorStatus(t, in.validate(), http.StatusBadRequest)
	}
}

// 仅使用已迁移的本地测试库，所有用户、勋章和审计记录随外层事务回滚。
func TestMetalMedalPostgres(t *testing.T) {
	dsn := os.Getenv("ROSTER_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("未指定 ROSTER_TEST_DATABASE_URL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := database.Open(dsn)
	check(err)
	pool, err := db.DB()
	check(err)
	defer pool.Close()
	tx := db.Begin()
	check(tx.Error)
	defer func() { check(tx.Rollback().Error) }()
	svc := &Service{DB: tx}
	user := func(role model.Role) *model.User {
		id := uuid.NewString()
		u := &model.User{ID: id, Username: "medal-" + id[:10], Email: id + "@example.invalid", PasswordHash: "disabled", Role: role,
			EAID: "EA-" + id[:10], Nickname: "选手-" + id[:10], AvatarURL: "/avatar/" + id}
		check(tx.Create(u).Error)
		return u
	}
	admin, player := user(model.RoleAdmin), user(model.RolePlayer)
	act := func(action string) error {
		return svc.AdjustMetalMedal(admin, player.ID, MetalMedalAdjustment{Action: action, Note: "  资格核对  "})
	}
	list := func(q, status string, offset int) *MetalMedalList {
		t.Helper()
		out, err := svc.AdminMetalMedals(admin, q, status, 1, offset)
		check(err)
		return out
	}
	award := func() *MetalMedalAward {
		t.Helper()
		out, err := svc.PlayerMetalMedal(player.ID)
		check(err)
		return out
	}
	_, err = svc.AdminMetalMedals(admin, "", "invalid", 1, 0)
	assertAppErrorStatus(t, err, http.StatusBadRequest)
	assertAppErrorStatus(t, svc.AdjustMetalMedal(admin, uuid.NewString(), MetalMedalAdjustment{Action: "grant"}), http.StatusNotFound)
	assertAppErrorStatus(t, act("revoke"), http.StatusConflict)
	before := list(player.Username, "none", 0)
	if before.Total != 1 || len(before.Items) != 1 || before.Items[0].AwardedAt != nil || before.Items[0].Status != "none" || award() != nil {
		t.Fatalf("未授予时状态错误 %+v", before)
	}
	check(act("grant"))
	assertAppErrorStatus(t, act("grant"), http.StatusConflict)
	initial := award()
	if initial == nil || initial.Status != "exempt" || initial.AwardedAt.IsZero() {
		t.Fatalf("授予状态错误 %+v", initial)
	}
	got := list(strings.ToLower(player.EAID), "exempt", 0)
	if got.Total != 1 || len(got.Items) != 1 || got.Awarded != before.Awarded+1 {
		t.Fatalf("授予后统计错误 %+v", got)
	}
	item := got.Items[0]
	if item.ID != player.ID || item.EAID != player.EAID || item.Username != player.Username || item.AvatarURL != player.AvatarURL || item.Nickname != player.Nickname || item.Status != "exempt" || item.AwardedAt == nil || !item.AwardedAt.Equal(initial.AwardedAt) {
		t.Fatalf("选手资料错误 %+v", item)
	}
	page := list(player.Nickname, "all", 1)
	if page.Total != 1 || len(page.Items) != 0 || page.Awarded != got.Awarded {
		t.Fatalf("翻页后统计错误 %+v", page)
	}
	check(act("revoke"))
	assertAppErrorStatus(t, act("revoke"), http.StatusConflict)
	if award() != nil || list(player.Nickname, "exempt", 0).Total != 0 {
		t.Fatal("撤章后公开名片和持有者列表均不再显示勋章")
	}
	if got := list(player.Nickname, "none", 0); got.Total != 1 || got.Awarded != before.Awarded || len(got.Items) != 1 || got.Items[0].AwardedAt != nil {
		t.Fatalf("撤章后应显示未获章且无授予日期 %+v", got)
	}
	check(act("grant"))
	if reissued := award(); reissued == nil || reissued.Status != "exempt" || !reissued.AwardedAt.After(initial.AwardedAt) {
		t.Fatalf("重新颁发应更新授予时间 %+v", reissued)
	}
	var logs []model.AuditLog
	check(tx.Where("target_id = ?", player.ID).Find(&logs).Error)
	if len(logs) != 3 {
		t.Fatalf("仅成功动作留下审计，实际 %d 条", len(logs))
	}
	for _, log := range logs {
		if log.ActorID != admin.ID || !strings.HasPrefix(log.Action, "metal_medal.") || !strings.HasSuffix(log.Detail, " · 资格核对") {
			t.Fatalf("审计记录错误 %+v", log)
		}
	}
}

package service

import (
	"fmt"
	"net/http"
	"os"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

func TestTeamSupplementResubmission(t *testing.T) {
	for _, tc := range []struct {
		status   model.VerifyStatus
		note     string
		resubmit bool
	}{
		{model.VerifyNone, "", false}, {model.VerifyNone, "请补充队标", true},
		{model.VerifyRejected, "重填", true}, {model.VerifyApproved, "已核实", false},
	} {
		team := &model.Team{VerifyStatus: tc.status, VerifyNote: tc.note}
		columns, err := teamUpdateColumns(team, UpdateTeamInput{Description: teamStr("已更新")})
		if err != nil || (columns["verify_status"] == string(model.VerifyPending)) != tc.resubmit {
			t.Fatalf("unexpected status after edit: %+v, %v, %v", tc, columns, err)
		}
	}
}

func TestOperationsPostgres(t *testing.T) {
	url := os.Getenv("COMMUNITY_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("需要本地测试库")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := database.Open(url)
	check(err)
	pool, err := db.DB()
	check(err)
	defer pool.Close()
	tx := db.Begin()
	check(tx.Error)
	defer tx.Rollback()
	s := &Service{DB: tx}
	newUser := func(role model.Role) model.User {
		id := uuid.NewString()
		u := model.User{ID: id, Username: "ops-" + id[:10], Email: id + "@example.invalid", Role: role, PasswordHash: "disabled", VerifyStatus: model.VerifyPending}
		check(tx.Create(&u).Error)
		return u
	}
	admin, player, other := newUser(model.RoleAdmin), newUser(model.RolePlayer), newUser(model.RolePlayer)
	_, err = s.AdminOverstatAccounts(&player, player.ID)
	assertAppErrorStatus(t, err, http.StatusForbidden)
	prefix := "ops-" + admin.ID[:8]
	for i, u := range []model.User{player, other} {
		id := uuid.NewString()
		check(tx.Create(&model.Team{ID: id, Name: prefix + fmt.Sprint(i), Tag: id[:4], CaptainID: u.ID, InviteCode: id[:8], VerifyStatus: model.VerifyPending}).Error)
	}
	first, total, err := s.AdminTeams(prefix, "pending", 1, 0)
	check(err)
	next, _, err := s.AdminTeams(prefix, "pending", 1, 1)
	check(err)
	if total != 2 || len(first) != 1 || len(next) != 1 || first[0].ID == next[0].ID {
		t.Fatal("战队翻页或总数不正确")
	}
	todo, err := s.AdminTodos(&admin)
	check(err)
	if todo.PendingPlayers == nil || *todo.PendingPlayers < 3 || todo.PendingTeams == nil || *todo.PendingTeams < 2 {
		t.Fatal("待办缺失")
	}
	ids := make([]string, 5)
	for i := range ids {
		ids[i] = fmt.Sprintf("9%09d", uint64(uuid.New().ID())%1000000000)
	}
	for i := 0; i < 4; i++ {
		owner := player.ID
		if i == 3 {
			owner = other.ID
		}
		check(tx.Create(&model.OverstatPlayer{OverstatID: ids[i], UserID: owner, Name: player.Username, BindingSource: "auto"}).Error)
	}
	assertAppErrorStatus(t, s.ReplaceOverstatAccount(&admin, player.ID, ids[0], ids[3]), http.StatusConflict)
	assertAppErrorStatus(t, s.BindOverstatPlayer(&admin, ids[0], "", &other.ID), http.StatusConflict)
	check(s.ReplaceOverstatAccount(&admin, player.ID, ids[0], "https://overstat.gg/player/"+ids[4]+".test"))
	items, err := s.AdminOverstatAccounts(&admin, player.ID)
	check(err)
	m := map[string]string{}
	for _, a := range items {
		m[a.OverstatID] = a.Source
	}
	if len(items) != 3 || m[ids[4]] != "manual" || m[ids[1]] != "auto" || m[ids[2]] != "auto" {
		t.Fatalf("替换影响其他账号 %+v", items)
	}
	check(s.BindOverstatPlayer(&admin, ids[1], "", &player.ID))
	items, err = s.AdminOverstatAccounts(&admin, player.ID)
	check(err)
	if len(items) != 2 {
		t.Fatal("解绑影响其他编号")
	}
	var count int64
	check(tx.Model(&model.OverstatPlayer{}).Where("overstat_id IN ? AND binding_source = 'unbound' AND user_id IS NULL", ids[:2]).Count(&count).Error)
	if count != 2 {
		t.Fatal("人工解绑记录丢失")
	}
}

package service

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestCaptainGroupFormat(t *testing.T) {
	for _, raw := range []string{"", "  ", " 12345 ", "123456789012"} {
		if got, err := normalizeCaptainQQGroup(raw); err != nil || got != strings.TrimSpace(raw) {
			t.Fatalf("群号处理错误 %q", raw)
		}
	}
	for _, raw := range []string{"1234", "1234567890123", "001234", "12-3456", "123\n456"} {
		if _, err := normalizeCaptainQQGroup(raw); err == nil {
			t.Fatalf("误接受 %q", raw)
		}
	}
}

// 在已公布的名单事务内切换身份和席位，验证后回滚，不影响后续名单测试。
func testCaptainGroup(t *testing.T, svc *Service, tid, chosen, waiting string) {
	t.Helper()
	db := svc.DB
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(db.SavePoint("group_access").Error)
	defer func() { must(db.RollbackTo("group_access").Error) }()
	captain := func(regID string) *model.User {
		var reg model.Registration
		must(db.Preload("Team").First(&reg, "id = ?", regID).Error)
		return &model.User{ID: reg.Team.CaptainID}
	}
	main, wait := captain(chosen), captain(waiting)
	check := func(actor *model.User, want string) {
		t.Helper()
		groups, err := svc.CaptainQQGroups(actor)
		must(err)
		if groups[tid] != want {
			t.Fatalf("队长群号可见范围不符，期望 %q，实际 %q", want, groups[tid])
		}
	}
	if _, err := svc.CaptainQQGroups(nil); err == nil {
		t.Fatal("匿名请求不得获取群号")
	}
	check(main, "123456789")
	check(wait, "")
	view, _, err := svc.TournamentDetail(tid, main.ID)
	must(err)
	if view.CaptainQQGroup != "" {
		t.Fatal("共享详情不能包含群号")
	}
	var event model.Tournament
	must(db.First(&event, "id = ?", tid).Error)
	js, err := json.Marshal(event)
	must(err)
	if strings.Contains(string(js), "123456789") {
		t.Fatal("赛事关联对象泄露群号")
	}
	if buildAdminTournamentViews([]model.Tournament{event}, nil, nil, nil, nil)[0].CaptainQQGroup != "123456789" {
		t.Fatal("编辑时未回填")
	}
	for _, status := range []model.RegistrationStatus{model.RegPending, model.RegWaitlist, model.RegWithdrawn, model.RegDisqualified} {
		must(db.Model(&model.Registration{}).Where("id = ?", chosen).Update("status", status).Error)
		check(main, "")
	}
	must(db.Model(&model.Registration{}).Where("id = ?", chosen).Updates(map[string]any{"status": model.RegConfirmed, "slot": model.RegSlotSubstitute}).Error)
	check(main, "")
	must(db.Model(&model.Registration{}).Where("id = ?", chosen).Updates(map[string]any{"slot": model.RegSlotMain, "solo": true}).Error)
	check(main, "")
	must(db.Model(&model.Registration{}).Where("id = ?", waiting).Update("status", model.RegConfirmed).Error)
	check(wait, "123456789")
	var next model.Registration
	must(db.First(&next, "id = ?", waiting).Error)
	must(db.Model(&model.Team{}).Where("id = ?", next.TeamID).Update("captain_id", main.ID).Error)
	check(wait, "")
	check(main, "123456789")
	empty := ""
	_, err = svc.UpdateTournament(main.ID, tid, TournamentPatch{CaptainQQGroup: &empty})
	must(err)
	check(main, "")
	must(db.Model(&event).Updates(map[string]any{"roster_published_at": nil, "captain_qq_group": "123456789"}).Error)
	check(main, "")
}

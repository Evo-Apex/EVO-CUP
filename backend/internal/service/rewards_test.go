package service

import (
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

func rankCash(from, to, amount int) model.RewardItem {
	return model.RewardItem{Target: model.RewardTargetRank, RankFrom: from, RankTo: to, Kind: model.RewardKindCash, Amount: amount}
}

func mvpItem(name string, quantity int) model.RewardItem {
	return model.RewardItem{Target: model.RewardTargetMVP, Kind: model.RewardKindItem, Name: name, Quantity: quantity}
}

func TestEPRewardMode(t *testing.T) {
	for _, mode := range []model.TournamentMode{model.ModeBattleRoyale, model.ModeCasual, model.ModeArena} {
		for _, reward := range []model.RewardType{model.RewardTypeNone, model.RewardTypeCustom, model.RewardTypeEvoPoints} {
			blocked := mode != model.ModeBattleRoyale && reward == model.RewardTypeEvoPoints
			if err := validateRewardMode(mode, reward); (err != nil) != blocked {
				t.Fatalf("模式 %s 奖励 %s 校验错误 %v", mode, reward, err)
			}
		}
	}
}

func TestEPRewardModePostgres(t *testing.T) {
	db := epTestDB(t)
	s := &Service{DB: db, Alloc: lobby.NewMemory()}
	admin := &model.User{ID: uuid.NewString(), Username: "reward-admin", Email: "reward@example.invalid", Role: model.RoleAdmin, PasswordHash: "disabled"}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	blocked := func(err error) {
		t.Helper()
		if err == nil || AsAppError(err).Status != 400 || !strings.Contains(err.Error(), "EP") {
			t.Fatalf("应明确提示 EP 模式冲突，实际 %v", err)
		}
	}
	in := CreateTournamentInput{Title: "EP 模式测试", Kind: "official", StartsAt: time.Now().UTC().Add(48 * time.Hour), RewardType: "evo_points"}
	for _, mode := range []string{"casual", "arena"} {
		in.Mode = mode
		_, err := s.CreateTournament(admin.ID, in)
		blocked(err)
	}
	in.Mode = "battle_royale"
	event, err := s.CreateTournament(admin.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	casual, br, ep, none := "casual", "battle_royale", "evo_points", "none"
	_, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{Mode: &casual})
	blocked(err)
	if _, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{Mode: &casual, RewardType: &none}); err != nil {
		t.Fatal(err)
	}
	_, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{RewardType: &ep})
	blocked(err)

	// 旧数据可以改介绍、修正组合，但不能原样发布或再复制一场。
	if err = db.Model(&model.Tournament{}).Where("id = ?", event.ID).Update("reward_type", ep).Error; err != nil {
		t.Fatal(err)
	}
	description, status := "核对奖励", "registering"
	if _, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{Description: &description}); err != nil {
		t.Fatal(err)
	}
	_, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{Status: &status})
	blocked(err)
	_, err = s.CloneTournament(admin, event.ID, CloneTournamentInput{})
	blocked(err)
	saved, err := s.UpdateTournament(admin.ID, event.ID, TournamentPatch{Mode: &br, Status: &status})
	if err != nil || saved.Mode != br || saved.RewardType != ep || saved.Status != status {
		t.Fatalf("修正后应能开放报名 %v %+v", err, saved)
	}
}

// TestNormalizeRewards：混着写、排序、清掉用不到的字段。
func TestNormalizeRewards(t *testing.T) {
	dirty := rankCash(1, 0, 500)
	dirty.Name, dirty.Quantity = "用不到", 9
	kind, list, err := normalizeRewards("custom", []model.RewardItem{
		mvpItem(" 鼠标 ", 1),
		rankCash(2, 3, 200),
		dirty,
		{Target: model.RewardTargetRank, RankFrom: 1, RankTo: 1, Kind: model.RewardKindItem, Name: "皮肤", Quantity: 3},
	}, 20)
	if err != nil || kind != model.RewardTypeCustom {
		t.Fatalf("应通过，got kind=%q err=%v", kind, err)
	}
	want := model.RewardList{
		rankCash(1, 1, 500),
		{Target: model.RewardTargetRank, RankFrom: 1, RankTo: 1, Kind: model.RewardKindItem, Name: "皮肤", Quantity: 3},
		rankCash(2, 3, 200),
		mvpItem("鼠标", 1),
	}
	if len(list) != len(want) {
		t.Fatalf("行数不对：%+v", list)
	}
	for i := range want {
		if list[i] != want[i] {
			t.Errorf("第 %d 行 = %+v，want %+v", i+1, list[i], want[i])
		}
	}

	for _, raw := range []string{"", "none", "evo_points"} {
		kind, list, err := normalizeRewards(raw, []model.RewardItem{rankCash(1, 1, 1)}, 20)
		if err != nil || len(list) != 0 || (raw == "" && kind != model.RewardTypeNone) {
			t.Errorf("%q 不该有明细：kind=%q list=%v err=%v", raw, kind, list, err)
		}
	}
}

// TestNormalizeRewardsRejects：填错的每一种都要拦下来，并说清是第几行。
func TestNormalizeRewardsRejects(t *testing.T) {
	cases := map[string]struct {
		kind  string
		items []model.RewardItem
		want  string
	}{
		"未知方式":    {"gold", nil, "未知奖励方式"},
		"没写明细":    {"custom", nil, "至少填写一行"},
		"名次是 0":   {"custom", []model.RewardItem{rankCash(0, 0, 1)}, "第 1 行：名次填得不对"},
		"名次倒着写":   {"custom", []model.RewardItem{rankCash(3, 2, 1)}, "名次填得不对"},
		"超过队伍上限":  {"custom", []model.RewardItem{rankCash(1, 1, 1), rankCash(4, 5, 1)}, "第 2 行：名次不能超过队伍上限 4"},
		"金额是 0":   {"custom", []model.RewardItem{rankCash(1, 1, 0)}, "现金金额"},
		"没写奖品名称":  {"custom", []model.RewardItem{mvpItem("  ", 1)}, "请填写奖品名称"},
		"奖品数量是 0": {"custom", []model.RewardItem{mvpItem("鼠标", 0)}, "奖品数量"},
		"没选奖品或现金": {"custom", []model.RewardItem{{Target: model.RewardTargetMVP}}, "请选择奖品或现金"},
		"行数太多":    {"custom", make([]model.RewardItem, maxRewardItems+1), "最多写 20 行"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, _, err := normalizeRewards(c.kind, c.items, 4)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("want 含 %q，got %v", c.want, err)
			}
		})
	}
}

// TestRewardUpdates：开赛前能改，开赛后锁定；没有变化的提交、改别的字段不受影响。
func TestRewardUpdates(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	custom, none := "custom", "none"
	next := []model.RewardItem{rankCash(1, 1, 800)}
	same := []model.RewardItem{rankCash(1, 0, 500), rankCash(2, 8, 100)}
	build := func(status model.TournamentStatus, startsIn time.Duration) *model.Tournament {
		return &model.Tournament{Status: status, StartsAt: now.Add(startsIn), MaxTeams: 20, RewardType: model.RewardTypeCustom,
			Rewards: model.RewardList{rankCash(1, 1, 500), rankCash(2, 8, 100)}}
	}

	before := build(model.TStatusRegistering, time.Hour)
	got, err := rewardUpdates(before, TournamentPatch{RewardType: &custom, Rewards: &next}, 20, now)
	if err != nil || len(got) != 2 {
		t.Fatalf("开赛前应能改，got %v err=%v", got, err)
	}
	got, err = rewardUpdates(before, TournamentPatch{RewardType: &none}, 20, now)
	if err != nil || len(got["rewards"].(model.RewardList)) != 0 {
		t.Fatalf("改成无奖励要清空明细，got %v err=%v", got, err)
	}
	if _, err = rewardUpdates(before, TournamentPatch{}, 4, now); err == nil || !strings.Contains(err.Error(), "第 8 名") {
		t.Fatalf("上限小于奖励名次应拦下，got %v", err)
	}

	if got, err := rewardUpdates(build(model.TStatusDraft, -time.Hour), TournamentPatch{Rewards: &next}, 20, now); err != nil || len(got) != 2 {
		t.Fatalf("筹备中过了原定时间也应能改，got %v err=%v", got, err)
	}

	for name, started := range map[string]*model.Tournament{
		"进行中":       build(model.TStatusOngoing, time.Hour),
		"已结束":       build(model.TStatusFinished, -time.Hour),
		"到点但状态还没推进": build(model.TStatusRegistering, -time.Minute),
	} {
		if _, err := rewardUpdates(started, TournamentPatch{Rewards: &next}, 20, now); err == nil || !strings.Contains(err.Error(), "不能再改") {
			t.Errorf("%s：应锁定，got %v", name, err)
		}
		if got, err := rewardUpdates(started, TournamentPatch{RewardType: &custom, Rewards: &same}, 20, now); err != nil || got != nil {
			t.Errorf("%s：没有变化不该报错，got %v err=%v", name, got, err)
		}
		if _, err := rewardUpdates(started, TournamentPatch{}, 4, now); err != nil {
			t.Errorf("%s：改别的字段不该被奖励拦住，got %v", name, err)
		}
	}
}

// TestCheckOpenRegistration：筹备中的赛事要在报名截止前才能开放；别的状态切换不受影响。
func TestCheckOpenRegistration(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name     string
		from, to model.TournamentStatus
		startsIn time.Duration
		ok       bool
	}{
		{"还有 4 小时", model.TStatusDraft, model.TStatusRegistering, 4 * time.Hour, true},
		{"正好 3 小时", model.TStatusDraft, model.TStatusRegistering, 3 * time.Hour, false},
		{"已经过了", model.TStatusDraft, model.TStatusRegistering, -time.Hour, false},
		{"筹备中直接取消", model.TStatusDraft, model.TStatusCancelled, -time.Hour, true},
		{"已截止的重新开放", model.TStatusCheckin, model.TStatusRegistering, time.Hour, true},
	}
	for _, c := range cases {
		if err := checkOpenRegistration(c.from, c.to, now.Add(c.startsIn), now); (err == nil) != c.ok {
			t.Errorf("%s：want ok=%v，got %v", c.name, c.ok, err)
		}
	}
}

// TestCloneKeepsRewards：复制赛事带上奖励，而且和原赛事互不影响。
func TestCloneKeepsRewards(t *testing.T) {
	src := &model.Tournament{MaxTeams: 20, RewardType: model.RewardTypeCustom, Rewards: model.RewardList{rankCash(1, 1, 500)}}
	clone := newTournamentClone(src, "副本", time.Now(), "actor", "slug")
	if clone.RewardType != model.RewardTypeCustom || len(clone.Rewards) != 1 || clone.Rewards[0] != src.Rewards[0] {
		t.Fatalf("奖励没有复制过去：%+v", clone.Rewards)
	}
	clone.Rewards[0].Amount = 1
	if src.Rewards[0].Amount != 500 {
		t.Fatal("改副本动到了原赛事")
	}
}

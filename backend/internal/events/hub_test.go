package events

import "testing"

// TestHubStats 验证波 P38 后台面板的维度统计：频道分类（user: 前缀 vs
// 赛事）与订阅数聚合。
func TestHubStats(t *testing.T) {
	h := NewHub()

	_, c1 := h.Subscribe("tournament-a")
	_, c2 := h.Subscribe("tournament-a") // 同频道第二订阅
	_, c3 := h.Subscribe(UserChannelKey("user-1"))
	defer c1()
	defer c2()
	defer c3()

	got := h.Stats()
	if got.Channels != 2 {
		t.Fatalf("channels = %d, want 2", got.Channels)
	}
	if got.Subscribers != 3 {
		t.Fatalf("subscribers = %d, want 3", got.Subscribers)
	}
	if got.UserChannels != 1 || got.UserSubscribers != 1 {
		t.Fatalf("user: channels=%d subs=%d, want 1/1", got.UserChannels, got.UserSubscribers)
	}
	if got.TournamentChannels != 1 || got.TournamentSubscribers != 2 {
		t.Fatalf("tournament: channels=%d subs=%d, want 1/2", got.TournamentChannels, got.TournamentSubscribers)
	}

	// cancel 后频道清空、统计归零。
	c2()
	got = h.Stats()
	if got.Subscribers != 2 || got.TournamentSubscribers != 1 {
		t.Fatalf("after cancel: subs=%d tournamentSubs=%d, want 2/1", got.Subscribers, got.TournamentSubscribers)
	}
}

// TestHubPublishFanout 顺带覆盖发布语义：赛事频道与用户频道互不串流。
func TestHubPublishFanout(t *testing.T) {
	h := NewHub()
	tCh, tc := h.Subscribe("tournament-b")
	uCh, uc := h.Subscribe(UserChannelKey("user-9"))
	defer tc()
	defer uc()

	h.Publish("tournament-b", "tournament", map[string]string{"id": "tournament-b"})
	h.PublishUser("user-9", "notification", map[string]string{"id": "n1"})

	if ev := <-tCh; ev.Type != "tournament" {
		t.Fatalf("赛事频道收到 %q", ev.Type)
	}
	if ev := <-uCh; ev.Type != "notification" {
		t.Fatalf("用户频道收到 %q", ev.Type)
	}
}
// TestHubChannelSubscribers 波 P80：单频道订阅者计数（观战人数）。
func TestHubChannelSubscribers(t *testing.T) {
	if got := (*Hub)(nil).ChannelSubscribers("t-1"); got != 0 {
		t.Fatalf("nil hub: got %d want 0", got)
	}
	h := NewHub()
	if got := h.ChannelSubscribers("t-1"); got != 0 {
		t.Fatalf("empty channel: got %d want 0", got)
	}
	_, cancel1 := h.Subscribe("t-1")
	_, cancel2 := h.Subscribe("t-1")
	_, cancel3 := h.Subscribe("t-2")
	if got := h.ChannelSubscribers("t-1"); got != 2 {
		t.Fatalf("t-1: got %d want 2", got)
	}
	if got := h.ChannelSubscribers("t-2"); got != 1 {
		t.Fatalf("t-2: got %d want 1", got)
	}
	cancel1()
	if got := h.ChannelSubscribers("t-1"); got != 1 {
		t.Fatalf("after cancel: got %d want 1", got)
	}
	cancel2()
	cancel3()
	if got := h.ChannelSubscribers("t-1"); got != 0 {
		t.Fatalf("after all cancel: got %d want 0", got)
	}
	if got := h.ChannelSubscribers("ghost"); got != 0 {
		t.Fatalf("ghost channel: got %d want 0", got)
	}
}

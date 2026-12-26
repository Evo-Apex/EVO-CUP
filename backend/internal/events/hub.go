// Package events 提供按赛事分组的 SSE 广播总线。
package events

import (
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// Event 是推送给前端的统一事件包。
type Event struct {
	Type         string          `json:"type"`
	TournamentID string          `json:"tournamentId"`
	At           time.Time       `json:"at"`
	Data         json.RawMessage `json:"data,omitempty"`
}

// Hub 维护 “赛事 ID -> 订阅者” 的映射。
type Hub struct {
	mu     sync.RWMutex
	subs   map[string]map[chan Event]struct{}
	closed bool
}

// NewHub 创建广播总线。
func NewHub() *Hub {
	return &Hub{subs: map[string]map[chan Event]struct{}{}}
}

// HubStats 是总线的维度统计（波 P38 后台面板）。
type HubStats struct {
	Channels              int `json:"channels"`              // 有订阅者的频道数
	Subscribers           int `json:"subscribers"`           // 总订阅连接数
	UserChannels          int `json:"userChannels"`          // user: 前缀频道数（SSE 通知流）
	UserSubscribers       int `json:"userSubscribers"`       // 用户频道订阅数
	TournamentChannels    int `json:"tournamentChannels"`    // 赛事频道数
	TournamentSubscribers int `json:"tournamentSubscribers"` // 赛事频道订阅数
}

// Stats 遍历统计。频道数小（赛事 + 在线挂流用户），锁内全扫没压力；
// 这是后台低频面板，不追求 O(1)。
func (h *Hub) Stats() HubStats {
	h.mu.RLock()
	defer h.mu.RUnlock()
	var out HubStats
	for name, subs := range h.subs {
		out.Channels++
		out.Subscribers += len(subs)
		if strings.HasPrefix(name, UserChannelPrefix) {
			out.UserChannels++
			out.UserSubscribers += len(subs)
		} else {
			out.TournamentChannels++
			out.TournamentSubscribers += len(subs)
		}
	}
	return out
}

// ChannelSubscribers 返回单频道订阅者数（波 P80 观战人数：赛事频道名即
// 赛事 ID；不存在的频道返回 0）。Service 允许不挂 Hub（见 Service.publish），
// 没有总线就是没人观战，同样返回 0。
func (h *Hub) ChannelSubscribers(name string) int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs[name])
}

// Subscribe 订阅某赛事；cancel 用于释放通道。
func (h *Hub) Subscribe(tournamentID string) (<-chan Event, func()) {
	ch := make(chan Event, 32)
	h.mu.Lock()
	if h.subs[tournamentID] == nil {
		h.subs[tournamentID] = map[chan Event]struct{}{}
	}
	h.subs[tournamentID][ch] = struct{}{}
	h.mu.Unlock()

	cancel := func() {
		h.mu.Lock()
		if subs, ok := h.subs[tournamentID]; ok {
			if _, exists := subs[ch]; exists {
				delete(subs, ch)
				close(ch)
			}
			if len(subs) == 0 {
				delete(h.subs, tournamentID)
			}
		}
		h.mu.Unlock()
	}
	return ch, cancel
}

// Publish 向订阅者广播；慢消费者会被丢弃事件而不是阻塞裁判录分。
func (h *Hub) Publish(tournamentID, eventType string, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	event := Event{Type: eventType, TournamentID: tournamentID, At: time.Now().UTC(), Data: raw}

	h.mu.RLock()
	defer h.mu.RUnlock()
	for ch := range h.subs[tournamentID] {
		select {
		case ch <- event:
		default:
		}
	}
}

// UserChannelKey 把用户 ID 折成 SSE 频道键。波 P36：通知推送复用同一
// 条 Hub——频道键本就是 string，赛事频道用赛事 ID 原样，用户频道加
// "user:" 前缀区分命名空间。
const UserChannelPrefix = "user:"

// UserChannelKey 返回某用户的 SSE 频道键。
func UserChannelKey(userID string) string { return UserChannelPrefix + userID }

// PublishUser 向某用户的全部 SSE 连接推送事件（波 P36 通知推送）。
// 赛事频道键不会以 "user:" 开头（赛事是 UUID），两个命名空间天然隔离。
func (h *Hub) PublishUser(userID, eventType string, payload any) {
	if userID == "" {
		return
	}
	h.Publish(UserChannelKey(userID), eventType, payload)
}

// SubscriberCount 返回当前订阅数（用于健康检查）。
func (h *Hub) SubscriberCount(tournamentID string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs[tournamentID])
}

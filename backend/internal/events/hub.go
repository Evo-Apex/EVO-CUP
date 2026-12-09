// Package events 提供按赛事分组的 SSE 广播总线。
package events

import (
	"encoding/json"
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

// SubscriberCount 返回当前订阅数（用于健康检查）。
func (h *Hub) SubscriberCount(tournamentID string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs[tournamentID])
}

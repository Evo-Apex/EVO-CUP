// Package lobby 负责 20 队名额的原子分配与候补队列。
//
// 生产实现基于 Redis Lua 脚本，保证同一赛事内 “判断名额 + 落位” 是原子的；
// 本地开发可退化为内存实现（进程内串行，语义一致）。
package lobby

import (
	"context"
	"errors"
	"fmt"
	"sync"
)

var ErrNotRegistered = errors.New("registration not found in allocation state")

// Status 是分配结果状态。
type Status string

const (
	StatusConfirmed Status = "confirmed"
	StatusWaitlist  Status = "waitlist"
)

// Outcome 是一次 Reserve 的结果。
type Outcome struct {
	Status         Status `json:"status"`
	WaitlistPos    int    `json:"waitlistPos"`
	ConfirmedCount int    `json:"confirmedCount"`
	WaitlistCount  int    `json:"waitlistCount"`
}

// Snapshot 是赛事名额/候补的只读镜像。
type Snapshot struct {
	Capacity       int      `json:"capacity"`
	ConfirmedCount int      `json:"confirmedCount"`
	Waitlist       []string `json:"waitlist"`
}

// Allocator 抽象名额分配器，便于生产（Redis）与测试（内存）互换。
type Allocator interface {
	// Reserve 尝试占位；已报名则幂等返回既有状态。
	Reserve(ctx context.Context, tournamentID, teamID string, capacity int) (Outcome, error)
	// Remove 移除一支队伍（退赛/判负）；若移出的是正选，返回递补上来的队伍 ID。
	Remove(ctx context.Context, tournamentID, teamID string) (promotedTeamID string, err error)
	// Promote 主动递补候补第一位，返回被递补的队伍 ID。
	Promote(ctx context.Context, tournamentID string) (teamID string, err error)
	// Snapshot 返回当前分配镜像。
	Snapshot(ctx context.Context, tournamentID string) (Snapshot, error)
	// Hydrate 用数据库中的真实状态重建分配器（进程重启后兜底）。
	Hydrate(ctx context.Context, tournamentID string, capacity int, confirmed []string, waitlist []string) error
}

// Memory 是进程内实现，语义与 Redis 版本保持一致。
type Memory struct {
	mu     sync.Mutex
	states map[string]*state
}

type state struct {
	capacity  int
	confirmed []string
	waitlist  []string
}

// NewMemory 创建内存分配器。
func NewMemory() *Memory {
	return &Memory{states: map[string]*state{}}
}

func (m *Memory) get(tid string, capacity int) *state {
	st, ok := m.states[tid]
	if !ok {
		if capacity <= 0 {
			capacity = 20
		}
		st = &state{capacity: capacity}
		m.states[tid] = st
	}
	return st
}

func (m *Memory) Reserve(_ context.Context, tournamentID, teamID string, capacity int) (Outcome, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := m.get(tournamentID, capacity)
	for _, id := range st.confirmed {
		if id == teamID {
			return Outcome{Status: StatusConfirmed, ConfirmedCount: len(st.confirmed), WaitlistCount: len(st.waitlist)}, nil
		}
	}
	for i, id := range st.waitlist {
		if id == teamID {
			return Outcome{Status: StatusWaitlist, WaitlistPos: i + 1, ConfirmedCount: len(st.confirmed), WaitlistCount: len(st.waitlist)}, nil
		}
	}
	if len(st.confirmed) < st.capacity {
		st.confirmed = append(st.confirmed, teamID)
		return Outcome{Status: StatusConfirmed, ConfirmedCount: len(st.confirmed), WaitlistCount: len(st.waitlist)}, nil
	}
	st.waitlist = append(st.waitlist, teamID)
	return Outcome{Status: StatusWaitlist, WaitlistPos: len(st.waitlist), ConfirmedCount: len(st.confirmed), WaitlistCount: len(st.waitlist)}, nil
}

func (m *Memory) Remove(_ context.Context, tournamentID, teamID string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.states[tournamentID]
	if !ok {
		return "", ErrNotRegistered
	}
	for i, id := range st.confirmed {
		if id == teamID {
			st.confirmed = append(st.confirmed[:i], st.confirmed[i+1:]...)
			return m.promoteLocked(st), nil
		}
	}
	for i, id := range st.waitlist {
		if id == teamID {
			st.waitlist = append(st.waitlist[:i], st.waitlist[i+1:]...)
			return "", nil
		}
	}
	return "", ErrNotRegistered
}

func (m *Memory) Promote(_ context.Context, tournamentID string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.states[tournamentID]
	if !ok {
		return "", ErrNotRegistered
	}
	return m.promoteLocked(st), nil
}

func (m *Memory) promoteLocked(st *state) string {
	if len(st.waitlist) == 0 || len(st.confirmed) >= st.capacity {
		return ""
	}
	next := st.waitlist[0]
	st.waitlist = st.waitlist[1:]
	st.confirmed = append(st.confirmed, next)
	return next
}

func (m *Memory) Snapshot(_ context.Context, tournamentID string) (Snapshot, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.states[tournamentID]
	if !ok {
		return Snapshot{Capacity: 20, Waitlist: []string{}}, nil
	}
	return Snapshot{
		Capacity:       st.capacity,
		ConfirmedCount: len(st.confirmed),
		Waitlist:       append([]string{}, st.waitlist...),
	}, nil
}

func (m *Memory) Hydrate(_ context.Context, tournamentID string, capacity int, confirmed, waitlist []string) error {
	if capacity <= 0 {
		capacity = 20
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.states[tournamentID] = &state{
		capacity:  capacity,
		confirmed: append([]string{}, confirmed...),
		waitlist:  append([]string{}, waitlist...),
	}
	return nil
}

// ensure interface
var _ Allocator = (*Memory)(nil)

func validateReserve(tournamentID, teamID string, capacity int) error {
	if tournamentID == "" || teamID == "" {
		return errors.New("tournamentID and teamID are required")
	}
	if capacity < 0 {
		return fmt.Errorf("invalid capacity %d", capacity)
	}
	return nil
}

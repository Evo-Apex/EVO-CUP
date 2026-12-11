package httpapi

import (
	"fmt"
	"testing"
)

// streamGuard 的判定逻辑是纯内存的，这里直接断言边界：
// 放行 N 条、第 N+1 条拒绝、释放后可再拿、重复释放不污染计数。
// 不依赖 gin / 数据库，避免把「配额」测试做成集成测试。

func TestStreamGuardAcquireRelease(t *testing.T) {
	var guard streamGuard
	token, ok := guard.acquire("t1", "203.0.113.9")
	if !ok || token == 0 {
		t.Fatalf("首条连接应放行，got token=%d ok=%v", token, ok)
	}
	if got := guard.active("t1"); got != 1 {
		t.Fatalf("active 应为 1，got %d", got)
	}
	guard.release(token)
	if got := guard.active("t1"); got != 0 {
		t.Fatalf("释放后 active 应为 0，got %d", got)
	}
}

func TestStreamGuardRejectsEmptyTournament(t *testing.T) {
	var guard streamGuard
	if _, ok := guard.acquire("", "203.0.113.9"); ok {
		t.Fatal("空赛事 ID 不应占用配额")
	}
	if got := guard.active(""); got != 0 {
		t.Fatalf("空赛事不应留下记账，got %d", got)
	}
}

func TestStreamGuardPerTournamentLimit(t *testing.T) {
	var guard streamGuard
	for i := 0; i < streamMaxPerTournament; i++ {
		if _, ok := guard.acquire("t1", fmt.Sprintf("10.0.0.%d", i)); !ok {
			t.Fatalf("第 %d 条连接应放行", i+1)
		}
	}
	if _, ok := guard.acquire("t1", "198.51.100.1"); ok {
		t.Fatalf("超过单赛事上限（%d）应拒绝", streamMaxPerTournament)
	}
	if got := guard.active("t1"); got != streamMaxPerTournament {
		t.Fatalf("被拒绝的连接不应计数，got %d", got)
	}
	// 配额按赛事独立：别的赛事不受影响。
	if _, ok := guard.acquire("t2", "198.51.100.1"); !ok {
		t.Fatal("其他赛事应独立计数")
	}
}

func TestStreamGuardPerIPLimit(t *testing.T) {
	var guard streamGuard
	tokens := make([]uint64, 0, streamMaxPerIP)
	for i := 0; i < streamMaxPerIP; i++ {
		token, ok := guard.acquire("t1", "203.0.113.7")
		if !ok {
			t.Fatalf("同 IP 第 %d 条连接应放行", i+1)
		}
		tokens = append(tokens, token)
	}
	if _, ok := guard.acquire("t1", "203.0.113.7"); ok {
		t.Fatalf("同 IP 超过 %d 条应拒绝", streamMaxPerIP)
	}
	// 同一个 IP 连另一场赛事走另一套「赛事|IP」计数。
	if _, ok := guard.acquire("t2", "203.0.113.7"); !ok {
		t.Fatal("同 IP 连接另一场赛事应放行")
	}
	// 释放一条后配额归还，可以再拿一条。
	guard.release(tokens[0])
	if _, ok := guard.acquire("t1", "203.0.113.7"); !ok {
		t.Fatal("释放后应可再拿")
	}
	if got := guard.active("t1"); got != streamMaxPerIP {
		t.Fatalf("active 应回到 %d，got %d", streamMaxPerIP, got)
	}
}

func TestStreamGuardDoubleReleaseSafe(t *testing.T) {
	var guard streamGuard
	guard.release(0) // 未知令牌：无害空操作

	token, ok := guard.acquire("t1", "203.0.113.8")
	if !ok {
		t.Fatal("acquire 应成功")
	}
	guard.release(token)
	guard.release(token) // 第二次必须是无害空操作：defer 里多调一次也不能减坏计数
	if got := guard.active("t1"); got != 0 {
		t.Fatalf("重复释放不应把计数减成负数，active=%d", got)
	}
	// 配额完整归还：还能再拿满一轮。
	for i := 0; i < streamMaxPerTournament; i++ {
		if _, ok := guard.acquire("t1", fmt.Sprintf("10.0.1.%d", i)); !ok {
			t.Fatalf("释放后第 %d 条应放行", i+1)
		}
	}
}

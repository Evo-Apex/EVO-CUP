package httpapi

import "sync"

// SSE 连接配额：每场赛事最多 streamMaxPerTournament 条流、每个 IP 对同一场赛事
// 最多 streamMaxPerIP 条。超限由 handler 回 429，不产生订阅。
//
// 为什么放在进程内而不是 Redis：SSE 是长连接，配额必须随断开即时释放，
// 跨进程精确记账的复杂度与延迟都不值得 —— 单实例部署下这就是精确的；
// 多实例部署时每个实例各自限 200/5，总容量只会更紧，不会更松。
//
// 为什么不复用 events.Hub：Hub 只负责广播与订阅，不记账；而配额判定必须在
// Subscribe 之前完成，否则「超限的连接」也已经在 Hub 里占了一个通道。
//
// 释放按「连接令牌」而不是 (赛事, IP) 记账：同一个令牌释放两次是安全的
// ——第二次查不到归属就直接返回，不会把别人的连接误减掉（defer 里多调一次无副作用）。
type streamGuard struct {
	mu sync.Mutex

	// 令牌 → 连接归属。值是写入后只读的快照，避免释放时还要反查两张表。
	conns map[uint64]streamConn
	// 赛事 ID → 该赛事当前连接令牌集合。
	byTournament map[string]map[uint64]struct{}
	// 「赛事 ID|IP」→ 该赛事下这个 IP 的连接数。
	byKey map[string]int
	// 单调递增的令牌序列。进程重启后归零是安全的：旧令牌随旧连接一起消失。
	next uint64
}

// streamConn 是一条 SSE 连接在配额表里的归属信息。
type streamConn struct {
	tournamentID string
	ip           string
}

const (
	// streamMaxPerTournament 单场赛事的并发 SSE 连接上限。
	// 200 足够覆盖「选手 + 裁判 + 观众」的常规峰值，同时防止一个热门赛事把
	// 文件描述符与写缓冲吃干。
	streamMaxPerTournament = 200
	// streamMaxPerIP 同一 IP 对同一场赛事的并发连接上限。
	// 浏览器对同域名的 HTTP/1.1 连接本来就有限，正常用户一个页面只会开 1~2 条。
	streamMaxPerIP = 5
)

// acquire 尝试占用一条连接配额。成功返回非零令牌（调用方必须用它 release），
// 超限返回 (0, false)。判定失败不会留下任何记账。
func (g *streamGuard) acquire(tournamentID, ip string) (uint64, bool) {
	if tournamentID == "" {
		return 0, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()

	// 先判赛事总量再判单 IP：赛事满时直接拒绝，省掉后面的 map 写入。
	if len(g.byTournament[tournamentID]) >= streamMaxPerTournament {
		return 0, false
	}
	key := tournamentID + "|" + ip
	if g.byKey[key] >= streamMaxPerIP {
		return 0, false
	}

	// 零值可用：router 里构造 tournamentHandler 时不带这个字段，map 在这里惰性建。
	if g.conns == nil {
		g.conns = make(map[uint64]streamConn, 64)
	}
	if g.byTournament == nil {
		g.byTournament = make(map[string]map[uint64]struct{}, 8)
	}
	if g.byKey == nil {
		g.byKey = make(map[string]int, 64)
	}
	if g.byTournament[tournamentID] == nil {
		g.byTournament[tournamentID] = make(map[uint64]struct{}, 16)
	}

	g.next++
	token := g.next
	g.conns[token] = streamConn{tournamentID: tournamentID, ip: ip}
	g.byTournament[tournamentID][token] = struct{}{}
	g.byKey[key]++
	return token, true
}

// release 归还一条连接配额。对未知令牌 / 已释放令牌是幂等的空操作。
func (g *streamGuard) release(token uint64) {
	if token == 0 {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()

	conn, ok := g.conns[token]
	if !ok {
		return // 重复释放：什么都不做，保证计数不被减成负数
	}
	delete(g.conns, token)

	if conns, alive := g.byTournament[conn.tournamentID]; alive {
		delete(conns, token)
		// 空集合直接删掉：否则被看过的每个赛事都会在 map 里留一个空 map 永不回收。
		if len(conns) == 0 {
			delete(g.byTournament, conn.tournamentID)
		}
	}

	key := conn.tournamentID + "|" + conn.ip
	if g.byKey[key] <= 1 {
		delete(g.byKey, key)
	} else {
		g.byKey[key]--
	}
}

// active 返回某赛事当前占用的连接数（健康检查与测试用）。
func (g *streamGuard) active(tournamentID string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.byTournament[tournamentID])
}

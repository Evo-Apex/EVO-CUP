// SSE 并发连接压测：N 条 /api/tournaments/:id/stream 长连接，XFF 打散 IP 绕开每 IP 5 条配额
// 用法: node sse.mjs <总连接数N> [holdSeconds=20]
// 配额现实：单赛事上限 200 条（streamMaxPerTournament），所以 N>200 时自动摊到 N/200 场比赛。
import { execSync } from 'node:child_process';

const API = process.env.API_BASE || 'http://127.0.0.1:48881';
const N = parseInt(process.argv[2] || '200', 10);
const HOLD = parseInt(process.argv[3] || '20', 10);
const PER_TOURNAMENT = 200; // streamMaxPerTournament

function sh(cmd) {
  return execSync(cmd, { encoding: 'utf8', maxBuffer: 1 << 24 }).trim();
}
function apiStats() {
  const raw = sh(`docker stats --no-stream --format "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}" apexnexus-perf`);
  const [, cpu, memFull] = raw.split('|');
  const mem = memFull.split('/')[0].trim(); // "37.89MiB"
  const num = parseFloat(mem);
  const memMiB = mem.includes('GiB') ? num * 1024 : num;
  return { cpu: parseFloat(cpu), memMiB: +memMiB.toFixed(1) };
}
function fdCount() {
  return parseInt(sh(`docker exec apexnexus-perf sh -c "ls /proc/1/fd | wc -l"`), 10);
}

// ---- 赛事列表 ----
const tl = JSON.parse(sh(`curl -s "${API}/api/tournaments?limit=20"`));
const ids = tl.data.items.map(t => t.id);
const needTournaments = Math.ceil(N / PER_TOURNAMENT);
if (ids.length < needTournaments) {
  console.error(`需要 ${needTournaments} 场比赛摊配额，只有 ${ids.length} 场`);
  process.exit(1);
}

const base = apiStats();
const fd0 = fdCount();
console.log(`target: N=${N} hold=${HOLD}s tournaments=${needTournaments}  baseline mem=${base.memMiB}MiB fd=${fd0}`);

// ---- 建连 ----
const controllers = [];
let opened = 0, failed = 0, quota429 = 0, other = 0;
const failCodes = {};
let rnd = 12345;
const randIp = () => {
  rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
  return `10.${(rnd >> 16) & 255}.${(rnd >> 8) & 255}.${rnd & 255}`;
};

async function openOne(i) {
  const tid = ids[Math.floor(i / PER_TOURNAMENT)];
  const ac = new AbortController();
  controllers.push(ac);
  try {
    const res = await fetch(`${API}/api/tournaments/${tid}/stream`, {
      headers: { Accept: 'text/event-stream', 'X-Forwarded-For': randIp() },
      signal: ac.signal,
    });
    if (res.status !== 200) {
      failed++;
      const k = String(res.status);
      failCodes[k] = (failCodes[k] || 0) + 1;
      if (res.status === 429) quota429++; else other++;
      controllers.pop();
      res.body?.cancel().catch(() => {});
      return;
    }
    opened++;
    // 排空 body 保持连接活着
    (async () => {
      try {
        const reader = res.body.getReader();
        for (;;) { const { done } = await reader.read(); if (done) break; }
      } catch { /* abort 时抛错，忽略 */ }
    })();
  } catch (e) {
    failed++;
    const k = e.name === 'AbortError' ? 'aborted' : e.cause?.code || e.message?.slice(0, 30) || 'err';
    failCodes[k] = (failCodes[k] || 0) + 1;
    controllers.pop();
  }
}

// 分批建连，每批 100，批间隔 250ms（模拟观众陆续进场）
const t0 = Date.now();
for (let i = 0; i < N; i += 100) {
  await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, k) => openOne(i + k)));
  await new Promise(r => setTimeout(r, 250));
}
const openMs = Date.now() - t0;
console.log(`all opened in ${(openMs / 1000).toFixed(1)}s  opened=${opened} failed=${failed} 429=${quota429} codes=${JSON.stringify(failCodes)}`);

// ---- 保持 + 采样 ----
await new Promise(r => setTimeout(r, HOLD * 1000));
const peak = apiStats();
const fd1 = fdCount();
console.log(`after hold: mem=${peak.memMiB}MiB (Δ${(peak.memMiB - base.memMiB).toFixed(1)}) fd=${fd1} (Δ${fd1 - fd0}) cpu=${peak.cpu}%`);

// ---- 断开 + 回收观察 ----
for (const c of controllers) c.abort();
await new Promise(r => setTimeout(r, 8000));
const after = apiStats();
const fd2 = fdCount();
console.log(`after close: mem=${after.memMiB}MiB (Δ${(after.memMiB - base.memMiB).toFixed(1)}) fd=${fd2}`);

const perConnKB = opened ? ((peak.memMiB - base.memMiB) * 1024 / opened).toFixed(1) : '-';
console.log(`\nSUMMARY N=${N} opened=${opened} memPerConn≈${perConnKB}KB fd=${fd1 - fd0} openSec=${(openMs / 1000).toFixed(1)}`);
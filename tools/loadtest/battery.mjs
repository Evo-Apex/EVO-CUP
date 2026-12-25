// ApexNexus 压测电池 v3：execFile 直调 autocannon.js（免 shell 引号），支持按名筛选重跑。
// 波 P70：SSE 跑道——api-sse-stream 场景走原生 http.get 长连接池（autocannon 的
// 请求/响应模型不适合流式端点），rps=建连成功数、p99=首字节（TTFB）分位。
// 用法: node battery.mjs [场景名片段...]   例: node battery.mjs login feedback sse
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 仓库根：默认从脚本位置派生（tools/loadtest → ../..），LT_ROOT 可覆盖。
// 波 P60：CI（ubuntu-latest）里跑同一份脚本，不能再写死 D:/ApexNexus。
const ROOT = process.env.LT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PERF = ROOT + '/.tmp/perf';
const AC_JS = PERF + '/node_modules/autocannon/autocannon.js';
const API = process.env.API_BASE || 'http://127.0.0.1:48881';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:48773';
const OUTDIR = ROOT + '/.tmp/loadtest/results';
const OUTFILE = OUTDIR + '/battery.json';
const FILTER = process.argv.slice(2);
// 波 P61：连接数缩放——生产是共享 host（宝塔 + nginx），单 IP 洪水连接数
// 要收敛；本地 perf 栈默认 1.0 不缩。
const CONN_SCALE = Number(process.env.LT_CONN_SCALE || 1);

function runAC(args) {
  const out = execFileSync(process.execPath, [AC_JS, ...args], {
    cwd: PERF, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8',
  });
  const i = out.indexOf('{');
  return JSON.parse(out.slice(i));
}

// ---- 前置：token + tournament id + 最大 JS ----
const loginRaw = JSON.parse(readFileSync(ROOT + '/.tmp/loadtest/login.json', 'utf8'));
const TOKEN = loginRaw.data?.token || '';
const tRaw = execFileSync('curl', ['-s', `${API}/api/tournaments?limit=5`], { encoding: 'utf8' });
const TID = JSON.parse(tRaw).data.items[0]?.id ?? ''; // 空库守卫：detail 场景会 404，但 health/list/login 不受影响
// 波 P100：match-legends 场景要 match id——LT_MID 显式给，或从 TID 赛事的第一局捞。
const MID = process.env.LT_MID || '';
const assetsDir = ROOT + '/frontend/dist/static';
const biggestJs = process.env.WEB_JS || readdirSync(assetsDir).filter(f => f.endsWith('.js'))
  .map(f => ({ f, s: readFileSync(path.join(assetsDir, f)).length }))
  .sort((a, b) => b.s - a.s)[0].f;

const scenarios = [
  { name: 'api-health',            url: `${API}/api/health`,                       c: 200, d: 30 },
  { name: 'api-tournaments-list',  url: `${API}/api/tournaments`,                  c: 200, d: 30 },
  { name: 'api-tournament-detail', url: `${API}/api/tournaments/${TID}`,           c: 200, d: 30 },
  { name: 'api-points-standings',  url: `${API}/api/points/standings`,             c: 200, d: 30 },
  // 波 P100：对局传奇 BP 读面（P81 matchLegends）——TID/MID 任一为空则跳过。
  { name: 'api-match-legends',     url: `${API}/api/tournaments/${TID}/matches/${MID}/legends`, c: 200, d: 30,
    skip: !TID || !MID },
  // 波 P70：SSE 长连接跑道——/api/tournaments/:id/stream 每赛事 200 条上限，
  // 50 连接在额度内；XFF 打散绕每 IP 配额（sse.mjs 同款手法）。TID 为空时跳过。
  { name: 'api-sse-stream',        url: `${API}/api/tournaments/${TID}/stream`,    sse: true, c: 50, d: 30 },
  { name: 'api-auth-me',           url: `${API}/api/auth/me`,                      c: 200, d: 30,
    headers: { Authorization: `Bearer ${TOKEN}` } },
  { name: 'api-login-bcrypt',      url: `${API}/api/auth/login`, m: 'POST', c: 50, d: 30,
    headers: { 'Content-Type': 'application/json' },
    // 波 P61：凭据 env 驱动——生产库凭据与本地栈独立，写死 owner 打生产全 401。
    body: JSON.stringify({ login: process.env.LT_LOGIN_USER || 'owner', password: process.env.LT_LOGIN_PASS || 'IVz0C3LrfEWeyuOu' }) },
  { name: 'api-feedback-write',    url: `${API}/api/feedback`, m: 'POST', c: 50, d: 30,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ type: 'bug', title: 'loadtest-write', body: 'x'.repeat(64), page: '/loadtest' }) },
  { name: 'web-index-html',        url: `${WEB}/`,                                 c: 200, d: 30 },
  { name: 'web-static-js',         url: `${WEB}/static/${biggestJs}`,              c: 200, d: 30 },
];
const picked = scenarios.filter(s => {
  if (s.sse && !TID) return false; // 空库守卫：没有赛事 id 就没有 stream 端点
  if (s.skip) return false;        // 波 P100：场景级前置守卫（如 match-legends 缺 MID）
  return FILTER.length ? FILTER.some(f => s.name.includes(f)) : true;
});

function runOne(s, duration) {
  const args = ['-c', String(Math.max(1, Math.round(s.c * CONN_SCALE))), '-d', String(duration), '-j', '-m', s.m || 'GET'];
  for (const [k, v] of Object.entries(s.headers || {})) args.push('-H', `${k}: ${v}`);
  if (s.body) args.push('-b', s.body);
  args.push(s.url);
  return runAC(args);
}

// runSSE：N 条长连接同时建，数建连成功/TTFB/错误，到点全拆。
// 行语义映射到电池格式：rps=建连成功数、p50..p99=TTFB 分位、statusDist 同 autocannon 形状。
function runSSE(s, duration) {
  const conns = Math.max(1, Math.round(s.c * CONN_SCALE));
  const mod = s.url.startsWith('https:') ? https : http;
  const ttfb = [];
  let established = 0, errors = 0, non2xx = 0;
  const statusDist = {};
  const handles = [];
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const h of handles) { try { h.destroy(); } catch { /* 已拆 */ } }
      ttfb.sort((a, b) => a - b);
      resolve({ established, errors, non2xx, ttfb, conns, statusDist });
    };
    // 建连风暴本身要时间（TLS/握手），duration 之外再给 10s 余量。
    const timer = setTimeout(finish, duration * 1000 + 10_000);
    for (let i = 0; i < conns; i++) {
      const t0 = process.hrtime.bigint();
      const req = mod.get(s.url, {
        headers: {
          Accept: 'text/event-stream',
          'X-Forwarded-For': `10.77.${(i >> 8) & 255}.${i & 255}`, // 打散每 IP 配额
        },
      }, (res) => {
        handles.push(res);
        res.on('error', () => { /* 拆连时的 ECONNRESET 不计 */ });
        const st = String(res.statusCode);
        statusDist[st] = { count: (statusDist[st]?.count || 0) + 1 };
        if (res.statusCode === 200) {
          established++;
          ttfb.push(Number(process.hrtime.bigint() - t0) / 1e6); // ms
        } else {
          non2xx++;
        }
        res.resume(); // 保持流活着，数据丢弃
      });
      req.on('error', () => { errors++; });
      handles.push(req);
    }
  });
}

function pct(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

const prev = existsSync(OUTFILE) ? JSON.parse(readFileSync(OUTFILE, 'utf8')) : [];
const byName = new Map(prev.map(r => [r.name, r]));

for (const s of picked) {
  process.stdout.write(`[warmup] ${s.name} ... `);
  if (s.sse) await runSSE({ ...s, c: Math.min(s.c, 10) }, 5);
  else runOne({ ...s }, 5);
  process.stdout.write(`[run ${s.d}s] ... `);
  const t0 = Math.floor(Date.now() / 1000);
  const j = s.sse ? await runSSE(s, s.d) : runOne(s, s.d);
  const t1 = Math.floor(Date.now() / 1000);
  let row;
  if (s.sse) {
    const t = j.ttfb;
    row = {
      name: s.name, conns: j.conns, method: 'SSE', t0, t1,
      rps: j.established, // 建连成功数——SSE 场景的「吞吐」就是同时挂住的流
      total: j.conns,
      latencyMean: t.length ? +(t.reduce((a, b) => a + b, 0) / t.length).toFixed(2) : null,
      p50: pct(t, 0.5), p90: pct(t, 0.9), p97_5: pct(t, 0.975), p99: pct(t, 0.99),
      max: t.length ? t[t.length - 1] : null,
      throughputKBs: 0,
      errors: j.errors, timeouts: 0, non2xx: j.non2xx,
      statusDist: Object.keys(j.statusDist).length ? j.statusDist : null,
    };
  } else {
    const lat = j.latency || {};
    row = {
      name: s.name, conns: s.c, method: s.m || 'GET', t0, t1,
      rps: +(j.requests?.mean ?? 0).toFixed(1),
      total: j.requests?.total ?? 0,
      latencyMean: +(lat.mean ?? 0).toFixed(2),
      p50: lat.p50 ?? null, p90: lat.p90 ?? null, p97_5: lat['p97.5'] ?? null, p99: lat.p99 ?? null,
      max: lat.max ?? null,
      throughputKBs: +((j.throughput?.mean ?? 0) / 1024).toFixed(1),
      errors: j.errors ?? 0, timeouts: j.timeouts ?? 0, non2xx: j.non2xx ?? 0,
      statusDist: j.statusCodeStats || null,
    };
  }
  byName.set(row.name, row);
  writeFileSync(OUTFILE, JSON.stringify([...byName.values()], null, 2));
  console.log(`RPS=${row.rps} p50=${row.p50} p99=${row.p99} max=${row.max}ms err=${row.errors} non2xx=${row.non2xx} status=${JSON.stringify(row.statusDist)}`);
}
console.log('\nDONE -> results/battery.json');
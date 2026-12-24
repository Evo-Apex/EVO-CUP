// ApexNexus 压测电池 v2：execFile 直调 autocannon.js（免 shell 引号），支持按名筛选重跑
// 用法: node battery.mjs [场景名片段...]   例: node battery.mjs login feedback web
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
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
const assetsDir = ROOT + '/frontend/dist/static';
const biggestJs = process.env.WEB_JS || readdirSync(assetsDir).filter(f => f.endsWith('.js'))
  .map(f => ({ f, s: readFileSync(path.join(assetsDir, f)).length }))
  .sort((a, b) => b.s - a.s)[0].f;

const scenarios = [
  { name: 'api-health',            url: `${API}/api/health`,                       c: 200, d: 30 },
  { name: 'api-tournaments-list',  url: `${API}/api/tournaments`,                  c: 200, d: 30 },
  { name: 'api-tournament-detail', url: `${API}/api/tournaments/${TID}`,           c: 200, d: 30 },
  { name: 'api-points-standings',  url: `${API}/api/points/standings`,             c: 200, d: 30 },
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
const picked = FILTER.length ? scenarios.filter(s => FILTER.some(f => s.name.includes(f))) : scenarios;

function runOne(s, duration) {
  const args = ['-c', String(Math.max(1, Math.round(s.c * CONN_SCALE))), '-d', String(duration), '-j', '-m', s.m || 'GET'];
  for (const [k, v] of Object.entries(s.headers || {})) args.push('-H', `${k}: ${v}`);
  if (s.body) args.push('-b', s.body);
  args.push(s.url);
  return runAC(args);
}

const prev = existsSync(OUTFILE) ? JSON.parse(readFileSync(OUTFILE, 'utf8')) : [];
const byName = new Map(prev.map(r => [r.name, r]));

for (const s of picked) {
  process.stdout.write(`[warmup] ${s.name} ... `);
  runOne({ ...s }, 5);
  process.stdout.write(`[run ${s.d}s] ... `);
  const t0 = Math.floor(Date.now() / 1000);
  const j = runOne(s, s.d);
  const t1 = Math.floor(Date.now() / 1000);
  const lat = j.latency || {};
  const row = {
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
  byName.set(row.name, row);
  writeFileSync(OUTFILE, JSON.stringify([...byName.values()], null, 2));
  console.log(`RPS=${row.rps} p50=${row.p50} p99=${row.p99} max=${row.max}ms err=${row.errors} non2xx=${row.non2xx} status=${JSON.stringify(row.statusDist)}`);
}
console.log('\nDONE -> results/battery.json');
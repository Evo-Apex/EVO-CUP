#!/usr/bin/env node
/**
 * ApexNexus admin 爬崩探针（P100 生产事故的一次性脚本常驻化）
 *
 * 出身：P100 事故——后端 TopFavoriteTournaments 空表 → `var rows []FavoriteRankRow`
 * 序列化成 JSON `null` → 前端 `data?.items.length` 在 null 上取长度 → 渲染期抛错
 * → 整棵后台树被 RouteErrorBoundary 接成一张「页面加载失败」卡片。当时靠
 * `.tmp/p100_prod_probe2.mjs`（写死路径、写死 token、写死路由）才把崩的页面抓出来。
 * 本脚本是那把一次性脚本的参数化常驻版：**逐条爬 admin 路由，看边界卡片有没有立起来**。
 *
 * 为什么是浏览器级而不是 curl 级：P100 的崩点是**渲染期**的（API 200 + JSON null，
 * 前端解引用炸），HTTP 层看全是 200。只有真起浏览器跑 React 才看得见。
 *
 * 判据（每路由）：
 *   CRASH    边界卡片立起来（h1「页面加载失败」）——P100 那种炸穿。默认复现一次才算，
 *            滤掉「发版后浏览器拿旧 chunk」的假崩（RouteErrorBoundary 注释里那种）。
 *   WARN     导航失败 / 5xx API / 控制台报错 / 空壳（body 文字 < 60 字）/
 *            被弹回登录页（token 失效）/ 未被容忍的 4xx API。
 *   回落     被 PermGate（AdminApp gate()）弹回 lastAllowed、或撞上路由别名
 *            （tournament-teams → tournaments/teams）。身份已经 /auth/me 校验过时属正常，
 *            只记 notes 不记警告；落到 /login 才算 token 失效的硬信号。
 *
 * exit code = 崩页数（CI 门直接用；PROBE_STRICT 时 = 崩页 + 警告页）。
 * 0 = 全绿。基础设施失败（无 token / 起不了浏览器）= 3，跟「崩了几页」区分开。
 * 24 条路由 → 上限 24，不会撞上 exit code 的 mod 256 回绕（>250 时截到 250）。
 *
 * 用法：
 *   node tools/loadtest/admin-probe.mjs                      # 默认打生产 + 24 路由全量
 *   node tools/loadtest/admin-probe.mjs /admin,/admin/users  # 只爬子集
 *   WEB=http://127.0.0.1:48773 LT_USER=referee LT_PASS=apexnexus2026 \
 *     node tools/loadtest/admin-probe.mjs                    # 打本地栈 + 本地账号
 *   node tools/loadtest/admin-probe.mjs --list               # 打印缺省路由表
 *
 * env / argv（argv 优先）：
 *   --web / WEB                 目标 web 裸地址，缺省 https://evo.apexcup.xyz
 *   --api / API                 后端裸地址（含 /api 前缀），缺省 <web>/api
 *   --token / PROBE_TOKEN       JWT 字面量
 *   --token-file / PROBE_TOKEN_FILE   token 文件（裸 JWT 或 {"data":{"token":...}} 都行）
 *                               缺省回落 .tmp/p100_prod_token.txt
 *   --user / LT_USER            登录名，缺省 owner（本地栈口令；打生产用 test，见 README）
 *   --pass / LT_PASS            密码，缺省 IVz0C3LrfEWeyuOu
 *   --routes / PROBE_ROUTES     逗号分隔路由（也吃 argv[2]）；单项 'all' 或缺省 = 全量
 *   --strict / PROBE_STRICT     警告也计入 exit code
 *   --settle / PROBE_SETTLE     每路由落地后静置 ms，缺省 2800（懒加载 chunk + 首屏取数）
 *   --throttle / PROBE_THROTTLE 路由间喘息 ms，缺省 0；打生产建议 800（限流 120/min/IP）
 *   --timeout / PROBE_TIMEOUT   goto 超时 ms，缺省 30000
 *   --retry / PROBE_RETRY       崩页复现确认次数，缺省 1（0 = 一次即算）
 *   --shots / PROBE_SHOTS       崩页截图 0/1，缺省 1，落 .tmp/loadtest/probe/
 *   --json / PROBE_JSON         JSON 报告落盘路径
 *   --browser / BROWSER         auto | edge | chrome | chromium，缺省 auto
 *   --headed / HEADED=1         有头（调试用）
 *   --list                      打印缺省路由表后退出 0
 *
 * token 解析顺序：字面量 → token 文件 → .tmp/loadtest/login.json → 现场登录。
 * 浏览器解析顺序（沿用 e2e-journey 惯例）：channel msedge → channel chrome →
 * 本机可执行文件 → playwright-core 自带 chromium（CI 里走这条）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const DIR = path.dirname(fileURLToPath(import.meta.url));
// 仓库根：默认从脚本位置派生（tools/loadtest → ../..），LT_ROOT 可覆盖（battery/gate 同款）。
const ROOT = process.env.LT_ROOT || path.resolve(DIR, '../..');

/* --------------------------------------------------------------- 参数解析 */

const argv = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (const a of argv) {
  const m = /^--([^=]+)(?:=([\s\S]*))?$/.exec(a);
  if (m) flags.set(m[1], m[2] === undefined ? true : m[2]);
  else positional.push(a);
}

/** argv 长参数优先，其次 env 名列表（按顺序取第一个非空），最后缺省。
 *  裸参数（--strict）返回 true，带值（--strict=true）返回字符串——
 *  所以布尔读取一律过 truthy()，字符串读取一律过 String()。 */
function pick(name, envNames = [], fallback) {
  const f = flags.get(name);
  if (f !== undefined && f !== '') return f;
  for (const e of envNames) if (process.env[e] !== undefined && process.env[e] !== '') return process.env[e];
  return fallback;
}
const truthy = (v) => v === true || v === '1' || v === 'true' || v === 'yes';
const trimSlash = (s) => String(s).replace(/\/+$/, '');
const firstLine = (s) => String(s || '').split('\n')[0].slice(0, 160);

const WEB = trimSlash(String(pick('web', ['WEB', 'PROBE_WEB'], 'https://evo.apexcup.xyz')));
const API = trimSlash(String(pick('api', ['API', 'PROBE_API'], `${WEB}/api`)));
const LT_USER = String(pick('user', ['LT_USER', 'PROBE_USER'], 'owner'));
const LT_PASS = String(pick('pass', ['LT_PASS', 'PROBE_PASS'], 'IVz0C3LrfEWeyuOu'));
const SETTLE = Number(pick('settle', ['PROBE_SETTLE'], 2800));
const NAV_TIMEOUT = Number(pick('timeout', ['PROBE_TIMEOUT'], 30000));
const CONFIRM = Number(pick('retry', ['PROBE_RETRY'], 1));
// 路由间喘息 ms：生产限流器 120/min/IP，24 条路由 × 每页 5~8 个 API 调用刚好贴着额度，
// 连跑两轮就能把配额烧穿（P100 复验实测满屏 429）。429 本身在容忍名单里不计门，
// 但要给限流器留窗口，打生产建议 800。
const THROTTLE = Number(pick('throttle', ['PROBE_THROTTLE'], 0));
const SHOTS = truthy(pick('shots', ['PROBE_SHOTS'], true));
const STRICT = truthy(pick('strict', ['PROBE_STRICT'], false));
const HEADED = truthy(pick('headed', ['HEADED'], false));
const BROWSER = String(pick('browser', ['BROWSER'], 'auto')).toLowerCase();
const SHOTS_DIR = String(pick('shots-dir', ['PROBE_SHOTS_DIR'], `${ROOT}/.tmp/loadtest/probe`));
const JSON_OUT = String(pick('json', ['PROBE_JSON'], `${ROOT}/.tmp/loadtest/results/admin-probe.json`));
// 429 = 限流器在工作，不是页面崩（单浏览器走 24 条路由也会碰 SSE 轮询限流）。
const TOLERATE = new Set(String(pick('tolerate', ['PROBE_TOLERATE_STATUS'], '429')).split(',').map((s) => s.trim()).filter(Boolean));

/** 缺省 24 条 admin 路由（P100 探针原班路由表，顺序即爬序）。 */
const DEFAULT_ROUTES = [
  '/admin', '/admin/tournaments', '/admin/teams', '/admin/registrations', '/admin/users',
  '/admin/admins', '/admin/feedback', '/admin/announcements', '/admin/news', '/admin/analytics',
  '/admin/elo', '/admin/penalties', '/admin/appeals', '/admin/applications', '/admin/audit',
  '/admin/backup', '/admin/casual-votes', '/admin/design', '/admin/settings', '/admin/ep',
  '/admin/shop', '/admin/player-stats', '/admin/updates', '/admin/tournament-teams',
];

function normalizeRoute(raw) {
  let r = String(raw).trim();
  if (!r) return '';
  if (r === 'all' || r === '*') return ''; // 占位，交给全量展开
  if (!r.startsWith('/')) r = `/admin/${r}`; // 允许裸写 tournaments → /admin/tournaments
  return r.replace(/\/{2,}/g, '/');
}
const rawRouteArg = String(pick('routes', ['PROBE_ROUTES'], positional[0] || ''));
const RAW_LIST = rawRouteArg.split(',').map(normalizeRoute).filter(Boolean);
const ROUTES = RAW_LIST.length ? [...new Set(RAW_LIST)] : DEFAULT_ROUTES;

if (flags.has('list')) {
  console.log(`缺省 ${DEFAULT_ROUTES.length} 条路由（--routes / PROBE_ROUTES 覆盖）：\n`);
  for (const r of DEFAULT_ROUTES) console.log(`  ${r}`);
  process.exit(0);
}

/* ------------------------------------------------------------------ 着色 */

const c = {
  dim: (s) => `\u001b[2m${s}\u001b[0m`,
  red: (s) => `\u001b[31m${s}\u001b[0m`,
  green: (s) => `\u001b[32m${s}\u001b[0m`,
  yellow: (s) => `\u001b[33m${s}\u001b[0m`,
  bold: (s) => `\u001b[1m${s}\u001b[0m`,
};
const color = process.stdout.isTTY && process.env.NO_COLOR === undefined
  ? c
  : { dim: (s) => s, red: (s) => s, green: (s) => s, yellow: (s) => s, bold: (s) => s };

/* ------------------------------------------------------- playwright-core */

const dirExists = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const fileExists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const safeReaddir = (d) => { try { return fs.readdirSync(d); } catch { return []; } };

function findPlaywrightCore() {
  const bases = [];
  const add = (dir) => { if (dir && dirExists(dir)) bases.push(dir); };
  if (process.env.PLAYWRIGHT_CORE) {
    const raw = path.resolve(process.env.PLAYWRIGHT_CORE);
    if (fileExists(raw)) return raw;
    add(raw);
    add(path.join(raw, 'node_modules'));
  }
  add(path.join(ROOT, '.tmp', 'probe', 'node_modules')); // CI 里探针自装的依赖
  add(path.join(ROOT, 'frontend', 'node_modules'));      // 本地开发栈
  add(path.join(ROOT, 'node_modules'));
  for (const cache of [path.join(os.homedir(), '.npm', '_npx'), path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx')]) {
    if (!dirExists(cache)) continue;
    for (const entry of safeReaddir(cache)) add(path.join(cache, entry, 'node_modules'));
  }
  try {
    add(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim());
  } catch { /* 没 npm 就换下一个 */ }
  for (const base of bases) {
    try { return require.resolve('playwright-core', { paths: [base] }); } catch { /* 换下一个 */ }
  }
  return null;
}

function browserExecutables() {
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const list = [];
  if (win) {
    for (const root of [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean)) {
      list.push({ label: 'Edge', exe: path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe') });
      list.push({ label: 'Chrome', exe: path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') });
    }
  } else if (mac) {
    list.push({ label: 'Edge', exe: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' });
    list.push({ label: 'Chrome', exe: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  } else {
    for (const exe of ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium']) {
      for (const dir of ['/usr/bin', '/usr/local/bin', '/snap/bin']) list.push({ label: exe, exe: path.join(dir, exe) });
    }
  }
  return list.filter((i) => fileExists(i.exe));
}

async function launchBrowser(chromium) {
  const byChannel = {
    edge: [{ label: 'Edge (channel=msedge)', options: { channel: 'msedge' } }],
    chrome: [{ label: 'Chrome (channel=chrome)', options: { channel: 'chrome' } }],
    chromium: [{ label: 'bundled chromium', options: {} }],
  };
  const attempts = BROWSER in byChannel
    ? byChannel[BROWSER]
    : [
        { label: 'Edge (channel=msedge)', options: { channel: 'msedge' } },
        { label: 'Chrome (channel=chrome)', options: { channel: 'chrome' } },
        ...browserExecutables().map((i) => ({ label: `${i.label} (${i.exe})`, options: { executablePath: i.exe } })),
        { label: 'bundled chromium', options: {} },
      ];
  const errs = [];
  for (const a of attempts) {
    try {
      return { browser: await chromium.launch({ headless: !HEADED, args: ['--no-sandbox'], ...a.options }), label: a.label };
    } catch (err) {
      errs.push(`${a.label}: ${firstLine(err.message || String(err))}`);
    }
  }
  throw new Error(`起不了浏览器：\n  - ${errs.join('\n  - ')}`);
}

/* ------------------------------------------------------------------- token */

/** token 文件既吃裸 JWT 也吃 battery 那种登录响应 JSON（{"data":{"token":...}}）。 */
function tokenFromFile(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      return j?.data?.token || j?.token || j?.data?.accessToken || '';
    } catch { return ''; }
  }
  return raw.split('\n')[0].trim();
}

async function loginAndGetToken() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: LT_USER, password: LT_PASS }),
  });
  const j = await res.json().catch(() => null);
  const token = j?.data?.token || j?.token || '';
  if (!token) throw new Error(`登录 ${LT_USER} 拿不到 token（HTTP ${res.status}）：${JSON.stringify(j).slice(0, 200)}`);
  return token;
}

async function resolveToken() {
  const literal = pick('token', ['PROBE_TOKEN'], '');
  if (literal) return { token: literal, source: '字面量' };

  const fileArg = pick('token-file', ['PROBE_TOKEN_FILE'], '');
  const candidates = fileArg ? [path.resolve(ROOT, fileArg)] : [
    path.join(ROOT, '.tmp', 'p100_prod_token.txt'),        // P100 现场那份
    path.join(ROOT, '.tmp', 'loadtest', 'login.json'),     // battery 惯例位置
  ];
  for (const f of candidates) {
    if (!fileExists(f)) continue;
    const t = tokenFromFile(f);
    if (t) return { token: t, source: path.relative(ROOT, f).replace(/\\/g, '/') };
  }
  try {
    return { token: await loginAndGetToken(), source: `现场登录 ${LT_USER}@${WEB}` };
  } catch (err) {
    throw new Error(`没有 token 也登录失败：${firstLine(err.message)}\n  给 --token / --token-file，或 LT_USER + LT_PASS`);
  }
}

/* -------------------------------------------------------------- 单路由爬取 */

const consoleErrors = [];
const pageErrors = [];
const apiFails = [];

function attachWatchers(page) {
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => pageErrors.push(firstLine(e.message || String(e))));
  page.on('response', (r) => {
    const url = r.url();
    if (!url.includes('/api/')) return;
    const status = r.status();
    if (status < 400) return;
    apiFails.push({ status, url: url.replace(/^https?:\/\/[^/]+/, '') });
  });
}

/** 边界卡片体检：返回 {message, bodyText} 或 null。h1「页面加载失败」是判据锚点。 */
function readBoundary(page) {
  return page.evaluate(() => {
    const h1 = [...document.querySelectorAll('h1')].find((e) => (e.textContent || '').includes('页面加载失败'));
    if (!h1) return null;
    const pre = h1.closest('div')?.querySelector('pre');
    return {
      message: (pre?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 300),
      bodyText: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length,
    };
  }).catch(() => null);
}

/** 走一条路由，返回观测行。 */
async function crawlRoute(page, route, authOk) {
  consoleErrors.length = 0;
  pageErrors.length = 0;
  apiFails.length = 0;
  const t0 = Date.now();
  let navError = '';
  let httpStatus = null;
  const res = await page.goto(`${WEB}${route}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
    .catch((e) => { navError = firstLine(e.message); return null; });
  httpStatus = res ? res.status() : null;
  await page.waitForTimeout(SETTLE);

  const landed = await page.evaluate(() => ({ path: location.pathname, text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length }))
    .catch(() => ({ path: route, text: 0 }));
  const boundary = await readBoundary(page);

  const api4xx = apiFails.filter((f) => f.status < 500 && !TOLERATE.has(String(f.status)));
  const api5xx = apiFails.filter((f) => f.status >= 500);
  const redirected = landed.path.replace(/\/+$/, '') !== route.replace(/\/+$/, '');

  const row = {
    route,
    ms: Date.now() - t0,
    http: httpStatus,
    nav: navError,
    crash: null,
    bounce: '',
    notes: [],
    reasons: [],
    api: apiFails.map((f) => `${f.status} ${f.url}`),
    console: [...consoleErrors.slice(0, 3), ...pageErrors.slice(0, 3).map((e) => `PAGE: ${e}`)],
  };

  if (boundary) row.crash = { message: boundary.message, bodyText: boundary.bodyText };
  if (navError) row.reasons.push(`导航失败 ${navError}`);
  if (httpStatus && httpStatus >= 400) row.reasons.push(`文档 HTTP ${httpStatus}`);
  // 回落三分类：登录页 = token 真失效（硬信号）；/admin/* 且身份已校验 = PermGate
  // 把没权限的路由弹回 lastAllowed（AdminApp gate() 的设计行为）或路由别名（如
  // tournament-teams → tournaments/teams），记 notes 不记警告；其余才是「路由不存在」。
  if (redirected) {
    const landedPath = landed.path.replace(/\/+$/, '');
    // 登录页 = token 真失效（开局就失效，或 24 条爬到一半过期——生产 JWT 有 TTL）。
    if (/^\/(login|signin|auth)/i.test(landedPath)) {
      row.reasons.push(`被弹回登录页 ${landedPath}（token 失效 / 爬取途中过期）`);
    } else if (authOk && landedPath.startsWith('/admin')) {
      row.bounce = landedPath;
      row.notes.push(`权限/别名回落 → ${landedPath}`);
    } else row.reasons.push(`回落到 ${landedPath}（token 失效 / 路由不存在）`);
  }
  if (!boundary && !row.nav && landed.text < 60) row.reasons.push(`空壳 ${landed.text} 字`);
  if (api5xx.length) row.reasons.push(`API 5xx ×${api5xx.length}`);
  if (api4xx.length) row.reasons.push(`API 4xx ×${api4xx.length}`);
  if (consoleErrors.length || pageErrors.length) row.reasons.push(`控制台 ×${consoleErrors.length + pageErrors.length}`);
  return row;
}

/** 崩页复现确认：重走一次，边界还在才算真崩（滤掉旧 chunk 假崩）。 */
async function confirmCrash(page, route) {
  let reproduced = 0;
  for (let i = 0; i < CONFIRM; i++) {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT }).catch(() => {});
    await page.waitForTimeout(SETTLE);
    if (await readBoundary(page)) reproduced++;
  }
  return reproduced;
}

/* --------------------------------------------------------------------- 主体 */

function pad(s, n) { return String(s).padEnd(n); }
function slug(route) { return route.replace(/^\//, '').replace(/[\\/]+/g, '_') || 'root'; }

const started = Date.now();
let exitCode = 3; // 基础设施失败的兜底
let authOk = false; // /auth/me 校验过身份 → 回落可以判成 PermGate 而不是 token 失效

try {
  const pw = findPlaywrightCore();
  if (!pw) throw new Error('找不到 playwright-core——npm i playwright-core（或 CI 装进 .tmp/probe）');
  const { chromium } = require(pw);

  const { token, source } = await resolveToken();
  const me = await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()).catch(() => null);
  const user = me?.data?.user || me?.data || null;
  const roles = user?.roles || (user?.role ? [user.role] : []);
  const identity = user ? `${user.username || user.login || '?'}${roles.length ? `(${[].concat(roles).join(',')})` : ''}` : '身份未知';
  authOk = Boolean(user);
  console.log(color.bold('ApexNexus admin 爬崩探针'));
  console.log(`  web    ${WEB}`);
  console.log(`  api    ${API}`);
  console.log(`  身份   ${identity}`);
  console.log(`  token  ${source}（${token.length} 字符）`);
  console.log(`  路由   ${ROUTES.length} 条 · 静置 ${SETTLE}ms · 喘息 ${THROTTLE}ms · 复现确认 ${CONFIRM} 次 · strict=${STRICT ? 'on' : 'off'}`);
  console.log('');

  const { browser, label } = await launchBrowser(chromium);
  console.log(`  浏览器 ${label}\n`);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // 注入登录态：apexnexus.auth = {token, user}（前端 useAuth 的持久化键）。
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('apexnexus.auth', JSON.stringify({ token: t, user: u }));
  }, [token, user || {}]);
  const page = await ctx.newPage();
  attachWatchers(page);

  // 预热：先把主 bundle 和公共 chunk 拉下来，免得第一条路由的耗时全记在 chunk 下载上。
  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT }).catch(() => {});
  await page.waitForTimeout(Math.min(SETTLE, 2000));

  const rows = [];
  for (const route of ROUTES) {
    const row = await crawlRoute(page, route, authOk);
    if (row.crash && CONFIRM > 0) row.reproduced = await confirmCrash(page, route);
    else row.reproduced = row.crash ? 1 : 0;
    if (row.crash && CONFIRM > 0 && row.reproduced === 0) {
      row.crash.flaky = true;
      row.reasons.push('边界卡片一闪（未复现，按旧 chunk 假崩处理）');
    }
    rows.push(row);

    const hard = Boolean(row.crash) && !(row.crash?.flaky && CONFIRM > 0);
    const soft = !hard && row.reasons.length > 0;
    const mark = hard ? color.red('💥 CRASH') : soft ? color.yellow('⚠ WARN ') : row.notes.length ? color.dim('· 回落 ') : color.dim('· ok   ');
    const detail = hard
      ? (row.crash.message || '（无 message）').slice(0, 70)
      : (row.reasons.length ? row.reasons.slice(0, 2).join(' | ') : row.notes.join(' | ')).slice(0, 70);
    console.log(`${mark} ${pad(row.route, 26)} ${pad(((row.ms / 1000).toFixed(1) + 's'), 6)} ${detail}`);

    if (hard && SHOTS) {
      try {
        fs.mkdirSync(SHOTS_DIR, { recursive: true });
        const shot = path.join(SHOTS_DIR, `${slug(row.route)}.png`);
        await page.screenshot({ path: shot, fullPage: false });
        row.shot = shot;
        console.log(color.dim(`         截图 ${path.relative(ROOT, shot).replace(/\\/g, '/')}`));
      } catch { /* 截图失败不拖垮整轮 */ }
    }
    for (const line of row.api.slice(0, 3)) if (!row.api.every((x) => TOLERATE.has(x.split(' ')[0]))) {
      console.log(color.dim(`         api ${line}`));
    }
    if (THROTTLE > 0) await page.waitForTimeout(THROTTLE);
  }
  await browser.close();

  /* -------------------------------------------------------------- 汇总 */

  const crashed = rows.filter((r) => r.crash && !(r.crash.flaky && CONFIRM > 0));
  const flaky = rows.filter((r) => r.crash?.flaky);
  const degraded = rows.filter((r) => !crashed.includes(r) && r.reasons.length > 0);
  const bounced = rows.filter((r) => r.bounce && !crashed.includes(r) && !r.reasons.length);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const failedRoutes = crashed.map((r) => r.route);

  console.log('');
  console.log(color.bold('—— 汇总 ——'));
  console.log(`路由 ${rows.length} · 崩 ${crashed.length}${flaky.length ? `（+${flaky.length} 一闪）` : ''} · 警告 ${degraded.length} · 回落 ${bounced.length} · 用时 ${secs}s`);
  console.log(`判据 边界卡片「页面加载失败」${STRICT ? ' · strict（警告计入 exit）' : ''}`);
  if (crashed.length) {
    console.log('');
    for (const r of crashed) console.log(`  💥 ${r.route} — ${(r.crash.message || '').slice(0, 120)}`);
  }
  if (degraded.length) {
    console.log('');
    for (const r of degraded) console.log(`  ⚠ ${r.route} — ${r.reasons.join(' | ').slice(0, 140)}`);
  }
  if (bounced.length) {
    console.log('');
    console.log(color.dim(`  回落 ${bounced.length} 条（PermGate 把无权限路由弹回 lastAllowed / 路由别名，账号减权时属正常）：`));
    for (const r of bounced) console.log(color.dim(`    · ${r.route} → ${r.bounce}`));
  }

  const report = {
    web: WEB, api: API, identity, tokenSource: source, browser: label,
    routes: rows.length, settleMs: SETTLE, confirm: CONFIRM, strict: STRICT,
    crashed: crashed.length, flaky: flaky.length, degraded: degraded.length, bounced: bounced.length, secs: Number(secs),
    failedRoutes, degradedRoutes: degraded.map((r) => r.route), bouncedRoutes: bounced.map((r) => r.route), rows,
  };
  try {
    fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
    fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2));
    console.log('');
    console.log(color.dim(`报告 ${path.relative(ROOT, JSON_OUT).replace(/\\/g, '/')}`));
  } catch { /* 落盘失败不改判定 */ }

  // CI：崩页明细进 step summary（smoke.yml 的 python 段在这里由脚本自己写）。
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      '## admin 爬崩探针', '',
      `- 目标 ${WEB} · 身份 ${identity} · 浏览器 ${label}`,
      `- 路由 **${rows.length}** · 崩 **${crashed.length}** · 警告 **${degraded.length}** · 回落 ${bounced.length} · ${secs}s`,
      '', '| 路由 | 状态 | API | 控制台 | 耗时 |', '|---|---|---|---|---|',
    ];
    for (const r of rows) {
      const hard = crashed.includes(r);
      const state = hard ? '💥 崩' : r.reasons.length ? '⚠ 警告' : r.bounce ? '· 回落' : '✅';
      lines.push(`| ${r.route} | ${state} | ${r.api.length} | ${r.console.length} | ${(r.ms / 1000).toFixed(1)}s |`);
    }
    for (const r of crashed) lines.push('', `- 💥 \`${r.route}\`：${(r.crash.message || '').slice(0, 200)}`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }

  exitCode = Math.min(250, crashed.length + (STRICT ? degraded.length : 0));
  console.log(`exit=${exitCode}${exitCode === 0 ? ' 🟢 全绿' : failedRoutes.length ? ` · 崩页 ${failedRoutes.join(', ')}` : ''}`);
} catch (err) {
  const msg = String(err?.message || err);
  console.error(color.red('\n探针跑不起来（exit 3，跟「崩了几页」区分开）：'));
  console.error(msg);
  exitCode = 3;
}

// 收尾：exit code = 崩页数。走 exitCode 而不是直接 process.exit()——
// Windows 上 process.exit() 撞上正在关的 handle（playwright 的浏览器子进程、
// npm root -g 的 exec）会 libuv fastfail：`Assertion failed:
// !(handle->flags & UV_HANDLE_CLOSING)` → 0xC0000409，CI 里表现为「红了但日志截断」。
// 500ms 兜底 exit 只负责「浏览器没关干净挂住」这一种情况。
process.exitCode = exitCode;
const bail = setTimeout(() => process.exit(exitCode), 500);
bail.unref();
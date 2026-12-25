#!/usr/bin/env node
/**
 * ApexNexus 用户旅程 E2E（Playwright-core + 本机 Edge/Chrome）
 *
 * 与 e2e-smoke 的分工：smoke 管「页面还能不能打开」（逐路由可达性），
 * 本脚本管「用户走不走得通」——一个登录会话串起真实交互链：
 *
 *   登录 → 赛事列表 → 赛事详情 → 收藏/取消收藏 → 战队名录 → 战队详情
 *   → 后台仪表盘 → 组织者工作台（P43 批量视图的浏览器级回归）
 *   → 移动端 390 抽查（列表 → 详情）
 *
 * 每步收集 pageerror 与 5xx；断言失败只记当前步，不中断整条旅程
 * （后面的步骤尽量降级继续，最大化一次运行的诊断面）。
 *
 * 用法：
 *   node frontend/scripts/e2e-journey.mjs
 *   WEB=http://127.0.0.1:48773 E2E_USER=referee E2E_PASS=apexnexus2026 node ...
 *
 * 环境变量：
 *   WEB / BROWSER / HEADED / E2E_TIMEOUT_MS   同 e2e-smoke
 *   E2E_USER / E2E_PASS   登录账号，默认 referee / apexnexus2026
 */
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

const WEB = (process.env.WEB || "http://127.0.0.1:48773").replace(/\/+$/, "");
const BROWSER = (process.env.BROWSER || "auto").toLowerCase();
const HEADLESS = process.env.HEADED !== "1";
const TIMEOUT = Number(process.env.E2E_TIMEOUT_MS || 20000);
const NAV_TIMEOUT = Math.max(TIMEOUT, 25000);
const API = (process.env.API || "http://127.0.0.1:48880").replace(/\/+$/, "");
const E2E_USER = process.env.E2E_USER || "referee";
const E2E_PASS = process.env.E2E_PASS || "apexnexus2026";

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

/* ------------------------------------------------------------------ 工具 */

const c = {
  dim: (s) => `\u001b[2m${s}\u001b[0m`,
  red: (s) => `\u001b[31m${s}\u001b[0m`,
  green: (s) => `\u001b[32m${s}\u001b[0m`,
  bold: (s) => `\u001b[1m${s}\u001b[0m`,
};
const color = process.stdout.isTTY
  ? c
  : { dim: (s) => s, red: (s) => s, green: (s) => s, bold: (s) => s };

function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function findPlaywrightCore() {
  const require = createRequire(import.meta.url);
  const bases = [];
  const add = (dir) => {
    if (dir && dirExists(dir)) bases.push(dir);
  };
  if (process.env.PLAYWRIGHT_CORE) {
    const raw = path.resolve(process.env.PLAYWRIGHT_CORE);
    if (fileExists(raw) && /\.(c?js|mjs)$/.test(raw)) return raw;
    add(raw);
    add(path.join(raw, "node_modules"));
  }
  add(path.join(here, "..", "node_modules"));
  add(path.join(repoRoot, "node_modules"));
  add(path.join(repoRoot, ".tmp", "e2e", "node_modules"));
  const npxRoot = path.join(os.homedir(), ".npm", "_npx");
  if (dirExists(npxRoot)) {
    for (const entry of safeReaddir(npxRoot)) {
      const nm = path.join(npxRoot, entry, "node_modules");
      if (dirExists(path.join(nm, "playwright-core"))) bases.push(nm);
    }
  }
  const localNpx = path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx");
  if (localNpx && dirExists(localNpx)) {
    for (const entry of safeReaddir(localNpx)) {
      const nm = path.join(localNpx, entry, "node_modules");
      if (dirExists(path.join(nm, "playwright-core"))) bases.push(nm);
    }
  }
  try {
    const root = execFileSync("npm", ["root", "-g"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15000,
    }).trim();
    add(root);
  } catch {
    /* 忽略 */
  }
  for (const base of bases) {
    try {
      return require.resolve("playwright-core", { paths: [base] });
    } catch {
      /* 换下一个 */
    }
  }
  return null;
}

function browserExecutables() {
  const win = process.platform === "win32";
  const mac = process.platform === "darwin";
  const list = [];
  if (win) {
    const roots = [process.env["PROGRAMFILES(X86)"], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      list.push({ label: "Edge", path: path.join(root, "Microsoft", "Edge", "Application", "msedge.exe") });
      list.push({ label: "Chrome", path: path.join(root, "Google", "Chrome", "Application", "chrome.exe") });
    }
  } else if (mac) {
    list.push({ label: "Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" });
    list.push({ label: "Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
  } else {
    for (const exe of ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium"]) {
      for (const dir of ["/usr/bin", "/usr/local/bin", "/snap/bin"]) {
        list.push({ label: exe, path: path.join(dir, exe) });
      }
    }
  }
  return list.filter((item) => fileExists(item.path));
}

async function launchBrowser(chromium) {
  const attempts = [];
  if (BROWSER === "auto") {
    attempts.push({ label: "Edge (channel=msedge)", options: { channel: "msedge" } });
    attempts.push({ label: "Chrome (channel=chrome)", options: { channel: "chrome" } });
  } else if (BROWSER === "edge") {
    attempts.push({ label: "Edge (channel=msedge)", options: { channel: "msedge" } });
  } else if (BROWSER === "chrome") {
    attempts.push({ label: "Chrome (channel=chrome)", options: { channel: "chrome" } });
  } else {
    throw new Error(`BROWSER=${BROWSER} 不支持，可选 auto / edge / chrome`);
  }
  for (const exe of browserExecutables()) {
    attempts.push({ label: `${exe.label} (${exe.path})`, options: { executablePath: exe.path } });
  }
  const errors = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch({ headless: HEADLESS, args: ["--no-sandbox"], ...attempt.options });
      return { browser, label: attempt.label };
    } catch (err) {
      errors.push(`${attempt.label}: ${String(err.message || err).split("\n")[0]}`);
    }
  }
  throw new Error(`无法启动 Edge/Chrome：\n  - ${errors.join("\n  - ")}`);
}

function shortUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.pathname}${u.search}`;
  } catch {
    return raw;
  }
}

/**
 * 打开一个卡片链接。优先真点击（旅程要的就是交互），但列表页有 SSE
 * 实时刷新，元素会在点击动作判定前被 React 重渲染打 detached——
 * 10 秒点不上就降级读 href 直接 goto，结果等价、不再 flakes。
 */
async function openCardLink(page, locator) {
  try {
    await locator.click({ timeout: 10000 });
  } catch {
    const href = await locator.getAttribute("href");
    if (!href) throw new Error("卡片链接没有 href");
    await page.goto(new URL(href, WEB).href, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
  }
}

/** 步骤观测器：pageerror + 5xx 收集，按步清零。 */
function attachWatchers(page, state) {
  page.on("pageerror", (err) => state.pageErrors.push(String(err.message || err).split("\n")[0]));
  page.on("response", (res) => {
    const status = res.status();
    if (status >= 500) state.http5xx.push(`${status} ${res.request().method()} ${shortUrl(res.url())}`);
  });
}

function resetWatchers(state) {
  state.pageErrors.length = 0;
  state.http5xx.length = 0;
}

function takeWatchers(state) {
  return { pageErrors: [...state.pageErrors], http5xx: [...state.http5xx] };
}

/* ------------------------------------------------------------------ 步骤 */

/** 每个步骤返回 { name, problems, pageErrors, http5xx }；problems 空 = 过。 */

async function stepLogin(page, state) {
  const name = "登录（referee）";
  resetWatchers(state);
  const problems = [];
  try {
    await page.goto(`${WEB}/login`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    const loginInput = page.locator('input[type="text"]').first();
    const pwInput = page.locator('input[type="password"]').first();
    await loginInput.waitFor({ state: "visible", timeout: TIMEOUT });
    await loginInput.fill(E2E_USER);
    await pwInput.fill(E2E_PASS);
    await page.locator('button[type="submit"]').first().click();
    // 登录成功离开 /login（React Router 客户端跳转）。
    await page.waitForFunction(() => !location.pathname.startsWith("/login"), null, { timeout: TIMEOUT });
    const finalPath = new URL(page.url()).pathname;
    if (finalPath.startsWith("/login")) problems.push("提交后仍停在 /login");
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, ...takeWatchers(state) };
}

async function stepTournamentDetail(page, state) {
  const name = "赛事列表 → 详情";
  resetWatchers(state);
  const problems = [];
  let detailPath = null;
  try {
    await page.goto(`${WEB}/tournaments`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    const card = page.locator('a[href*="/tournaments/"]').first();
    await card.waitFor({ state: "visible", timeout: TIMEOUT });
    await openCardLink(page, card);
    await page.waitForFunction(() => /\/tournaments\/[^/]+$/.test(location.pathname), null, { timeout: TIMEOUT });
    detailPath = new URL(page.url()).pathname;
    await page.locator("h1:visible").first().waitFor({ state: "visible", timeout: TIMEOUT });
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, detailPath, ...takeWatchers(state) };
}

async function stepFavoriteToggle(page, state) {
  const name = "收藏 → 取消收藏（来回）";
  resetWatchers(state);
  const problems = [];
  try {
    const favBtn = page.locator('button[aria-label="收藏赛事"]').first();
    const unfavBtn = page.locator('button[aria-label="取消收藏"]').first();
    // 收藏按钮在页头粘性区，hit-test 可能被遮挡元素拦住——
    // 常规 click 8 秒点不上就 evaluate 程序化点击（绕过 hit-test）。
    const tap = async (locator) => {
      await locator.waitFor({ state: "visible", timeout: TIMEOUT });
      try {
        await locator.click({ timeout: 8000 });
      } catch {
        await locator.evaluate((el) => el.click());
      }
    };
    await tap(favBtn);
    await unfavBtn.waitFor({ state: "visible", timeout: TIMEOUT });
    await tap(unfavBtn);
    await favBtn.waitFor({ state: "visible", timeout: TIMEOUT });
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, ...takeWatchers(state) };
}

async function stepTeamDetail(page, state) {
  const name = "战队名录 → 详情";
  resetWatchers(state);
  const problems = [];
  try {
    await page.goto(`${WEB}/teams`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    const card = page.locator('a[href*="/teams/"]').first();
    await card.waitFor({ state: "visible", timeout: TIMEOUT });
    await openCardLink(page, card);
    await page.waitForFunction(() => /\/teams\/[^/]+$/.test(location.pathname), null, { timeout: TIMEOUT });
    await page.locator("h1:visible").first().waitFor({ state: "visible", timeout: TIMEOUT });
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, ...takeWatchers(state) };
}

async function stepAdminDashboard(page, state) {
  const name = "后台仪表盘（会话保持）";
  resetWatchers(state);
  const problems = [];
  try {
    await page.goto(`${WEB}/admin`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    // 已登录：不该被弹回 /login。
    await page.waitForTimeout(1200);
    const finalPath = new URL(page.url()).pathname;
    if (finalPath.startsWith("/login")) problems.push("已登录却被弹回 /login");
    await page.locator("h1:visible, h2:visible").first().waitFor({ state: "visible", timeout: TIMEOUT });
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, ...takeWatchers(state) };
}

async function stepOrganizer(page, state) {
  const name = "组织者工作台（P43 批量视图回归）";
  resetWatchers(state);
  const problems = [];
  try {
    await page.goto(`${WEB}/organizer`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1200);
    const finalPath = new URL(page.url()).pathname;
    if (finalPath.startsWith("/login")) problems.push("已登录却被弹回 /login");
    // 工作台至少渲染出标题或空态/列表容器——不要求具体场次（数据面随环境）。
    const hasContent =
      (await page.locator("h1:visible, h2:visible").count()) > 0 ||
      (await page.locator('a[href*="/tournaments/"]').count()) > 0;
    if (!hasContent) problems.push("工作台没有可见内容（标题/列表都没有）");
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P53：组织者申办赛事全链路——入口 → 弹窗填表 → 创建 → 列表可见 → API 清理。 */
async function stepOrganizerCreate(page, state) {
  const name = "组织者申办赛事（P53）";
  resetWatchers(state);
  const problems = [];
  const title = "Journey 触达杯 P53";
  let createdId = "";
  try {
    await page.goto(`${WEB}/organizer`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1200);
    const entry = page.locator('button:has-text("申办赛事"), a:has-text("申办赛事")').first();
    if ((await entry.count()) === 0) {
      problems.push("工作台找不到「申办赛事」入口");
      return { name, problems, ...takeWatchers(state) };
    }
    // 工作台按钮被持续 re-render 挪位（live 指示器），actionability 的
    // stable 检查永远不过——JS 派发 click 绕开坐标。
    await entry.evaluate((el) => el.click());
    const titleInput = page.locator("#create-title");
    await titleInput.waitFor({ state: "visible", timeout: TIMEOUT });
    await titleInput.fill(title);
    // 创建响应抓 id（清理用）。
    const [resp] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes("/organizer/tournaments") && r.request().method() === "POST",
        { timeout: TIMEOUT },
      ),
      page.locator('button:has-text("创建并开放报名")').evaluate((el) => el.click()),
    ]);
    const body = await resp.json().catch(() => null);
    createdId = body?.data?.id || "";
    if (!createdId) problems.push(`创建响应没有 id（http ${resp.status()}）`);
    // 列表 invalidate 后重取：标题应出现。
    await page.waitForTimeout(1500);
    if ((await page.locator(`text=${title}`).count()) === 0) {
      problems.push("列表没出现新建赛事");
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  // 清理：referee 是 admin，走后台删除（失败只留残局不判负——下轮清残 SQL 兜底）。
  if (createdId) {
    try {
      const login = await fetch(`${API}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: E2E_USER, password: E2E_PASS }),
      });
      const token = (await login.json())?.data?.token || "";
      if (token) {
        await fetch(`${API}/api/admin/tournaments/${createdId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    } catch {
      /* 清理失败不判负 */
    }
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P57：通知铃铛全链路——API 自触达（建赛 → 自收藏 → 改期）→
 *  浏览器开铃铛下拉断言「你收藏的赛事时间变了」+ 未读徽标。
 *  单会话设计：referee 既是组织者也是收藏者，不需要第二个浏览器。 */
async function stepNotifyBell(page, state) {
  const name = "通知铃铛：改期触达（P57）";
  resetWatchers(state);
  const problems = [];
  const title = "Journey 触达杯 P57";
  let tid = "";
  let token = "";
  const H = (tk) => ({ "Content-Type": "application/json", Authorization: `Bearer ${tk}` });
  try {
    // API 相：token 直接从浏览器会话取（stepLogin 已登录）——API 再登一次
    // 会撞登录限流（P52 冒烟同款坑），localStorage 里就躺着。
    token = await page.evaluate(() => {
      try {
        return JSON.parse(window.localStorage.getItem("apexnexus.auth") || "{}").token || "";
      } catch {
        return "";
      }
    });
    if (!token) problems.push("浏览器会话里拿不到 token");
    const startsAt = new Date(Date.now() + 3 * 86400_000).toISOString();
    const create = await fetch(`${API}/api/organizer/tournaments`, {
      method: "POST", headers: H(token),
      body: JSON.stringify({ title, startsAt }),
    });
    tid = (await create.json().catch(() => null))?.data?.id || "";
    if (!tid) problems.push(`建赛失败 http ${create.status()}`);
    // 先发布再改期：P54 触达只认「已公开的赛事」（草稿改期不打扰）。
    await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ status: "registering" }),
    });
    await fetch(`${API}/api/tournaments/${tid}/favorite`, {
      method: "PUT", headers: H(token), body: JSON.stringify({ favorited: true }),
    });
    const newAt = new Date(Date.now() + 5 * 86400_000).toISOString();
    const resched = await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ startsAt: newAt }),
    });
    if (resched.status !== 200) problems.push(`改期 http ${resched.status()}`);
    // 浏览器相：铃铛下拉里应出现这条通知（SSE 秒推或开下拉时拉取）。
    await page.goto(`${WEB}/tournaments`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1500);
    const bell = page.locator('button[aria-label^="通知中心"]').first();
    if ((await bell.count()) === 0) {
      problems.push("顶栏没有通知铃铛");
    } else {
      await bell.evaluate((el) => el.click());
      await page.waitForTimeout(1200);
      const hit = await page.locator(`text=${title}`).count();
      if (hit === 0) problems.push("铃铛下拉里没有找到改期通知");
      const label = await bell.getAttribute("aria-label");
      if (!label || !label.includes("未读")) problems.push(`铃铛没有未读徽标（aria-label=${label}）`);
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  // 清理：删赛事（通知行留着无害——断言按标题唯一，不靠计数）。
  if (tid && token) {
    try {
      await fetch(`${API}/api/admin/tournaments/${tid}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
    } catch { /* 清理失败不判负 */ }
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P64：触达历史面板——API 自触达（建赛 → 发布 → 自收藏 → 改期，
 *  产生 1 条 favorite_time_changed 且挂 tournament_id）→ 浏览器开工作台
 *  「触达历史」面板断言「触达总数 1」+「改期触达 × 1」徽章。 */
async function stepReachHistory(page, state) {
  const name = "触达历史面板（P64）";
  resetWatchers(state);
  const problems = [];
  const title = "Journey 触达杯 P64";
  let tid = "";
  let token = "";
  const H = (tk) => ({ "Content-Type": "application/json", Authorization: `Bearer ${tk}` });
  try {
    // token 从浏览器会话取（P57 同款——API 再登会撞登录限流）。
    token = await page.evaluate(() => {
      try {
        return JSON.parse(window.localStorage.getItem("apexnexus.auth") || "{}").token || "";
      } catch {
        return "";
      }
    });
    if (!token) problems.push("浏览器会话里拿不到 token");
    const startsAt = new Date(Date.now() + 3 * 86400_000).toISOString();
    const create = await fetch(`${API}/api/organizer/tournaments`, {
      method: "POST", headers: H(token),
      body: JSON.stringify({ title, startsAt }),
    });
    tid = (await create.json().catch(() => null))?.data?.id || "";
    if (!tid) problems.push(`建赛失败 http ${create.status()}`);
    // 先发布再收藏再改期：改期触达只认已公开赛事的收藏者。
    await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ status: "registering" }),
    });
    await fetch(`${API}/api/tournaments/${tid}/favorite`, {
      method: "PUT", headers: H(token), body: JSON.stringify({ favorited: true }),
    });
    const newAt = new Date(Date.now() + 5 * 86400_000).toISOString();
    const resched = await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ startsAt: newAt }),
    });
    if (resched.status !== 200) problems.push(`改期 http ${resched.status()}`);
    // 浏览器相：工作台找到这张卡的「触达历史」按钮，点开断言面板。
    await page.goto(`${WEB}/organizer`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1500);
    const card = page.locator(`article:has-text("${title}")`).first();
    if ((await card.count()) === 0) {
      problems.push("工作台找不到新建赛事的卡片");
    } else {
      const btn = card.locator('button:has-text("触达历史")').first();
      if ((await btn.count()) === 0) {
        problems.push("卡片上没有「触达历史」按钮");
      } else {
        // 工作台持续 re-render（live 指示器），JS 派发 click 绕开坐标。
        await btn.evaluate((el) => el.click());
        await page.waitForTimeout(1200);
        const total = await page.locator("text=触达总数 1").count();
        if (total === 0) problems.push("面板没有「触达总数 1」");
        const badge = await page.locator("text=改期触达 × 1").count();
        if (badge === 0) problems.push("面板没有「改期触达 × 1」徽章");
      }
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\\n")[0]);
  }
  // 清理：删赛事（通知行留着无害——断言按标题唯一，不靠计数）。
  if (tid && token) {
    try {
      await fetch(`${API}/api/admin/tournaments/${tid}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
    } catch { /* 清理失败不判负 */ }
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P68：触达历史第二落点——编辑弹窗。同 step 10 的触达链建赛，
 *  但浏览器相走「卡片编辑按钮 → 弹窗内触达历史」——双落点各自独立断言。 */
async function stepReachDialogEdit(page, state) {
  const name = "触达历史·编辑弹窗落点（P68）";
  resetWatchers(state);
  const problems = [];
  const title = "Journey 触达杯 P68";
  let tid = "";
  let token = "";
  const H = (tk) => ({ "Content-Type": "application/json", Authorization: `Bearer ${tk}` });
  try {
    // token 从浏览器会话取（P57 同款——API 再登会撞登录限流）。
    token = await page.evaluate(() => {
      try {
        return JSON.parse(window.localStorage.getItem("apexnexus.auth") || "{}").token || "";
      } catch {
        return "";
      }
    });
    if (!token) problems.push("浏览器会话里拿不到 token");
    // 触达链与 step 10 同款：建赛 → 发布 → 自收藏 → 改期。
    const startsAt = new Date(Date.now() + 3 * 86400_000).toISOString();
    const create = await fetch(`${API}/api/organizer/tournaments`, {
      method: "POST", headers: H(token),
      body: JSON.stringify({ title, startsAt }),
    });
    tid = (await create.json().catch(() => null))?.data?.id || "";
    if (!tid) problems.push(`建赛失败 http ${create.status()}`);
    await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ status: "registering" }),
    });
    await fetch(`${API}/api/tournaments/${tid}/favorite`, {
      method: "PUT", headers: H(token), body: JSON.stringify({ favorited: true }),
    });
    const newAt = new Date(Date.now() + 5 * 86400_000).toISOString();
    const resched = await fetch(`${API}/api/organizer/tournaments/${tid}`, {
      method: "PATCH", headers: H(token), body: JSON.stringify({ startsAt: newAt }),
    });
    if (resched.status !== 200) problems.push(`改期 http ${resched.status()}`);
    // 浏览器相：卡片「编辑」按钮 → 弹窗内「触达历史」→ 断言面板。
    await page.goto(`${WEB}/organizer`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1500);
    const card = page.locator(`article:has-text("${title}")`).first();
    if ((await card.count()) === 0) {
      problems.push("工作台找不到新建赛事的卡片");
    } else {
      const editBtn = card.locator('button:has-text("编辑")').first();
      if ((await editBtn.count()) === 0) {
        problems.push("卡片上没有「编辑」按钮");
      } else {
        await editBtn.evaluate((el) => el.click());
        await page.waitForTimeout(800);
        const dialog = page.locator('[role="dialog"]').last();
        if ((await dialog.count()) === 0) {
          problems.push("编辑弹窗没打开");
        } else {
          const btn = dialog.locator('button:has-text("触达历史")').first();
          if ((await btn.count()) === 0) {
            problems.push("弹窗里没有「触达历史」按钮");
          } else {
            await btn.evaluate((el) => el.click());
            await page.waitForTimeout(1200);
            const total = await dialog.locator("text=触达总数 1").count();
            if (total === 0) problems.push("弹窗面板没有「触达总数 1」");
            const badge = await dialog.locator("text=改期触达 × 1").count();
            if (badge === 0) problems.push("弹窗面板没有「改期触达 × 1」徽章");
          }
        }
      }
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\\n")[0]);
  }
  // 清理：删赛事（通知行留着无害——断言按标题唯一，不靠计数）。
  if (tid && token) {
    try {
      await fetch(`${API}/api/admin/tournaments/${tid}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
    } catch { /* 清理失败不判负 */ }
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P99：队长记分台全回路（第 12 步）——API 搭靶（建 casual → 轮询 ongoing →
 *  报两支队 → 开局）+ 浏览器 UI 录分（填击杀 → 提交 → toast + 录分区收起）
 *  + admin 清理。P95/P96 回归门：published 闸藏名单（记分台「待录 0 队」）/
 *  placement 0 走 ?? 被后端 400。token 从浏览器会话取（P57 同款，不撞登录限流）。 */
async function stepScoringLoop(page, state) {
  const name = "队长记分台全回路（P99）";
  resetWatchers(state);
  const problems = [];
  const title = "Journey 录分杯 P99";
  let tid = "";
  try {
    const token = await page.evaluate(() => {
      try {
        return JSON.parse(localStorage.getItem("apexnexus.auth") || "{}").token || "";
      } catch {
        return "";
      }
    });
    if (!token) {
      problems.push("localStorage 没 token（stepLogin 没跑？）");
      return { name, problems, ...takeWatchers(state) };
    }
    const api = (path, init) =>
      fetch(`${API}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init?.headers || {}),
        },
      });

    // 1. 建 casual 靶（startsAt 须 ≥3h10m 后——报名窗闸）。
    const startsAt = new Date(Date.now() + 4 * 3600_000).toISOString();
    const createResp = await api("/api/organizer/tournaments", {
      method: "POST",
      body: JSON.stringify({ title, description: "P99 录分回路靶", mode: "casual", startsAt }),
    });
    const createBody = await createResp.json().catch(() => null);
    tid = createBody?.data?.id || "";
    if (!tid) {
      problems.push(`建靶没有 id（http ${createResp.status}）`);
      return { name, problems, ...takeWatchers(state) };
    }

    // 2. 开放报名（API 建出来是 draft；roster 编排闸只认 registering/checkin）。
    const openResp = await api(`/api/admin/tournaments/${tid}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "registering" }),
    });
    if (openResp.status >= 400) problems.push(`开放报名失败 http ${openResp.status}`);

    // 3. 报名两支队（registering 态进池子，status=pending）。
    //    /api/teams 不吃 limit 参数（吞掉回全量）——自己 slice 前二。
    const teamsResp = await api("/api/teams");
    const teams = ((await teamsResp.json().catch(() => null))?.data?.items || []).slice(0, 2);
    if (teams.length < 2) {
      problems.push(`seed 战队不足两支（${teams.length}）`);
    }
    const regIds = [];
    for (const team of teams) {
      const regResp = await api(`/api/organizer/tournaments/${tid}/registrations`, {
        method: "POST",
        body: JSON.stringify({ teamId: team.id }),
      });
      const regId = (await regResp.json().catch(() => null))?.data?.id || "";
      if (regId) regIds.push(regId);
      else problems.push(`报名 ${team.name} 失败 http ${regResp.status}`);
    }

    // 3. roster 圈定：save（selectedIds=报名 id）+ publish——都必须在
    //    registering 态（ongoing 会 conflict「仅报名中或已截止可编排正选」），
    //    顺序：报名 → 圈定 → publish → 翻 ongoing → 开局。
    if (regIds.length === teams.length && teams.length >= 2) {
      const rosterView = await api(`/api/admin/tournaments/${tid}/team-roster`).then((r) => r.json()).catch(() => null);
      const version = rosterView?.data?.version || "";
      if (!version) {
        problems.push("team-roster 没 version");
      } else {
        const saveResp = await api(`/api/admin/tournaments/${tid}/team-roster`, {
          method: "PUT",
          body: JSON.stringify({ version, selectedIds: regIds }),
        });
        if (saveResp.status >= 400) {
          const b = await saveResp.json().catch(() => null);
          problems.push(`roster save 失败 http ${saveResp.status}${b?.error?.message ? `：${b.error.message}` : ""}`);
        }
        // save 会 bump version——publish 必须拿 save 之后的新 version。
        const view2 = await api(`/api/admin/tournaments/${tid}/team-roster`).then((r) => r.json()).catch(() => null);
        const version2 = view2?.data?.version || version;
        const pubResp = await api(`/api/admin/tournaments/${tid}/team-roster/publish`, {
          method: "POST",
          body: JSON.stringify({ version: version2 }),
        });
        if (pubResp.status >= 400) {
          const b = await pubResp.json().catch(() => null);
          problems.push(`roster publish 失败 http ${pubResp.status}${b?.error?.message ? `：${b.error.message}` : ""}`);
        }
      }
    }

    // 4. admin PATCH 强翻 ongoing（不等调度器）+ confirmed 断言 + 开一局。
    const patchResp = await api(`/api/admin/tournaments/${tid}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "ongoing" }),
    });
    const status = (await api(`/api/tournaments/${tid}`).then((r) => r.json()).catch(() => null))
      ?.data?.tournament?.status || "";
    if (status !== "ongoing") {
      problems.push(`admin PATCH 没翻 ongoing（status=${status || "?"}，patch http ${patchResp.status}）`);
    }
    const confirmedCount = (await api(`/api/organizer/registrations?tournamentId=${tid}`)
      .then((r) => r.json())
      .catch(() => null))?.data?.items?.filter((it) => it.status === "confirmed").length ?? 0;
    if (confirmedCount < 2) problems.push(`confirmed 报名不足两支（${confirmedCount}）`);
    if (!problems.length) {
      const matchResp = await api(`/api/organizer/tournaments/${tid}/matches`, {
        method: "POST",
        body: JSON.stringify({ mapName: "" }),
      });
      const matchBody = await matchResp.json().catch(() => null);
      if (!matchBody?.data?.id) problems.push(`开局失败 http ${matchResp.status}`);
    }

    // 5. 浏览器 UI 录分。
    if (!problems.length) {
        await page.goto(`${WEB}/tournaments/${tid}`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
        await page.waitForTimeout(1500);
        const close = page.locator('button:has-text("我知道了")').first();
        if ((await close.count()) > 0) {
          await close.evaluate((el) => el.click());
          await page.waitForTimeout(500);
        }
        const panel = page.locator("text=队长记分台").first();
        await panel
          .waitFor({ state: "visible", timeout: TIMEOUT })
          .catch(() => problems.push("记分台面板没出现"));
        const kills = page.locator('input[type="number"][aria-label$="击杀"]');
        await kills
          .nth(1)
          .waitFor({ state: "visible", timeout: TIMEOUT })
          .catch(() => problems.push("录分输入行没出现（P95 回归？）"));
        if ((await kills.count()) >= 2) {
          await kills.nth(0).fill("14");
          await kills.nth(1).fill("9");
          await page
            .locator('button:has-text("提交本局成绩")')
            .first()
            .evaluate((el) => el.click());
          const toast = page.locator("text=本局成绩已录入").first();
          await toast
            .waitFor({ state: "visible", timeout: 8000 })
            .catch(() => problems.push("提交后没有 toast（P96 回归？）"));
          const left = await kills.count();
          await page.waitForTimeout(800);
          if ((await kills.count()) > 0 && left > 0) {
            problems.push("提交后录分区没收起");
          }
        }
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  }
  // 清理：先取消再删（DELETE 只收 draft/registering；ongoing/cancelled 的靶
  // PATCH status=cancelled 后 DELETE 仍 409——cancelled 即终态，取消就算清完）。
  if (tid) {
    try {
      const token = await page.evaluate(() => {
        try {
          return JSON.parse(localStorage.getItem("apexnexus.auth") || "{}").token || "";
        } catch {
          return "";
        }
      });
      if (token) {
        await fetch(`${API}/api/admin/tournaments/${tid}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ status: "cancelled" }),
        });
        await fetch(`${API}/api/admin/tournaments/${tid}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    } catch {
      /* 清理失败不判负 */
    }
  }
  return { name, problems, ...takeWatchers(state) };
}

/** 波 P101：更新页排程保存回归（第 13 步）——P101 前 scheduleMutation 写 POST，
 *  后端注册的是 PUT /admin/update/schedule（router.go），gin 无此路由直接 404，
 *  保存按钮点了等于石沉大海。本步三步走：
 *    1. API 记原排程（GET）——浏览器保存的就是表单同步后的同一份值，末尾 PUT 还原；
 *    2. 浏览器进 /admin/update（AdminApp 路由是单数）点「保存排程」，断言 PUT 回 200
 *       （404/405 即 P101 回归）+ sonner toast「自动更新排程已保存」；
 *    3. API PUT 回原状态。
 *  更新页还有「检查更新/立即更新(apply)」按钮——绝不能误点 apply，所以只点
 *  「保存排程」（has-text 子串匹配天然区分：页面上没有第二个「保存排程」）。
 *  限流注意：全局令牌桶 120/min/IP（ratelimit.go），前 12 步的 API 洪峰可能把桶
 *  打空——GET 按 Retry-After 退避重试，浏览器 PUT 撞 429 不算 P101 回归、补一发。 */
async function stepUpdateSchedule(page, state) {
  const name = "更新页排程保存（P101）";
  resetWatchers(state);
  const problems = [];
  let token = "";
  let original = null;
  try {
    token = await page.evaluate(() => {
      try {
        return JSON.parse(localStorage.getItem("apexnexus.auth") || "{}").token || "";
      } catch {
        return "";
      }
    });
    if (!token) {
      problems.push("localStorage 没 token（stepLogin 没跑？）");
      return { name, problems, ...takeWatchers(state) };
    }
    const api = (path, init) =>
      fetch(`${API}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init?.headers || {}),
        },
      });
    // 429 的退避时长：Retry-After 秒 → 毫秒，夹在 [1s, 8s]；读不出来兜底 4s。
    const backoff = (res) => {
      const ra = Number(res.headers.get("retry-after"));
      return Number.isFinite(ra) && ra > 0 ? Math.min(ra, 8) * 1000 : 4000;
    };

    // 1. 记原排程（enabled/time/confirmMigration）——末尾 PUT 还原用。
    //    429 退避重试最多 6 轮：前序步骤可能把全局桶打空，桶补 1 token 约 0.5s，
    //    几轮下来必然见到 200（真 401/403/5xx 不重试，直接记 problem）。
    let before = null;
    for (let i = 0; i < 6; i++) {
      before = await api("/api/admin/update/schedule");
      if (before.status !== 429) break;
      await page.waitForTimeout(backoff(before));
    }
    const beforeView = (await before.json().catch(() => null))?.data || null;
    if (before.status === 200 && beforeView) {
      original = {
        enabled: beforeView.enabled,
        time: beforeView.time,
        confirmMigration: beforeView.confirmMigration,
      };
    } else {
      problems.push(`GET schedule 没拿到原排程 http ${before.status}`);
    }

    // 2. 浏览器：更新页 → 关引导弹窗 → 点「保存排程」。
    await page.goto(`${WEB}/admin/update`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1500);
    const close = page.locator('button:has-text("我知道了")').first();
    if ((await close.count()) > 0) {
      await close.evaluate((el) => el.click());
      await page.waitForTimeout(500);
    }
    // 排程 query 回来前表单先挂默认值（AutoUpdateForm 的 synced 闸门）——
    // 等表单同步完（enabled 复选框落地）再点，保证点的是真排程值。
    const saveBtn = page.locator('button:has-text("保存排程")').first();
    await saveBtn
      .waitFor({ state: "visible", timeout: TIMEOUT })
      .catch(() => problems.push("更新页找不到「保存排程」按钮"));
    if (!problems.length) {
      // 更新页有 live 轮询 re-render，JS 派发 click 绕开 actionability 坐标判定。
      // 429（限流空桶）不算 P101 回归：等 3s 让桶补 token 再补一发，最多两轮。
      let resp = null;
      for (let attempt = 0; attempt < 2 && !resp; attempt++) {
        if (attempt > 0) await page.waitForTimeout(3000);
        const [r] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes("/admin/update/schedule") && r.request().method() === "PUT",
            { timeout: TIMEOUT },
          ),
          saveBtn.evaluate((el) => el.click()),
        ]);
        resp = r.status() === 429 ? null : r;
      }
      if (!resp) {
        problems.push("保存排程两轮都撞 429（限流桶没恢复）");
      } else {
        // P101 本体断言：POST 时代这里就是 404（gin 无路由）。
        if (resp.status() >= 400) problems.push(`保存排程 http ${resp.status()}（P101 回归？）`);
      }
      const toast = page.locator("text=自动更新排程已保存").first();
      await toast
        .waitFor({ state: "visible", timeout: 8000 })
        .catch(() => problems.push("保存后没有 toast（P101 回归？）"));
    }
  } catch (err) {
    problems.push(String(err.message || err).split("\\n")[0]);
  }
  // 3. 还原：API PUT 回原状态（失败不判负——下轮 GET 会再记一次原值）。
  if (original && token) {
    try {
      await fetch(`${API}/api/admin/update/schedule`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(original),
      });
    } catch {
      /* 还原失败不判负 */
    }
  }
  return { name, problems, ...takeWatchers(state) };
}

async function stepMobile(browser, state) {
  const name = "移动端 390：列表 → 详情";
  const context = await browser.newContext({
    viewport: MOBILE_VIEWPORT,
    locale: "zh-CN",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const mobileState = { pageErrors: [], http5xx: [] };
  attachWatchers(page, mobileState);
  const problems = [];
  try {
    await page.goto(`${WEB}/tournaments`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    const card = page.locator('a[href*="/tournaments/"]').first();
    await card.waitFor({ state: "visible", timeout: TIMEOUT });
    await openCardLink(page, card);
    await page.waitForFunction(() => /\/tournaments\/[^/]+$/.test(location.pathname), null, { timeout: TIMEOUT });
    await page.locator("h1:visible").first().waitFor({ state: "visible", timeout: TIMEOUT });
    await page.waitForTimeout(400);
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  } finally {
    await context.close().catch(() => {});
  }
  return { name, problems, ...takeWatchers(mobileState) };
}

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  const started = Date.now();
  console.log(color.bold("\nApexNexus 用户旅程 E2E"));
  console.log(`  目标站点  ${WEB}`);
  console.log(`  账号      ${E2E_USER}\n`);

  const entry = findPlaywrightCore();
  if (!entry) {
    console.error(color.red("\n[环境错误] 未找到 playwright-core（同 e2e-smoke 的查找顺序）。"));
    process.exitCode = 1;
    return;
  }
  const pw = await import(pathToFileURL(entry).href);
  const chromium = pw.chromium ?? pw.default?.chromium;
  if (!chromium) {
    console.error(color.red("\n[环境错误] playwright-core 已找到，但读不到 chromium 导出。"));
    process.exitCode = 1;
    return;
  }

  let browser;
  let browserLabel;
  try {
    const launched = await launchBrowser(chromium);
    browser = launched.browser;
    browserLabel = launched.label;
  } catch (err) {
    console.error(color.red(`[环境错误] ${err.message}`));
    process.exitCode = 1;
    return;
  }
  console.log(`  浏览器   ${browserLabel}\n`);

  const results = [];
  const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT, locale: "zh-CN", deviceScaleFactor: 1 });
  const page = await context.newPage();
  const state = { pageErrors: [], http5xx: [] };
  attachWatchers(page, state);

  try {
    // 1. 登录
    results.push(await stepLogin(page, state));
    // 2. 赛事详情（顺带记下路径给收藏步复用）
    const detail = await stepTournamentDetail(page, state);
    results.push(detail);
    // 3. 收藏来回（依赖第 2 步停在详情页）
    if (detail.detailPath) {
      results.push(await stepFavoriteToggle(page, state));
    } else {
      results.push({ name: "收藏 → 取消收藏（来回）", problems: ["前置：没拿到赛事详情路径"], pageErrors: [], http5xx: [] });
    }
    // 4. 战队详情
    results.push(await stepTeamDetail(page, state));
    // 5. 后台仪表盘
    results.push(await stepAdminDashboard(page, state));
    // 6. 组织者工作台
    results.push(await stepOrganizer(page, state));
    results.push(await stepOrganizerCreate(page, state));
    results.push(await stepNotifyBell(page, state));
    // 波 P64：触达历史面板（紧跟铃铛步——同一套 API 自触达模式）。
    results.push(await stepReachHistory(page, state));
    results.push(await stepReachDialogEdit(page, state));
    // 波 P99：录分回路第 12 步（P95/P96 回归门）。
    results.push(await stepScoringLoop(page, state));
    // 波 P101：更新页排程保存第 13 步（P101 回归门——POST/PUT 撞 404）。
    results.push(await stepUpdateSchedule(page, state));
    // 7. 移动端抽查（独立 context）
    results.push(await stepMobile(browser, state));
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  for (const result of results) {
    if (result.problems.length === 0) {
      console.log(`${color.green("✓")} ${result.name}`);
    } else {
      console.log(`${color.red("✗")} ${result.name}`);
      for (const problem of result.problems) console.log(`      ${color.red("· " + problem)}`);
      for (const error of result.pageErrors.slice(0, 3)) console.log(`      ${color.dim("pageerror: " + error)}`);
      for (const bad of result.http5xx.slice(0, 5)) console.log(`      ${color.dim("http: " + bad)}`);
    }
  }

  const passed = results.filter((r) => r.problems.length === 0);
  const failed = results.filter((r) => r.problems.length > 0);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log("\n" + "─".repeat(52));
  console.log(
    `汇总：${color.green(`通过 ${passed.length}`)} / ${failed.length ? color.red(`失败 ${failed.length}`) : "失败 0"} / 共 ${results.length} 步（${seconds}s）`,
  );
  console.log("");
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((err) => {
  console.error(color.red(`\n[未捕获异常] ${err?.stack || err}`));
  process.exitCode = 1;
});
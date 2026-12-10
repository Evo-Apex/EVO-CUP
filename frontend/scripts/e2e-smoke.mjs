#!/usr/bin/env node
/**
 * ApexNexus 前端端到端冒烟测试（Playwright-core + 本机 Edge/Chrome）
 *
 * 用途：对已经跑起来的前端站点做一轮“页面还能不能打开”的快速体检，
 * 覆盖桌面端 10 条路由 + 移动端 390px 关键页面，逐条断言：
 *   1. 没有 pageerror（未捕获的 JS 异常）
 *   2. 没有 HTTP 5xx 响应（页面本身与它发出的所有子请求）
 *   3. 页面存在可见的 h1
 *   4. 主要导航可见（顶部/侧边导航，窄屏下退化为菜单按钮）
 *   5. /admin 未登录时必须跳到 /login
 *
 * 用法：
 *   node frontend/scripts/e2e-smoke.mjs
 *   WEB=http://127.0.0.1:48773 node frontend/scripts/e2e-smoke.mjs
 *   BROWSER=chrome node frontend/scripts/e2e-smoke.mjs   # auto|edge|chrome
 *
 * 环境变量：
 *   WEB              被测站点地址，默认 http://127.0.0.1:48773
 *   BROWSER          浏览器选择，默认 auto（先 Edge 后 Chrome）
 *   HEADED=1         有头模式（默认无头）
 *   E2E_TIMEOUT_MS   单条断言超时，默认 20000
 *   PLAYWRIGHT_CORE  playwright-core 的绝对路径（可选，见下方解析顺序）
 *
 * 依赖：playwright-core（不随 npm i 安装，本脚本会按下列顺序查找，找到即用）：
 *   1. $PLAYWRIGHT_CORE
 *   2. frontend/node_modules/playwright-core
 *   3. <repo>/node_modules/playwright-core
 *   4. <repo>/.tmp/e2e/node_modules/playwright-core
 *   5. npx 缓存 ~/.npm/_npx/<hash>/node_modules/playwright-core（Windows: %LOCALAPPDATA%\npm-cache\_npx）
 *   6. 全局 npm root
 * 都没有就直接以退出码 1 结束，并提示安装命令；脚本自身不做任何安装动作。
 *
 * 退出码：全部通过 = 0；有任何失败（含找不到 playwright-core / 浏览器）= 1。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

const WEB = (process.env.WEB || "http://127.0.0.1:48773").replace(/\/+$/, "");
const BROWSER = (process.env.BROWSER || "auto").toLowerCase();
const HEADLESS = process.env.HEADED !== "1";
const TIMEOUT = Number(process.env.E2E_TIMEOUT_MS || 20000);
const NAV_TIMEOUT = Math.max(TIMEOUT, 25000);

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

/** 桌面端要体检的路由；expectLogin=true 表示未登录时应落到登录页。 */
const DESKTOP_ROUTES = [
  { path: "/", name: "首页" },
  { path: "/tournaments", name: "赛事矩阵" },
  { path: "/points", name: "积分榜" },
  { path: "/teams", name: "战队名录" },
  { path: "/hall", name: "组队大厅" },
  { path: "/tools", name: "工具箱" },
  { path: "/feedback", name: "反馈建议" },
  { path: "/login", name: "登录", standalone: true },
  { path: "/admin", name: "后台（未登录跳登录）", expectLogin: true },
  { path: "/evo", name: "EVO 皮肤入口（重定向）" },
];

/** 移动端 390px 抽查；组队大厅此前有横向溢出问题，一并纳入。 */
const MOBILE_ROUTES = [
  { path: "/", name: "首页" },
  { path: "/tournaments", name: "赛事矩阵" },
  { path: "/hall", name: "组队大厅" },
];

/* ------------------------------------------------------------------ 工具 */

const c = {
  dim: (s) => `\u001b[2m${s}\u001b[0m`,
  red: (s) => `\u001b[31m${s}\u001b[0m`,
  green: (s) => `\u001b[32m${s}\u001b[0m`,
  yellow: (s) => `\u001b[33m${s}\u001b[0m`,
  bold: (s) => `\u001b[1m${s}\u001b[0m`,
};
const color = process.stdout.isTTY
  ? c
  : { dim: (s) => s, red: (s) => s, green: (s) => s, yellow: (s) => s, bold: (s) => s };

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

/** 在若干候选目录里找 playwright-core，返回它的入口文件绝对路径。 */
function findPlaywrightCore() {
  const require = createRequire(import.meta.url);
  const bases = [];
  const add = (dir) => {
    if (dir && dirExists(dir)) bases.push(dir);
  };

  if (process.env.PLAYWRIGHT_CORE) {
    const raw = path.resolve(process.env.PLAYWRIGHT_CORE);
    // 允许直接给 package.json / 入口文件 / 目录
    if (fileExists(raw) && /\.(c?js|mjs)$/.test(raw)) return raw;
    add(raw);
    add(path.join(raw, "node_modules"));
  }
  add(path.join(here, "..", "node_modules"));
  add(path.join(repoRoot, "node_modules"));
  add(path.join(repoRoot, ".tmp", "e2e", "node_modules"));

  // npx 缓存：~/.npm/_npx/<hash>/node_modules
  const npxRoot = path.join(os.homedir(), ".npm", "_npx");
  if (dirExists(npxRoot)) {
    for (const entry of safeReaddir(npxRoot)) {
      const nm = path.join(npxRoot, entry, "node_modules");
      if (dirExists(path.join(nm, "playwright-core"))) bases.push(nm);
    }
  }

  // Windows 上 npx 缓存在 %LOCALAPPDATA%\npm-cache\_npx
  const localNpx = path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx");
  if (localNpx && dirExists(localNpx)) {
    for (const entry of safeReaddir(localNpx)) {
      const nm = path.join(localNpx, entry, "node_modules");
      if (dirExists(path.join(nm, "playwright-core"))) bases.push(nm);
    }
  }

  // 全局 npm root（取不到就忽略）
  try {
    const root = execFileSync("npm", ["root", "-g"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15000,
    }).trim();
    add(root);
  } catch {
    /* 忽略：npm 不可用时继续用其它候选 */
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

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** 各平台 Edge / Chrome 的常见安装位置，channel 启动失败时按可执行文件兜底。 */
function browserExecutables() {
  const win = process.platform === "win32";
  const mac = process.platform === "darwin";
  const list = [];
  if (win) {
    const roots = [process.env["PROGRAMFILES(X86)"], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(
      Boolean,
    );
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

/** 依次尝试 channel:msedge → channel:chrome → 显式可执行文件，返回 {browser, label}。 */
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

/* -------------------------------------------------------------- 单页检查 */

/**
 * 打开一条路由并做断言。
 * 返回 { name, path, target, pass, problems, pageErrors, http5xx, finalPath }
 */
async function checkRoute(browser, route, viewport, kind) {
  const context = await browser.newContext({
    viewport,
    locale: "zh-CN",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const pageErrors = [];
  const http5xx = [];
  const problems = [];
  let finalPath = route.path;

  page.on("pageerror", (err) => pageErrors.push(String(err.message || err).split("\n")[0]));
  page.on("response", (res) => {
    const status = res.status();
    if (status >= 500) http5xx.push(`${status} ${res.request().method()} ${shortUrl(res.url())}`);
  });

  try {
    const url = `${WEB}${route.path}`;
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    if (response && response.status() >= 500) http5xx.push(`${response.status()} GET ${route.path}`);

    if (route.expectLogin) {
      // 未登录访问 /admin：React Router 客户端重定向到 /login
      await page
        .waitForFunction(() => location.pathname.startsWith("/login"), null, { timeout: NAV_TIMEOUT })
        .catch(() => {});
      finalPath = new URL(page.url()).pathname;
      if (!finalPath.startsWith("/login")) {
        problems.push(`未跳转登录页（当前 ${finalPath}）`);
      }
    } else if (route.path === "/evo") {
      // /evo 是皮肤分发入口，会 Navigate 回首页
      await page.waitForTimeout(600);
      finalPath = new URL(page.url()).pathname;
      if (finalPath === "/evo" || finalPath.startsWith("/evo/")) {
        problems.push("未从 /evo 重定向出去");
      }
    }

    // 断言 1：可见的 h1（首页等页面有多套皮肤各自的 h1，只要求至少一个可见）
    try {
      await page.locator("h1:visible").first().waitFor({ state: "visible", timeout: TIMEOUT });
    } catch {
      problems.push("缺少可见的 h1");
    }

    // 断言 2：主要导航（/admin 会跳登录页，登录页为独立版式，二者规则不同）
    if (route.standalone) {
      // 登录/注册是独立页面，没有 AppShell 页头，用“返回站内”的入口代表导航可达
      const backHome = await page
        .locator('a[href="/"]:visible')
        .count()
        .catch(() => 0);
      if (backHome === 0) problems.push("缺少返回站内的导航入口");
    } else if (!route.expectLogin) {
      const headerVisible = await page
        .locator("header")
        .first()
        .isVisible()
        .catch(() => false);
      const navVisible =
        (await page.locator("nav:visible").count().catch(() => 0)) > 0 ||
        (await page.locator('a[href="/tournaments"]:visible').count().catch(() => 0)) > 0;
      const menuVisible =
        (await page.locator('button[aria-label*="菜单"]:visible').count().catch(() => 0)) > 0;
      if (!headerVisible) problems.push("页头不可见");
      if (!navVisible && !menuVisible) problems.push("主要导航不可见");
    }

    // 给懒加载的子请求一点收尾时间，避免漏掉迟到的 5xx
    await page.waitForTimeout(400);
  } catch (err) {
    problems.push(String(err.message || err).split("\n")[0]);
  } finally {
    await context.close().catch(() => {});
  }

  if (pageErrors.length) problems.push(`pageerror ×${pageErrors.length}`);
  if (http5xx.length) problems.push(`5xx ×${http5xx.length}`);

  return {
    kind,
    name: route.name,
    path: route.path,
    finalPath,
    pass: problems.length === 0,
    problems,
    pageErrors,
    http5xx,
  };
}

function shortUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.pathname}${u.search}`;
  } catch {
    return raw;
  }
}

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  const started = Date.now();
  console.log(color.bold("\nApexNexus E2E 冒烟测试"));
  console.log(`  目标站点  ${WEB}`);

  const entry = findPlaywrightCore();
  if (!entry) {
    console.error(color.red("\n[环境错误] 未找到 playwright-core，无法运行 E2E。"));
    console.error("  可任选其一：");
    console.error("    - 在 frontend 下安装：npm i -D playwright-core（本脚本不会自动安装）");
    console.error("    - 已装在其他位置时用 PLAYWRIGHT_CORE=<路径> 指定");
    process.exitCode = 1;
    return;
  }
  // playwright-core 是 CJS，动态 import 时命名导出可能识别不到，这里兼容 default
  const pw = await import(pathToFileURL(entry).href);
  const chromium = pw.chromium ?? pw.default?.chromium;
  if (!chromium) {
    console.error(color.red("\n[环境错误] 已找到 playwright-core，但无法读取 chromium 导出。"));
    process.exitCode = 1;
    return;
  }
  console.log(`  驱动     ${path.relative(repoRoot, entry) || entry}`);
  console.log(`  等待页面上限 ${NAV_TIMEOUT}ms\n`);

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
  try {
    for (const route of DESKTOP_ROUTES) {
      results.push(await checkRoute(browser, route, DESKTOP_VIEWPORT, "桌面"));
    }
    for (const route of MOBILE_ROUTES) {
      results.push(await checkRoute(browser, route, MOBILE_VIEWPORT, "移动 390"));
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // 逐条打印
  for (const result of results) {
    const tag = result.kind === "移动 390" ? "390" : "桌面";
    const label = `${result.path}`.padEnd(14, " ");
    if (result.pass) {
      console.log(`${color.green("✓")} [${tag}] ${label} ${color.dim(result.name)}`);
    } else {
      console.log(`${color.red("✗")} [${tag}] ${label} ${result.name}`);
      for (const problem of result.problems) console.log(`      ${color.red("· " + problem)}`);
      for (const error of result.pageErrors.slice(0, 3)) console.log(`      ${color.dim("pageerror: " + error)}`);
      for (const bad of result.http5xx.slice(0, 5)) console.log(`      ${color.dim("http: " + bad)}`);
      if (result.finalPath !== result.path) console.log(`      ${color.dim("最终路径: " + result.finalPath)}`);
    }
  }

  const passed = results.filter((r) => r.pass);
  const failed = results.filter((r) => !r.pass);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  console.log("\n" + "─".repeat(52));
  console.log(
    `汇总：${color.green(`通过 ${passed.length}`)} / ${failed.length ? color.red(`失败 ${failed.length}`) : "失败 0"} / 共 ${results.length} 条（${seconds}s）`,
  );
  if (failed.length) {
    const distinct = [...new Set(failed.flatMap((r) => r.problems.map((p) => p.replace(/ ×\d+$/, ""))))];
    console.log(`失败原因：${distinct.join("、")}`);
  }
  console.log("");

  process.exitCode = failed.length ? 1 : 0;
}

main().catch((err) => {
  console.error(color.red(`\n[未捕获异常] ${err?.stack || err}`));
  process.exitCode = 1;
});

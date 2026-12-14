#!/usr/bin/env node
/**
 * 前端真实浏览器指标采集（Playwright + 本机 Chrome）
 *
 * 用法：
 *   node frontend/scripts/web-vitals.mjs --url http://127.0.0.1:48775 \
 *        --out .tmp/perf/web-before.json --label before --idle 20000
 *
 * 采集内容：
 *   - 首屏：TTFB / FCP / LCP / DCL / load / CLS，首屏 JS·CSS 请求数与 transferSize
 *   - 路由切换：首页 → /tournaments → /points 的耗时与切换期间接口请求数
 *   - 重复请求：在 /points 停留 --idle 毫秒后回到 /tournaments，
 *     统计 /api/tournaments 是否被重新请求（验证 React Query staleTime 生效）
 *
 * 依赖：playwright-core（npm i --no-save playwright-core，或装到 .tmp/perf 后用 PERF_MODULES 指过去）
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const requireHere = createRequire(import.meta.url);

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

function loadDep(name) {
  try {
    return requireHere(name);
  } catch {
    /* 继续找 */
  }
  const dirs = [
    process.env.PERF_MODULES,
    path.join(repoRoot, ".tmp/perf/node_modules"),
    path.join(repoRoot, "frontend/node_modules"),
  ].filter(Boolean);
  for (const dir of dirs) {
    try {
      return createRequire(path.join(dir, "_resolver.cjs"))(name);
    } catch {
      /* 继续找 */
    }
  }
  return null;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const INIT_SCRIPT = `
  window.__perf = { lcp: 0, cls: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__perf.lcp = Math.max(window.__perf.lcp, entry.startTime);
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__perf.cls += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch (err) {
    /* 老浏览器忽略 */
  }
  // 关闭开场幕布，避免动画干扰首屏指标；前后两次测量口径一致
  try {
    window.localStorage.setItem("apexnexus.curtain", "false");
  } catch (err) {
    /* 隐私模式忽略 */
  }
`;

async function collectFirstPaint(page) {
  // 注意：这个函数会被序列化到浏览器里执行，只能用页面内的全局对象，
  // 所以 round 必须在函数体里重新声明一份。
  return await page.evaluate(() => {
    const round = (n, digits = 1) => {
      const f = 10 ** digits;
      return Math.round((Number(n) || 0) * f) / f;
    };
    const nav = performance.getEntriesByType("navigation")[0] ?? {};
    const paints = performance.getEntriesByType("paint");
    const paintAt = (name) => paints.find((p) => p.name === name)?.startTime ?? 0;
    const resources = performance.getEntriesByType("resource").map((entry) => ({
      name: entry.name,
      initiatorType: entry.initiatorType,
      transferSize: entry.transferSize ?? 0,
    }));

    const sum = (list) => list.reduce((acc, item) => acc + item.transferSize, 0);
    const byType = (t) => resources.filter((r) => r.initiatorType === t);
    const apiCalls = resources.filter((r) => r.name.includes("/api/"));
    // 按扩展名统计，而不是按 initiatorType：
    // modulepreload 出来的 JS 其 initiatorType 是 "link"，会污染 CSS 口径。
    const isJs = (name) => /\.m?js(\?|$)/.test(name);
    const isCss = (name) => /\.css(\?|$)/.test(name);
    const jsResources = resources.filter((r) => isJs(r.name));
    const cssResources = resources.filter((r) => isCss(r.name));

    return {
      ttfb: round(nav.responseStart),
      dcl: round(nav.domContentLoadedEventEnd),
      load: round(nav.loadEventEnd),
      fcp: round(paintAt("first-contentful-paint")),
      lcp: round(window.__perf?.lcp),
      cls: Number((window.__perf?.cls ?? 0).toFixed(4)),
      js: { count: jsResources.length, transferKb: round(sum(jsResources) / 1024) },
      css: { count: cssResources.length, transferKb: round(sum(cssResources) / 1024) },
      img: { count: byType("img").length, transferKb: round(sum(byType("img")) / 1024) },
      totalRequests: resources.length,
      totalTransferKb: round(sum(resources) / 1024),
      api: { count: apiCalls.length, transferKb: round(sum(apiCalls) / 1024) },
    };
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = (args.url ?? "http://127.0.0.1:48773").replace(/\/$/, "");
  const label = args.label ?? "run";
  const idleMs = Number(args.idle ?? 20_000);
  const settleMs = Number(args.settle ?? 2_500);
  const outFile = args.out ? path.resolve(repoRoot, args.out) : null;

  const playwright = loadDep("playwright-core");
  if (!playwright) {
    console.error("缺少 playwright-core：npm i --no-save playwright-core（或 PERF_MODULES 指向已安装目录）");
    process.exitCode = 1;
    return;
  }
  const executablePath = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    console.error("找不到本机 Chrome/Edge，请用 CHROME_PATH 指定可执行文件");
    process.exitCode = 1;
    return;
  }

  const browser = await playwright.chromium.launch({
    executablePath,
    headless: args.headed !== "true",
    args: ["--disable-dev-shm-usage", "--no-first-run", "--disable-extensions"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(INIT_SCRIPT);

  let bucket = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) bucket.push(request.url().replace(/^https?:\/\/[^/]+/, ""));
  });

  const result = { label, url, ranAt: new Date().toISOString(), chrome: executablePath };

  try {
    console.log(`# ${label} | ${url}`);
    bucket = [];
    const t0 = Date.now();
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForSelector('a[href="/tournaments"]', { state: "attached", timeout: 20_000 });
    result.timeToShellMs = Date.now() - t0;
    await sleep(settleMs);

    result.firstPaint = await collectFirstPaint(page);
    result.firstLoadApiRequests = bucket.slice();
    console.log(
      `  FCP=${result.firstPaint.fcp}ms LCP=${result.firstPaint.lcp}ms DCL=${result.firstPaint.dcl}ms ` +
        `CLS=${result.firstPaint.cls} JS=${result.firstPaint.js.count}个/${result.firstPaint.js.transferKb}KB ` +
        `总传输=${result.firstPaint.totalTransferKb}KB 请求=${result.firstPaint.totalRequests}`,
    );

    const switchTo = async (name, href, waitSelector) => {
      bucket = [];
      const started = Date.now();
      await page.click(`a[href="${href}"]`, { timeout: 10_000 });
      await page.waitForURL(`**${href}`, { timeout: 15_000 });
      await page.waitForSelector(waitSelector, { timeout: 20_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      const ms = Date.now() - started;
      const apiHits = bucket.filter((item) => item.startsWith("/api/"));
      return {
        name,
        href,
        ms,
        apiRequests: apiHits.length,
        apiPaths: [...new Set(apiHits.map((item) => item.split("?")[0]))],
      };
    };

    result.routeSwitch = [];
    result.routeSwitch.push(await switchTo("home→tournaments", "/tournaments", "main"));
    result.routeSwitch.push(await switchTo("tournaments→points", "/points", "main"));
    for (const item of result.routeSwitch) {
      console.log(
        `  ${item.name.padEnd(22)} ${String(item.ms).padStart(5)}ms  接口请求=${item.apiRequests} ${item.apiPaths.join(",")}`,
      );
    }

    // 重复请求验证：停在 /calendar（该页面不查 /api/tournaments）等够 idleMs，
    // 再点回 /tournaments。/api/tournaments 若在「保鲜期」内则不该重新请求。
    result.routeSwitch.push(await switchTo("points→calendar", "/calendar", "main"));
    console.log(`  停留 ${idleMs}ms 后回跳 /tournaments …`);
    await sleep(idleMs);
    bucket = [];
    const backStart = Date.now();
    await page.click('a[href="/tournaments"]', { timeout: 10_000 });
    await page.waitForURL("**/tournaments", { timeout: 15_000 });
    await page.waitForSelector("main", { timeout: 20_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    const backMs = Date.now() - backStart;
    const backApi = bucket.filter((item) => item.startsWith("/api/"));
    result.backNavigation = {
      parkedOn: "/calendar",
      waitedMs: idleMs,
      ms: backMs,
      apiRequests: backApi.length,
      apiPaths: [...new Set(backApi.map((item) => item.split("?")[0]))],
      tournamentsRefetched: backApi.some((item) => item.split("?")[0] === "/api/tournaments"),
    };
    console.log(
      `  回跳 /tournaments ${backMs}ms，接口请求=${backApi.length}，/api/tournaments 重新请求=${result.backNavigation.tournamentsRefetched}`,
    );
  } finally {
    await browser.close();
  }

  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`  → 写入 ${path.relative(repoRoot, outFile)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

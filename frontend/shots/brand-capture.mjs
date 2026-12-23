// 波 P33：README 品牌素材重拍——本地 docker 栈实拍（:48773 web / :48880 api）。
// 前提：docker compose up（apexnexus-web/api/postgres/redis 全绿）。
// admin 镜头用 JWT_SECRET 自签 owner token 注入 localStorage（apexnexus.auth）。
// 跑法：cd frontend && node shots/brand-capture.mjs
// 输出 shots/out/brand/*.png，验收后拷 docs/screenshots/。
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

const BASE = "http://localhost:48773";
const OUT = "shots/out/brand";
mkdirSync(OUT, { recursive: true });

// owner token（shots/out/owner-token.txt，brand-capture 前置步骤签好）
const TOKEN = readFileSync("shots/out/owner-token.txt", "utf-8").trim();

const browser = await chromium.launch({ channel: "msedge" });

// 一套偏好 + 可选登录态建一个上下文。
const newCtx = async ({ skin = "evo", mode = "dark", auth = false } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1680, height: 1000 } });
  await ctx.addInitScript(
    ([prefs, token]) => {
      localStorage.setItem("apexnexus.preferences", prefs);
      if (token) {
        // auth store 形状（readStored 直读）：{token, user}——扁平，不是 zustand persist 包裹。
        fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
          .then((r) => r.json())
          .then((j) =>
            localStorage.setItem("apexnexus.auth", JSON.stringify({ token, user: j.data })),
          );
      }
    },
    [JSON.stringify({ skin, mode, language: "zh-CN" }), auth ? TOKEN : null],
  );
  return ctx;
};

const settle = async (page, ms = 2400) => {
  await page.waitForTimeout(ms); // 字体 + 首屏图 + SSE
};

// ── 六镜：公开面（匿名，evo 暗）──
{
  const ctx = await newCtx();
  const page = await ctx.newPage();

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await settle(page);
  await page.screenshot({ path: `${OUT}/home.png` });
  console.log("拍: home");

  await page.goto(`${BASE}/tournaments`, { waitUntil: "networkidle" });
  await settle(page);
  await page.screenshot({ path: `${OUT}/tournaments.png` });
  console.log("拍: tournaments");

  // 详情：列表第一张卡
  const href = await page.locator('a[href*="/tournaments/"]').first().getAttribute("href").catch(() => null);
  await page.goto(href?.startsWith("/") ? `${BASE}${href}` : `${BASE}/tournaments`, { waitUntil: "networkidle" });
  await settle(page);
  await page.screenshot({ path: `${OUT}/detail.png` });
  console.log("拍: detail @", page.url());

  // 作战日历 = tournaments 页底部 CalendarStrip（波 P29c 并入）。
  // detail 的 goto 覆盖了列表页，先回来再滚。
  await page.goto(`${BASE}/tournaments`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    const h = [...document.querySelectorAll("h2, h3")].find((n) => (n.textContent || "").includes("作战日历"));
    (h ?? document.querySelector("[class*=calendar], [class*=Calendar]"))?.scrollIntoView({ block: "start" });
    window.scrollBy(0, -72);
  });
  await page.waitForTimeout(1600);
  await page.screenshot({ path: `${OUT}/calendar.png` });
  console.log("拍: calendar（月格区）");

  await page.goto(`${BASE}/points`, { waitUntil: "networkidle" });
  await settle(page);
  await page.screenshot({ path: `${OUT}/points.png` });
  console.log("拍: points");
  await ctx.close();
}

// ── 主题双联（匿名，首页）──
for (const [name, skin, mode] of [["theme-evo", "evo", "dark"], ["theme-evo-light", "evo", "light"]]) {
  const ctx = await newCtx({ skin, mode });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await settle(page);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log("拍:", name);
  await ctx.close();
}

// ── admin.png（owner token 注入：先落一次 storage 再重载，避开 init 竞态）──
{
  const ctx = await newCtx({ auth: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => (localStorage.getItem("apexnexus.auth") || "").length > 50,
    null,
    { timeout: 8000 },
  ).catch(() => console.log("auth 注入超时（继续赌网络）"));
  await page.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
  await settle(page, 3200); // 后台懒加载壳 + 看板 query 多
  await page.screenshot({ path: `${OUT}/admin.png` });
  console.log("拍: admin @", page.url());
  await ctx.close();
}

await browser.close();
console.log("=== 八镜完成 → docs/screenshots/ ===");
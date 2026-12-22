// 「版本更新」页截图（P30 / P30b 交付验收用）。
//
// 三张图：
//   40-upd-page.png      检查到新版本：1.3.0 → 1.4.0 + 迁移警示 + UPDATE 暗号闸（按钮置灰）
//   41-upd-armed.png     输入暗号后「开始更新」放行态
//   42-upd-progress.png  apply 后任务进度：canary 灰度观察窗 + 脱敏日志
//
// 为什么 mock 三个 update 接口而不是真跑 Updater：截图机是 Windows 开发栈，
// 宿主机没有 Updater 守护进程（check 会 503 updater_unavailable）——mock 的是
// 「服务器 Already 铺好 Updater」之后的形态，页面侧代码路径一毫不差。
// 真机联调走 docs/AUTO_UPDATE.md §5 的演练手册。
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:48773";
const JOB_ID = "20261222-161500-a1b2c3d";

const checkPayload = {
  data: {
    current_version: "1.3.0",
    current_commit: "9f3c1ab",
    latest_version: "1.4.0",
    has_update: true,
    changelog: [
      "## 1.4.0 · 2026-12-22",
      "",
      "- 自动更新链路：GHCR 镜像拉取 + 宿主 Updater + 灰度发布",
      "- canary：api 先走、30s 观察窗、web 再走，失败自动回滚",
      "- 权限键 update.manage：版本更新入口按角色分发",
      "- digest 审计留痕：pinned-* 注释写入 .env",
    ].join("\n"),
    requires_db_migrate: true,
    migrations_added: ["0036_metal_cup.sql", "0037_team_badge.sql"],
    published_at: "2026-12-22T07:20:00Z",
    target_api_image: "ghcr.io/ytmour/apexnexus-api:1.4.0",
    target_web_image: "ghcr.io/ytmour/apexnexus-web:1.4.0",
    manifest_cached_at: "2026-12-22T08:02:11Z",
  },
};

const statusPayload = {
  data: {
    job_id: JOB_ID,
    state: "waiting_healthy",
    failure_class: null,
    started_at: "2026-12-22T08:15:02Z",
    updated_at: "2026-12-22T08:15:41Z",
    deadline_at: "2026-12-22T08:17:02Z",
    phase_detail: "canary_stable",
    applied_api_digest: "sha256:9be2f41c07d3aa55",
    applied_web_digest: "sha256:41cc02d9e8b17f60",
    target: {
      api_image: "ghcr.io/ytmour/apexnexus-api:1.4.0",
      web_image: "ghcr.io/ytmour/apexnexus-web:1.4.0",
      version: "1.4.0",
    },
    previous: {
      api_image: "ghcr.io/ytmour/apexnexus-api:1.3.0",
      web_image: "ghcr.io/ytmour/apexnexus-web:1.3.0",
      version: "1.3.0",
    },
    rolled_back: false,
    logs: [
      { ts: "2026-12-22T08:15:02Z", level: "info", msg: "job 入队：1.3.0 → 1.4.0（canary 灰度）" },
      { ts: "2026-12-22T08:15:03Z", level: "info", msg: "docker compose pull api web 完成（2 镜像，-41MB 层复用）" },
      { ts: "2026-12-22T08:15:26Z", level: "info", msg: "digest 校验通过：api sha256:9be2f41c… web sha256:41cc02d9…" },
      { ts: "2026-12-22T08:15:31Z", level: "info", msg: "pg_dump 快照 dumps/20261222-161500-a1b2c3d.dump（18.2MB）" },
      { ts: "2026-12-22T08:15:33Z", level: "info", msg: "canary ①：docker compose up -d --no-deps api" },
      { ts: "2026-12-22T08:15:41Z", level: "info", msg: "api 健康 + 版本复核通过：1.4.0 (a1b2c3d)" },
      { ts: "2026-12-22T08:15:41Z", level: "info", msg: "canary 观察窗 30s：api 已在新版稳定运行（每 5s 复查）" },
    ],
  },
};

const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

// mock 三接口：check / apply / status（真 Updater 在服务器上，开发栈没有）
await page.route("**/api/admin/update/check**", (r) => r.fulfill({ json: checkPayload }));
await page.route("**/api/admin/update/apply**", (r) =>
  r.fulfill({ json: { data: { job_id: JOB_ID, state: "queued" } } }),
);
await page.route("**/api/admin/update/status**", (r) => r.fulfill({ json: statusPayload }));

// ---- 登录（照 shoot16 的既有凭据）----
await page.goto(`${BASE}/login`);
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});

// ---- 40：版本更新页（侧栏「版本更新」入口 + 有更新态 + 暗号闸）----
await page.goto(`${BASE}/admin/update`);
await page.waitForLoadState("networkidle");
await page.waitForTimeout(900);
// 侧栏 nav 是 overflow-y-auto 滚动容器，「数据备份 / 版本更新」在系统组尾部、
// 1050px 视口下折叠在线下面——滚到底让入口露脸（当前项高亮态一并入镜）。
await page.locator("nav").first().evaluate((el) => {
  el.scrollTop = el.scrollHeight;
});
await page.waitForTimeout(300);
console.log("url:", page.url());
await page.screenshot({ path: "../.shots/40-upd-page.png" });
console.log("40 ok");

// ---- 41：输入暗号 UPDATE → 按钮放行 ----
await page.locator('input[placeholder="UPDATE"]').fill("UPDATE");
await page.waitForTimeout(400);
await page.screenshot({ path: "../.shots/41-upd-armed.png" });
console.log("41 ok");

// ---- 42：点「开始更新」→ mock apply → 轮询拿到 canary 观察窗状态 ----
await page.getByRole("button", { name: "开始更新" }).click();
await page.waitForTimeout(3500); // 等轮询至少两轮 + 渲染稳定
const progress = page.getByText("任务进度").first();
await progress.scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(400);
await page.screenshot({ path: "../.shots/42-upd-progress.png" });
console.log("42 ok");

await browser.close();
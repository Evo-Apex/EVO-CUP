import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

await page.goto("http://127.0.0.1:48773/login");
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});

// 赛事战队管理：新布局（选择器进页头 + 下划线标签栏）
await page.goto("http://127.0.0.1:48773/admin/tournament-teams");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/20-tt-redesign.png", clip: { x: 260, y: 0, width: 1420, height: 620 } });
console.log("20 ok");

// 用户成绩管理：全量
await page.goto("http://127.0.0.1:48773/admin/player-stats");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/21-player-stats.png", clip: { x: 260, y: 0, width: 1420, height: 700 } });
console.log("21 ok");

// 选手卡片弹窗（行点名字）
const nameBtn = page.locator("tbody tr").first().locator("button").first();
if (await nameBtn.count()) {
  await nameBtn.click();
  await page.waitForTimeout(1400);
  await page.screenshot({ path: "../.shots/22-player-card.png", clip: { x: 260, y: 0, width: 1420, height: 900 } });
  console.log("22 ok");
}

await browser.close();
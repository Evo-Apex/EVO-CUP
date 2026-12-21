import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

await page.goto("http://127.0.0.1:48773/login");
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});

await page.goto("http://127.0.0.1:48773/admin/player-stats");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(1000);
// 玩家 tab：计数角标 + 排序下拉 + 自由人行
await page.screenshot({ path: "../.shots/28-players-fixed.png", clip: { x: 260, y: 0, width: 1420, height: 760 } });
console.log("28 ok");

// 对局 tab：按局分组
await page.getByRole("button", { name: /对局/ }).first().click();
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/29-matches-grouped.png", clip: { x: 260, y: 0, width: 1420, height: 640 } });
console.log("29 ok");

// 对局行改分弹窗：当前积分预览
const editBtn = page.locator("tbody tr").nth(1).locator("button").last();
if (await editBtn.count()) {
  await editBtn.click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: "../.shots/30-match-edit-points.png", clip: { x: 260, y: 0, width: 1420, height: 800 } });
  console.log("30 ok");
}

await browser.close();
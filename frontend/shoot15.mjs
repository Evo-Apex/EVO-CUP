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
await page.waitForTimeout(900);

// 对局 tab
await page.getByRole("button", { name: /对局/ }).first().click();
await page.waitForTimeout(700);

// 传奇统计按钮
const btn = page.getByRole("button", { name: /传奇统计/ }).first();
console.log("legend btn count:", await btn.count());
await btn.click();
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/31-legend-stats.png", clip: { x: 260, y: 0, width: 1420, height: 860 } });
console.log("31 ok");

// 对局视图（带传奇统计按钮的工具栏）
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
await page.screenshot({ path: "../.shots/32-matches-legend-btn.png", clip: { x: 260, y: 0, width: 1420, height: 560 } });
console.log("32 ok");

await browser.close();
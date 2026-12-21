import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

await page.goto("http://127.0.0.1:48773/login");
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});
await page.goto("http://127.0.0.1:48773/admin/tournament-teams");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(800);

// ① 页面整体（选择器收起 + 报名列表）
await page.screenshot({ path: "../.shots/09-tt-page.png" });
console.log("page ok");

// ② 选择器展开（进行中）
await page.locator('button[aria-haspopup="listbox"]').first().click();
await page.waitForTimeout(400);
await page.screenshot({ path: "../.shots/10-tt-picker-active.png" });
console.log("picker active ok");

// ③ 切到已结束
await page.locator('button:has-text("已结束")').first().click();
await page.waitForTimeout(400);
await page.screenshot({ path: "../.shots/11-tt-picker-finished.png" });
console.log("picker finished ok");

// ④ 回进行中 + 搜 7013 + 选第一场
await page.locator('button:has-text("进行中")').first().click();
await page.waitForTimeout(200);
await page.locator('input[placeholder="搜索赛事名称…"]').fill("7013");
await page.waitForTimeout(400);
await page.locator('[role="option"]').first().click();
await page.waitForTimeout(800);

// ⑤ 战队名单标签 → 第一行的审核
await page.locator('button:has-text("战队名单")').first().click();
await page.waitForTimeout(900);
const reviewBtn = page.locator('button[title="审核这条报名"]').first();
await reviewBtn.scrollIntoViewIfNeeded();
await reviewBtn.click();
await page.waitForTimeout(900);
const dlg = page.locator('[role="dialog"]').last();
await dlg.screenshot({ path: "../.shots/12-tt-review-merc.png" });
console.log("review merc ok");

await browser.close();
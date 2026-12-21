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
// 玩家 tab（默认）：勾选两行让批量按钮出现
const boxes = page.locator("tbody input[type=checkbox]");
if (await boxes.count() >= 2) {
  await boxes.nth(0).check();
  await boxes.nth(1).check();
}
await page.waitForTimeout(400);
await page.screenshot({ path: "../.shots/23-players-batch.png", clip: { x: 260, y: 0, width: 1420, height: 720 } });
console.log("23 ok");

// 战队 tab
await page.getByRole("button", { name: "战队" }).first().click();
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/24-teams-view.png", clip: { x: 260, y: 0, width: 1420, height: 620 } });
console.log("24 ok");

// 对局 tab
await page.getByRole("button", { name: "对局" }).first().click();
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/25-matches-view.png", clip: { x: 260, y: 0, width: 1420, height: 620 } });
console.log("25 ok");

// 对局行改分弹窗
const editBtn = page.locator("tbody tr").first().locator("button").last();
if (await editBtn.count()) {
  await editBtn.click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: "../.shots/26-match-edit.png", clip: { x: 260, y: 0, width: 1420, height: 800 } });
  console.log("26 ok");
  await page.keyboard.press("Escape");
}

// 玩家 tab 行改分弹窗
await page.getByRole("button", { name: "玩家" }).first().click();
await page.waitForTimeout(800);
const penBtn = page.locator("tbody tr").first().locator("button").last();
if (await penBtn.count()) {
  await penBtn.click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: "../.shots/27-elo-adjust.png", clip: { x: 260, y: 0, width: 1420, height: 800 } });
  console.log("27 ok");
}

await browser.close();
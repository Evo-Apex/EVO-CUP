import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

await page.goto("http://127.0.0.1:48773/login");
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});

const shots = [
  ["tournament-teams", "13-strip-tournament-teams.png"],
  ["users", "14-strip-users.png"],
  ["tournaments", "15-strip-tournaments.png"],
  ["teams", "16-strip-teams.png"],
];
for (const [route, file] of shots) {
  await page.goto(`http://127.0.0.1:48773/admin/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(900);
  await page.screenshot({ path: `../.shots/${file}`, clip: { x: 260, y: 0, width: 1420, height: 560 } });
  console.log(file, "ok");
}

await browser.close();
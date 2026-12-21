import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

await page.goto("http://127.0.0.1:48773/login");
await page.locator('input:not([type="password"])').first().fill("owner");
await page.locator('input[type="password"]').first().fill("IVz0C3LrfEWeyuOu");
await page.locator('button[type="submit"]').first().click();
await page.waitForURL(/admin/, { timeout: 15000 }).catch(() => {});

// G1：战队 tab → 档案 → teams 页 q 预填
await page.goto("http://127.0.0.1:48773/admin/player-stats");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(800);
await page.getByRole("button", { name: /战队/ }).first().click();
await page.waitForTimeout(700);
await page.locator("tbody tr").first().getByText("档案").click();
await page.waitForURL(/admin\/teams/, { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(900);
console.log("teams url:", page.url());
await page.screenshot({ path: "../.shots/33-teams-q-prefill.png", clip: { x: 260, y: 0, width: 1420, height: 560 } });
console.log("33 ok");

// G2：对局 tab → #103 测试战队行改分 → 同局已占名次提示
await page.goto("http://127.0.0.1:48773/admin/player-stats");
await page.waitForLoadState("networkidle");
await page.waitForTimeout(800);
await page.getByRole("button", { name: /对局/ }).first().click();
await page.waitForTimeout(800);
// 找测试战队 #103 那行的改分铅笔（第103局组头下第一队行）
const rows = page.locator("tbody tr");
const n = await rows.count();
let clicked = false;
for (let i = 0; i < n; i++) {
  const txt = await rows.nth(i).innerText().catch(() => "");
  if (txt.includes("测试战队") && txt.includes("#2")) {
    // 这行是名次#2？不，找局号103组下的测试战队行
  }
}
// 直接点第一个非组头行的改分按钮：组头是 colSpan 行，队行有铅笔
const penBtns = page.locator("tbody tr td:last-child button");
const pc = await penBtns.count();
console.log("pencil count:", pc);
// 点第二支队行（同局第二队 SUB 的铅笔）—— 第一队测试战队
for (let i = 0; i < pc; i++) {
  const rowTxt = await penBtns.nth(i).locator("xpath=ancestor::tr").innerText().catch(() => "");
  if (rowTxt.includes("测试战队")) {
    await penBtns.nth(i).click();
    clicked = true;
    break;
  }
}
if (!clicked && pc > 0) await penBtns.nth(0).click();
await page.waitForTimeout(800);
await page.screenshot({ path: "../.shots/34-edit-taken.png", clip: { x: 260, y: 0, width: 1420, height: 800 } });
console.log("34 ok");

// G3：玩家 tab 排序切击杀（服务端全量）
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await page.getByRole("button", { name: /玩家/ }).first().click();
await page.waitForTimeout(600);
const sortSel = page.locator("select").first();
await sortSel.selectOption("kills");
await page.waitForTimeout(900);
await page.screenshot({ path: "../.shots/35-sort-kills.png", clip: { x: 260, y: 0, width: 1420, height: 700 } });
console.log("35 ok");

await browser.close();
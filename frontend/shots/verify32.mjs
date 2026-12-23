import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "msedge" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 } });
const USER = { id: "u-admin", username: "YMumu", nickname: "YMumu", role: "admin", avatarUrl: "" };
const PERMS = ["page.admin", "tournaments.manage", "registrations.manage", "teams.manage",
  "teams.members", "users.manage", "page.users", "page.stats", "ep.manage", "shop.manage"];
await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ["apexnexus.auth", JSON.stringify({ token: "fake", user: USER })]);

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// 三场全结束：t-old 上次选择（12-01）、t-mid 12-20、t-new 最近开赛 12-22
const T = [
  { id: "t-old", slug: "t-old", title: "归档·EVO 训练赛 #0", status: "finished", kind: "official", startsAt: iso(NOW - 30*86400e3), updatedAt: iso(NOW - 25*3600e3) },
  { id: "t-mid", slug: "t-mid", title: "缓冲·EVO 训练赛 #1", status: "finished", kind: "official", startsAt: iso(NOW - 3*86400e3), updatedAt: iso(NOW - 2*3600e3) },
  { id: "t-new", slug: "t-new", title: "EVO 常规训练赛 #3", status: "finished", kind: "official", startsAt: iso(NOW - 86400e3), updatedAt: iso(NOW - 86400e3) },
];
// 模拟「上次停在 t-old」
await ctx.addInitScript((v) => localStorage.setItem("apexnexus:admin-tournament-selection", v), "t-old");

await ctx.route("**/api/**", async (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;
  let body = {};
  if (p === "/api/admin/tournaments") body = { items: T };
  else if (p === "/api/tournaments/t-new") body = { tournament: { ...T[2], description: "", coverUrl: "", brand: "evo-cup", registrationClosesAt: iso(NOW + 86400e3), registrationMode: "auto", maxTeams: 20, kindLabel: "官方", modeLabel: "大逃杀", teamSize: 3, mercenaryEnabled: false, format: "battle_royale", mode: "battle_royale", minAverageElo: 0, reviewRequired: false, metalExemptionEnabled: false, greenExemptionEnabled: false, eloEnabled: false, eloWeight: 1, matchPointThreshold: 0, killsCapPerMatch: 0, totalMatches: 0, rewardType: "none", rewards: [], landingMode: "random", landingMaps: ["worlds-edge"], landingOrder: "snake", landingLead: 60, landingSeconds: 60, champion: null }, registrations: [] };
  else if (p.startsWith("/api/tournaments")) body = { items: T };
  else if (p === "/api/notifications") body = { items: [], total: 0 };
  else if (p === "/api/me/captain-qq-groups") body = { groups: {} };
  else if (p === "/api/me/permissions") body = { permissions: PERMS };
  else if (p === "/api/tournaments/t-new/landing") body = { mode: "random", phase: "open", maps: [{ id: "worlds-edge", name: "世界尽头", spots: [] }], order: "snake", seconds: 60, drawAt: iso(NOW - 86400e3), startAt: iso(NOW + 86400e3), now: iso(NOW), teams: [], current: "", makeup: false, turnEnds: null, upcoming: [] };
  else if (p === "/api/tournaments/t-new/standings") body = { tournamentId: "t-new", status: "finished", format: "battle_royale", roundsPlayed: 0, matchPointThreshold: 0, killsCapPerMatch: 0, totalMatches: 0, updatedAt: iso(NOW), champion: null, rows: [] };
  else if (p === "/api/admin/todos") body = { pendingPlayers: 0, pendingTeams: 0, todayTournaments: 0, matchesWithoutResults: 0, tournaments: [] };
  else if (p === "/api/admin/stats") body = { users: 0, teams: 0, tournaments: 3, ongoing: 0, registrations: 0, waitlist: 0, statusBreakdown: [], recentRegistrations: [] };
  else if (p === "/api/admin/analytics") body = { daily: [], totals: { pageviews: 0, sessions: 0, registrations: 0 } };
  else if (p === "/api/admin/feedback") body = { items: [] };
  else if (p === "/api/admin/audit") body = { items: [] };
  else if (p === "/api/me") body = USER;
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: body }) });
});
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERR:", e.message.slice(0, 140)));

// ── 场景 A：从总览页点侧栏「赛事战队管理」——旧选择 t-old 应被顶开 ──
await page.goto("http://localhost:4175/admin", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
await page.click("a:has-text('赛事战队管理')");
await page.waitForTimeout(1800);
console.log("A 落点 URL:", page.url());
console.log("A 期望 t-new（最近开赛），非 t-old（旧选择）→",
  page.url().includes("event=t-new") ? "PASS" : "FAIL");
// 波 P33：侧栏高亮必须落在「赛事战队管理」，不是父级「赛事」
const activeLinks = await page.locator("aside a[aria-current], nav a[aria-current], a[aria-current]").allTextContents();
const activeTexts = JSON.stringify(activeLinks);
const activeOnly = activeTexts.filter((x) => !/^赛事ops|^赛事teams/.test(x) === false);
console.log("A 高亮项 =", activeTexts,
  "→", activeTexts.length === 1 && activeTexts[0].includes("赛事战队管理") ? "PASS（唯一命中）" : "CHECK");
const sidebarShot = page.locator("aside, nav").first();
await sidebarShot.screenshot({ path: "shots/out/sidebar-p33.png" }).catch(() => {});

// ── 场景 B：赛事管理列表归档缓冲 ──
// t-old 结束 25h 前归档；t-mid 2h 前（缓冲内）可见；t-new 24h 整可见。
await page.goto("http://localhost:4175/admin/tournaments", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
const text1 = await page.locator("main").innerText();
console.log("B1 默认列表: 归档隐藏 =", !text1.includes("归档·"), "| 缓冲内可见 =", text1.includes("缓冲·"), "| 新结束可见 =", text1.includes("#3"));
// 状态筛选切「已结束」→ 全部展开
const sel = page.locator("#tour-status");
await sel.selectOption("finished");
await page.waitForTimeout(900);
const text2 = await page.locator("main").innerText();
console.log("B2 已结束视图: 全部可见 =", text2.includes("归档·") && text2.includes("缓冲·") && text2.includes("#3"));

// ── 场景 C：随机跳点横幅（玩家端赛事页落点区）──
// 新开上下文直达（清 query 缓存与旧页状态）。
{
  const ctx2 = await browser.newContext({ viewport: { width: 1680, height: 1050 } });
  await ctx2.addInitScript(([k, v]) => localStorage.setItem(k, v), ["apexnexus.auth", JSON.stringify({ token: "fake", user: USER })]);
  await ctx2.route("**/api/**", async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    let body = {};
    if (p === "/api/tournaments/t-new/landing") body = { mode: "random", phase: "open", maps: [{ id: "worlds-edge", name: "世界尽头", spots: [] }], order: "snake", seconds: 60, drawAt: iso(NOW - 86400e3), startAt: iso(NOW + 86400e3), now: iso(NOW), teams: [], current: "", makeup: false, turnEnds: null, upcoming: [] };
    else if (p === "/api/tournaments/t-new/standings") body = { tournamentId: "t-new", status: "finished", format: "battle_royale", roundsPlayed: 0, matchPointThreshold: 0, killsCapPerMatch: 0, totalMatches: 0, updatedAt: iso(NOW), champion: null, rows: [] };
    else if (p === "/api/tournaments/t-new") body = { tournament: { ...T[2], mode: "battle_royale", format: "battle_royale", description: "", coverUrl: "", brand: "evo-cup", registrationClosesAt: iso(NOW + 86400e3), registrationMode: "auto", maxTeams: 20, kindLabel: "官方", modeLabel: "大逃杀", teamSize: 3, mercenaryEnabled: false, minAverageElo: 0, reviewRequired: false, metalExemptionEnabled: false, greenExemptionEnabled: false, eloEnabled: false, eloWeight: 1, matchPointThreshold: 0, killsCapPerMatch: 0, totalMatches: 0, rewardType: "none", rewards: [], landingMode: "random", landingMaps: ["worlds-edge"], landingOrder: "snake", landingLead: 60, landingSeconds: 60, champion: null }, registrations: [] };
    else if (p.startsWith("/api/tournaments")) body = { items: T };
    else if (p === "/api/notifications") body = { items: [], total: 0 };
    else if (p === "/api/me/captain-qq-groups") body = { groups: {} };
    else if (p === "/api/me/permissions") body = { permissions: PERMS };
    else if (p === "/api/me") body = USER;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: body }) });
  });
  const pg2 = await ctx2.newPage();
  pg2.on("console", (m) => { if (m.type() === "error") console.log("C-CONSOLE:", m.text().slice(0, 300)); });
  pg2.on("request", (rq) => { const url = rq.url(); if (url.includes("/api/tournaments")) console.log("C-REQ:", url.replace("http://localhost:4175","")); });
  await pg2.goto("http://localhost:4175/tournaments/t-new", { waitUntil: "networkidle" });
  await pg2.waitForTimeout(2000);
  const ctext = await pg2.locator("body").innerText();
  console.log("C #landing 存在 =", (await pg2.locator("#landing").count()) === 1,
    "| 横幅 =", ctext.includes("落点由游戏内随机"),
    "| 无重抽按钮 =", !ctext.includes("重新抽签"));
  await pg2.screenshot({ path: "shots/out/diag-c2.png" });
  await ctx2.close();
}

// ── 场景 D：侧栏二次点击稳定性 ──
await page.goto("http://localhost:4175/admin", { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
await page.click("a:has-text('赛事战队管理')");
await page.waitForTimeout(1500);
console.log("D 二次点击落点 =", page.url().includes("event=t-new") ? "PASS" : "FAIL");

console.log("=== 场景 A/B/C/D 完成 ===");
await browser.close();

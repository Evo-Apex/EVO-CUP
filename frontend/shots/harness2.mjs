// 追加镜头 ⑥⑦：从卡片链接落在已结束赛事 → 页头「切回进行中」直达钮 → 一键跳回。
import { chromium } from "playwright";

const BASE = "http://localhost:4173";
const NOW = "2026-12-22T12:00:00Z";
const mk = (id, title, status) => ({
  id, slug: id, title, status, description: "", coverUrl: "", brand: "apexnexus",
  startsAt: "2026-11-01T14:00:00Z", registrationClosesAt: "", registrationMode: "deadline",
  registrationDeadline: null, maxTeams: 32, format: "swiss", kind: "official", mode: "teams",
  teamSize: 3, entryMode: "teams", reviewRequired: true, rosterPublished: true,
});
const TOURNAMENTS = { items: [
  mk("t-e3", "娱乐挑战赛 #3", "ongoing"),
  mk("t-e2", "娱乐挑战赛 #2", "finished"),
  mk("t-e1", "娱乐挑战赛 #1", "finished"),
]};
const PERMS = ["page.admin", "tournaments.manage", "registrations.manage", "teams.manage",
  "teams.members", "users.manage", "page.users", "page.stats"];
const REG_ROWS = { items: [{ id: "r9", status: "confirmed", reviewStatus: "approved", slot: "main",
  waitlistPos: 0, createdAt: NOW, team: { id: "tm9", name: "旧日回响", tag: "ECHO", logoUrl: "" },
  teamSize: 3, tournamentId: "t-e1", tournamentTitle: "娱乐挑战赛 #1", teamAvgElo: 2500 }],
  published: true, count: 1, avgElo: 2500 };
const USER = { id: "u-admin", username: "YMumu", nickname: "YMumu", role: "admin", avatarUrl: "" };

const browser = await chromium.launch({ channel: "msedge" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ["apexnexus.auth", JSON.stringify({ token: "fake", user: USER })]);
await ctx.route("**/api/**", async (route) => {
  const p = new URL(route.request().url()).pathname;
  let body = {};
  if (p === "/api/admin/tournaments") body = TOURNAMENTS;
  else if (p === "/api/admin/registrations") body = REG_ROWS;
  else if (p === "/api/me/permissions") body = { permissions: PERMS };
  else if (p === "/api/admin/stats") body = { tournaments: 3, ongoing: 1, teams: 9, registrations: 1, mercenaryOpen: 0, statusBreakdown: [] };
  else if (p === "/api/me/captain-qq-groups") body = { groups: {} };
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: body }) });
});
const page = await ctx.newPage();

// ⑥ 模拟从赛事列表卡片点「管理」进来——落在已结束的 #1
await page.goto(`${BASE}/admin/tournaments/teams?event=t-e1&tab=roster`, { waitUntil: "networkidle" });
await page.waitForTimeout(1800);
await page.screenshot({ path: "shots/out/06-finished-with-jump.png" });

// ⑦ 点「切回进行中」
const jump = page.locator('button:has-text("切回进行中的赛事")');
console.log("jump btn:", await jump.count());
await jump.first().click();
await page.waitForTimeout(1500);
console.log("URL after jump:", page.url());
await page.screenshot({ path: "shots/out/07-jumped-back-active.png" });
await browser.close();
console.log("DONE");
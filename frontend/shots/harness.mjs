// 本地截图 harness：vite preview + playwright 路由 mock。
// 跑法：cd frontend && npx vite preview --port 4173 &  node shots/harness.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = "http://localhost:4173";
mkdirSync("shots/out", { recursive: true });

const NOW = "2026-12-22T12:00:00Z";
const mk = (id, title, status, extra = {}) => ({
  id, slug: id, title, description: "", coverUrl: "", brand: "apexnexus",
  startsAt: status === "ongoing" ? "2026-12-22T14:00:00Z" : "2026-11-01T14:00:00Z",
  registrationClosesAt: "2026-12-22T13:30:00Z", registrationMode: "deadline",
  registrationDeadline: null, maxTeams: 32, format: "swiss", kind: "official",
  mode: "teams", teamSize: 3, entryMode: "teams", reviewRequired: true,
  rosterPublished: true, status, ...extra,
});

// 8 场赛事：1 场进行中（娱乐挑战赛 #3）+ 7 场已结束——复刻用户截图的统计条。
const TOURNAMENTS = { items: [
  mk("t-e3", "娱乐挑战赛 #3", "ongoing"),
  mk("t-e2", "娱乐挑战赛 #2", "finished"),
  mk("t-e1", "娱乐挑战赛 #1", "finished"),
  mk("t-c1", "社区杯 · 冬季赛", "finished", { kind: "community" }),
  mk("t-c2", "社区杯 · 秋季赛", "finished", { kind: "community" }),
  mk("t-r1", "青铜联赛 S3", "finished"),
  mk("t-r2", "白银联赛 S2", "finished"),
  mk("t-r3", "黄金联赛 S1", "finished"),
]};

const PERMS = ["page.admin", "tournaments.manage", "registrations.manage", "teams.manage",
  "teams.members", "users.manage", "page.users", "page.stats", "page.news", "page.feedback",
  "page.chat", "page.penalty", "page.audit", "page.backup", "page.settings",
  "page.permissions", "page.appeals", "page.apply", "page.analytics"];

const REG_ROWS = { items: [
  { id: "r1", status: "pending", reviewStatus: "info_requested", slot: "main", waitlistPos: 0,
    createdAt: NOW, team: { id: "tm1", name: "夜行小队", tag: "NYX", logoUrl: "" }, teamSize: 3,
    tournamentId: "t-e3", tournamentTitle: "娱乐挑战赛 #3", teamAvgElo: 2450,
    contactQq: "123456789", reviewNote: "段位截图换成最新赛季的" },
  { id: "r2", status: "confirmed", reviewStatus: "approved", slot: "main", waitlistPos: 0,
    createdAt: NOW, team: { id: "tm2", name: "白昼行者", tag: "DAY", logoUrl: "" }, teamSize: 3,
    tournamentId: "t-e3", tournamentTitle: "娱乐挑战赛 #3", teamAvgElo: 2610 },
  { id: "r3", status: "pending", reviewStatus: "rejected", slot: "main", waitlistPos: 0,
    createdAt: NOW, team: { id: "tm3", name: "午夜猎手", tag: "MID", logoUrl: "" }, teamSize: 3,
    tournamentId: "t-e3", tournamentTitle: "娱乐挑战赛 #3", teamAvgElo: 2380,
    contactQq: "987654321", reviewNote: "队名和标签对不上战绩页" },
], published: true, count: 3, avgElo: 2480 };

const STATS = { tournaments: 8, ongoing: 1, teams: 110, registrations: 170, mercenaryOpen: 12,
  statusBreakdown: [{ status: "pending", count: 2 }, { status: "confirmed", count: 1 }] };

const MY_ROWS = { items: [
  { id: "mr1", status: "pending", reviewStatus: "info_requested",
    reviewNote: "段位截图是上上赛季的，补一张当前赛季的", slot: "main", waitlistPos: 0,
    solo: false, teamName: "夜行小队", teamTag: "NYX", createdAt: NOW,
    manualReviewRequired: true, tournament: mk("t-e3", "娱乐挑战赛 #3", "checkin") },
  { id: "mr2", status: "confirmed", reviewStatus: "approved", reviewNote: "", slot: "main",
    waitlistPos: 0, solo: false, teamName: "夜行小队", teamTag: "NYX", createdAt: NOW,
    tournament: mk("t-e2", "娱乐挑战赛 #2", "finished") },
]};

const USER = { id: "u-admin", username: "YMumu", nickname: "YMumu", role: "admin",
  avatarUrl: "", email: "ymumu@apexcup.xyz", verifyStatus: "approved" };

function fixtureFor(pathname) {
  if (pathname === "/api/admin/tournaments" || pathname === "/api/tournaments") return TOURNAMENTS;
  if (pathname === "/api/admin/registrations") return REG_ROWS;
  if (pathname === "/api/me/permissions") return { permissions: PERMS };
  if (pathname === "/api/admin/stats") return STATS;
  if (pathname === "/api/admin/users") return { items: [], total: 110 };
  if (pathname === "/api/admin/player-verifications") return { items: [], total: 0 };
  if (pathname === "/api/me/registrations") return MY_ROWS;
  if (pathname === "/api/me") return USER;
  if (pathname.startsWith("/api/announcements")) return { items: [] };
  if (pathname === "/api/me/captain-qq-groups") return { groups: {} };
  if (pathname === "/api/notifications") return { items: [], total: 0 };
  if (pathname.startsWith("/api/tournaments")) return TOURNAMENTS;
  return {};
}

const browser = await chromium.launch({ channel: "msedge" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1.5 });
await ctx.addInitScript(([key, value]) => {
  window.localStorage.setItem(key, value);
}, ["apexnexus.auth", JSON.stringify({ token: "fake-jwt", user: USER })]);

await ctx.route("**/api/**", async (route) => {
  const url = new URL(route.request().url());
  const body = fixtureFor(url.pathname);
  await route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ data: body }) });
});

const page = await ctx.newPage();
const shot = (name) => page.screenshot({ path: `shots/out/${name}.png` });
const settle = async (ms = 1500) => { await page.waitForTimeout(ms); };

// ① 侧栏进入（无 ?event）——选择框应自动落在进行中的赛事
await page.goto(`${BASE}/admin/tournaments/teams`, { waitUntil: "networkidle" });
await settle(1800);
console.log("URL:", page.url());
await shot("01-teams-sidebar-entry");

// ② 选择框展开
const pickerBtn = page.locator('button[aria-haspopup="listbox"]');
await pickerBtn.click();
await settle(700);
await shot("02-picker-open");
await page.keyboard.press("Escape");

// ③ 报名审核 tab
await page.getByRole("tab", { name: "报名审核" }).or(page.locator('button:has-text("报名审核")')).first().click();
await settle(1800);
await shot("03-review-tab");

// ④ 用户侧：参与的赛事 → 重交按钮
await page.goto(`${BASE}/my-tournaments`, { waitUntil: "networkidle" });
await settle(1800);
await shot("04-my-tournaments");
const resubmit = page.locator('button:has-text("重新提交审核")').first();
if (await resubmit.count()) {
  await resubmit.click();
  await settle(700);
  await shot("05-resubmit-dialog");
} else {
  console.log("!! 重交按钮未出现");
}

await browser.close();
console.log("DONE");
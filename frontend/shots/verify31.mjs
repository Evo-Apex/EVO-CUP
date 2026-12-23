import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "msedge" });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 } });
const USER = { id: "u-admin", username: "YMumu", nickname: "YMumu", role: "admin", avatarUrl: "" };
await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ["apexnexus.auth", JSON.stringify({ token: "fake", user: USER })]);
// 全结束场景：t-old（12-01 开赛）、t-new（12-20 开赛）——都已结束
const T = [
  { id: "t-old", slug: "t-old", title: "EVO 常规训练赛 #1", status: "finished", kind: "official", startsAt: "2026-12-01T14:00:00Z" },
  { id: "t-new", slug: "t-new", title: "EVO 常规训练赛 #3", status: "finished", kind: "official", startsAt: "2026-12-20T14:00:00Z" },
];
await ctx.route("**/api/**", async (route) => {
  const p = new URL(route.request().url()).pathname;
  const q = new URL(route.request().url()).searchParams.get("q");
  let body = {};
  if (p === "/api/admin/tournaments") body = { items: T };
  else if (p.startsWith("/api/tournaments")) body = { items: T };
  else if (p === "/api/notifications") body = { items: [], total: 0 };
  else if (p === "/api/me/captain-qq-groups") body = { groups: {} };
  else if (p === "/api/admin/ep/users") body = { items: [{ id: "u1", username: "wraith_king", nickname: "Wraith" }, { id: "u2", username: "octane_rush", nickname: "Octane" }] };
  else if (p === "/api/me/permissions") body = { permissions: ["page.admin", "tournaments.manage", "registrations.manage", "teams.manage", "teams.members", "users.manage", "page.users", "page.stats", "ep.manage", "shop.manage"] };
  else if (p === "/api/admin/ep/tournaments") body = { items: [] };
  else if (p === "/api/me") body = USER;
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: body }) });
});
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERR:", e.message.slice(0, 150)));
// 1) 落点：全结束 → 应落 t-new（最近开赛）
await page.goto("http://localhost:4174/admin/tournaments/teams", { waitUntil: "networkidle" });
await page.waitForTimeout(1800);
console.log("landing URL:", page.url());
// 2) EP 账户与调整：进页即有数据
await page.goto("http://localhost:4174/admin/ep", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.click("text=账户与调整");
await page.waitForTimeout(1200);
const rows = await page.locator("table tbody tr, [role=option], li").count();
const hasWraith = await page.locator("text=wraith_king").count();
console.log("EP accounts rows:", rows, "| wraith visible:", hasWraith > 0);
await page.screenshot({ path: "shots/out/ep-accounts.png" });
await browser.close();

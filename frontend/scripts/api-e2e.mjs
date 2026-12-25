#!/usr/bin/env node
/**
 * ApexNexus 接口端到端自检（无浏览器、无 psql 依赖，Node 18+ 即可跑）。
 *
 * 用途：
 *   - 本地：`node frontend/scripts/api-e2e.mjs`（默认打 48880，验证码用 .env 的固定答案）；
 *   - 容器：`API_BASE=http://127.0.0.1:49880/api CAPTCHA_DEV_CODE=246810 node ...`；
 *   - CI：docs/ci 里由 docker compose 起栈后跑，失败即以非 0 退出。
 *
 * 覆盖：注册验证码（缺失/错误/正确）、邀请码入队与一人一队、选手卡片、
 * 管理员用户编辑/改角色/删用户、维护员越权、建赛/跳点模式/删赛、
 * 落点设置、报名批量判罚与恢复、审计检索、今日待办。
 *
 * 设计约定：
 *   - 每个断言打印 PASS/FAIL，最后汇总；任何失败让进程退出码为 1；
 *   - 所有写操作都自己收尾（删用户/恢复报名/重置跳点），可重复执行；
 *   - 429 时按 Retry-After 重试一次，兼容容器里限流默认开启的场景。
 */
const BASE = (process.env.API_BASE || "http://127.0.0.1:48880/api").replace(/\/$/, "");
const DEV_CODE = process.env.CAPTCHA_DEV_CODE || "246810";
const stamp = Date.now().toString(36).slice(-6);
// 战队名只允许英文字母，用时间派生的字母后缀保证唯一。
const letterSuffix = Array.from({ length: 6 }, (_, i) =>
  String.fromCharCode(97 + ((Date.now() + i * 7) % 26)),
).join("");

let pass = 0;
const failures = [];

function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name} = ${actual}`);
  } else {
    failures.push(`${name} 期望 ${expected} 实际 ${actual}`);
    console.log(`  FAIL  ${name} 期望 ${expected} 实际 ${actual}`);
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

async function call(method, path, body, token, retried = false) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (res.status === 429 && !retried) {
    const wait = Number(res.headers.get("retry-after") || 2);
    await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000 + 200));
    return call(method, path, body, token, true);
  }
  return { status: res.status, data };
}

async function login(loginName, password = "apexnexus2026") {
  const res = await call("POST", "/auth/login", { login: loginName, password });
  return res.data?.data?.token ?? "";
}

async function register(username, email, captchaCode = DEV_CODE) {
  const cap = await call("GET", "/auth/captcha");
  const id = cap.data?.data?.id ?? "";
  const res = await call("POST", "/auth/register", {
    username,
    email,
    password: "ApexNexus2026!",
    captchaId: id,
    captchaCode,
  });
  return res;
}

const playerA = `e2e_a_${stamp}`;
const playerB = `e2e_b_${stamp}`;

async function main() {
  section("0. 健康检查");
  const health = await call("GET", "/health");
  check("GET /health", health.status, 200);

  section("1. 注册验证码");
  const cap = await call("GET", "/auth/captcha");
  check("签发验证码", cap.status, 200);
  check("验证码是 SVG data URI", String(cap.data?.data?.image).startsWith("data:image/svg+xml;base64,"), true);

  const noCaptcha = await call("POST", "/auth/register", {
    username: `${playerA}_x`,
    email: `${playerA}_x@apexnexus.gg`,
    password: "ApexNexus2026!",
  });
  check("不带验证码被拒", noCaptcha.status, 400);

  const wrong = await call("POST", "/auth/register", {
    username: playerA,
    email: `${playerA}@apexnexus.gg`,
    password: "ApexNexus2026!",
    captchaId: cap.data?.data?.id,
    captchaCode: "000000",
  });
  check("验证码答错被拒", wrong.status, 400);

  const regA = await register(playerA, `${playerA}@apexnexus.gg`);
  check("注册 A（队长号）", regA.status, 201);
  const tokenA = regA.data?.data?.token ?? "";
  const userAId = regA.data?.data?.user?.id ?? "";

  const regB = await register(playerB, `${playerB}@apexnexus.gg`);
  check("注册 B（队员号）", regB.status, 201);
  const tokenB = regB.data?.data?.token ?? "";
  const userBId = regB.data?.data?.user?.id ?? "";

  // 选手资料 + 赛事组审核：建队的前置条件
  const profileA = await call("PATCH", "/me", {
    nickname: `E2E A ${stamp}`,
    qq: "123456789",
    eaId: "E2E-CAPTAIN-A",
    rankTier: "diamond",
    rankScreenshotUrl: "https://example.com/rank-a.png",
    historyRankScreenshotUrl: "https://example.com/history-a.png",
  }, tokenA);
  check("完善选手资料 A", profileA.status, 200);
  const verifyA = await call("POST", "/me/verify", { note: "E2E 审核" }, tokenA);
  check("提交选手审核 A", verifyA.status, 200);
  const profileB = await call("PATCH", "/me", {
    nickname: `E2E B ${stamp}`,
    qq: "223456789",
    eaId: "E2E-MEMBER-B",
    rankTier: "platinum",
    rankScreenshotUrl: "https://example.com/rank-b.png",
    historyRankScreenshotUrl: "https://example.com/history-b.png",
  }, tokenB);
  check("完善选手资料 B", profileB.status, 200);
  const verifyB = await call("POST", "/me/verify", { note: "E2E 审核" }, tokenB);
  check("提交选手审核 B", verifyB.status, 200);

  const adminToken = await login("referee");
  const queue = await call("GET", "/admin/player-verifications?status=pending&limit=50", undefined, adminToken);
  check("选手审核队列", queue.status, 200);
  const requestInfo = await call("PATCH", `/admin/player-verifications/${userAId}`, {
    action: "request_info",
    note: "请补历史段位图",
  }, adminToken);
  check("要求补充资料", requestInfo.status, 200);
  check("审核备注可见", requestInfo.data?.data?.verifyNote, "请补历史段位图");
  for (const id of [userAId, userBId]) {
    const res = await call("PATCH", `/admin/player-verifications/${id}`, { status: "approved" }, adminToken);
    check(`审核通过 ${id.slice(0, 6)}`, res.status, 200);
  }

  section("2. 战队：建队 → 审核 → 队长邀请 → 选手同意");
  const created = await call("POST", "/teams", { name: `EESquad${letterSuffix}`, tag: `E${stamp.slice(-3).toUpperCase()}` }, tokenA);
  check("建队", created.status, 201);
  if (created.status !== 201) console.log("  CREATE TEAM ERR:", created.data);
  const teamId = created.data?.data?.id ?? "";
  check("新队待审核", created.data?.data?.verifyStatus, "pending");
  const teamApprove = await call("PATCH", `/admin/teams/${teamId}`, { verifyStatus: "approved" }, adminToken);
  check("赛事组审核战队", teamApprove.status, 200);

  // 2026-12-15 起入队只走队长邀请、选手同意，入队申请接口已删除。
  const inviteB = await call("POST", `/teams/${teamId}/invites`, { userId: userBId }, tokenA);
  check("队长邀请 B", inviteB.status, 201);
  const acceptB = await call("POST", `/invites/${inviteB.data?.data?.id}/accept`, {}, tokenB);
  check("B 接受入队", acceptB.status, 200);
  const afterJoin = await call("GET", `/teams/${teamId}`, undefined, tokenA);
  check("入队后成员数", afterJoin.data?.data?.memberCount, 2);
  const dupInvite = await call("POST", `/teams/${teamId}/invites`, { userId: userBId }, tokenA);
  check("已在队重复邀请被拒", dupInvite.status, 409);

  section("2.5 战队编辑（队长 / 队员）");
  const editTeam = await call("PATCH", `/teams/${teamId}`, { description: "E2E 编辑后的简介" }, tokenA);
  check("队长改战队资料", editTeam.status, 200);
  check("简介已更新", editTeam.data?.data?.description, "E2E 编辑后的简介");
  const editByMember = await call("PATCH", `/teams/${teamId}`, { description: "队员想改" }, tokenB);
  check("队员改战队被拒", editByMember.status, 403);

  const playerC = `e2e_c_${stamp}`;
  const regC = await register(playerC, `${playerC}@apexnexus.gg`);
  check("注册 C（被邀请号）", regC.status, 201);
  const tokenC = regC.data?.data?.token ?? "";
  const userCId = regC.data?.data?.user?.id ?? "";
  const invite = await call("POST", `/teams/${teamId}/invites`, { userId: userCId }, tokenA);
  check("队长直接邀请玩家", invite.status, 201);
  const accept = await call("POST", `/invites/${invite.data?.data?.id}/accept`, {}, tokenC);
  check("被邀请者接受入队", accept.status, 200);

  section("2.5 战队参赛记录");
  const record = await call("GET", `/teams/${teamId}/record`);
  check("不登录也能看", record.status, 200);
  check("没打过比赛是空列表", record.data?.data?.items?.length, 0);
  check("战队不存在", (await call("GET", "/teams/not-a-team/record")).status, 404);

  section("2.6 Overstat 账号（管理员后台填写，选手侧只读）");
  // 2026-12-17 起选手侧只读：账号由管理员在后台替选手填，粘贴主页网址
  // 直接绑定并重算 ELO；/me/overstat 只剩 GET，选手自己填是 404。
  const linkA = await call("POST", "/admin/elo/accounts", { userId: userAId, link: "https://overstat.gg/player/9100001.E2E_Main/overview" }, adminToken);
  check("管理员填 Overstat 账号", linkA.status, 200);
  const mine0 = (await call("GET", "/me/overstat", undefined, tokenA)).data?.data?.items ?? [];
  check("填完即绑定", mine0.find((item) => item.overstatId === "9100001")?.status, "bound");
  check("认不出来的网址被拒", (await call("POST", "/admin/elo/accounts", { userId: userAId, link: "https://example.com/1" }, adminToken)).status, 400);
  await call("POST", "/admin/elo/accounts", { userId: userAId, link: "9100002" }, adminToken);
  await call("POST", "/admin/elo/accounts", { userId: userAId, link: "9100003" }, adminToken);
  check("最多 3 个", (await call("POST", "/admin/elo/accounts", { userId: userAId, link: "9100004" }, adminToken)).status, 409);
  check("选手自己填是只读口", (await call("POST", "/me/overstat", { link: "9100004" }, tokenA)).status, 404);
  check("选手不能看申请列表", (await call("GET", "/admin/elo/claims", undefined, tokenA)).status, 403);
  check("管理员能看申请列表", Array.isArray((await call("GET", "/admin/elo/claims", undefined, adminToken)).data?.data?.items), true);
  check("别人不能再填同一个", (await call("POST", "/admin/elo/accounts", { userId: userCId, link: "9100001" }, adminToken)).status, 409);

  section("3. 选手卡片");
  const card = await call("GET", `/players/${userBId}`, undefined, tokenA);
  check("选手卡片", card.status, 200);
  check("包含本命传奇字段", Array.isArray(card.data?.data?.favoriteLegends), true);
  check("包含队伍历史", Array.isArray(card.data?.data?.teamHistory), true);
  check("包含最近战绩", Array.isArray(card.data?.data?.recentMatches), true);
  check("邮箱不外泄", card.data?.data?.email ?? null, null);

  section("4. 后台用户：资料 / 角色 / 维护员越权");
  const patch = await call("PATCH", `/admin/users/${userAId}`, { rankTier: "diamond", eaId: "E2E-CAPTAIN" }, adminToken);
  check("改用户资料", patch.status, 200);
  check("段位已更新", patch.data?.data?.rankTier, "diamond");

  const roleUp = await call("PATCH", `/admin/users/${userAId}`, { role: "organizer" }, adminToken);
  check("超管改角色", roleUp.status, 200);
  check("角色已改", roleUp.data?.data?.role, "organizer");

  const maintToken = await login("ops");
  const maintRole = await call("PATCH", `/admin/users/${userAId}`, { role: "player" }, maintToken);
  check("维护员改角色被拒", maintRole.status, 403);
  const maintProfile = await call("PATCH", `/admin/users/${userAId}`, { rankTier: "master" }, maintToken);
  check("维护员改资料允许", maintProfile.status, 200);
  const badRank = await call("PATCH", `/admin/users/${userAId}`, { rankTier: "王者" }, adminToken);
  check("非法段位被拒", badRank.status, 400);

  section("5. 赛事：建 / 改跳点 / 删");
  const startsAt = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  const tour = await call(
    "POST",
    "/admin/tournaments",
    { title: `E2E 冒烟赛 ${stamp}`, description: "自动化冒烟", startsAt, maxTeams: 20, format: "points", totalMatches: 6 },
    adminToken,
  );
  check("建赛", tour.status, 201);
  check("新赛事先是筹备中", tour.data?.data?.status, "draft");
  check("默认来源=official", tour.data?.data?.kind, "official");
  check("默认模式=battle_royale", tour.data?.data?.mode, "battle_royale");
  check("默认 20 队", tour.data?.data?.maxTeams, 20);
  check("每队 3 人", tour.data?.data?.teamSize, 3);
  const tourId = tour.data?.data?.id ?? "";

  check("默认跳伞", tour.data?.data?.landingMode, "ship");
  check("选点要选图", (await call("PATCH", `/admin/tournaments/${tourId}`, { landingMode: "draft" }, adminToken)).status, 400);
  const landingPatch = await call("PATCH", `/admin/tournaments/${tourId}`, { landingMode: "draft", landingMaps: ["olympus", "storm-point"], landingSeconds: 30 }, adminToken);
  check("改成选点", landingPatch.data?.data?.landingMode, "draft");
  check("两张图", landingPatch.data?.data?.landingMaps?.length, 2);
  const landing = await call("GET", `/tournaments/${tourId}/landing`);
  check("落点公开可看", landing.status, 200);
  check("报名中还没抽签", landing.data?.data?.phase, "open");
  check("每张图不少于 20 个落点", (landing.data?.data?.maps ?? []).every((map) => map.spots.length >= 20), true);
  check("没开始不能选", (await call("POST", `/tournaments/${tourId}/landing/pick`, { map: "olympus", spot: "rift" }, adminToken)).status, 409);

  const arena = await call(
    "POST",
    "/admin/tournaments",
    { title: `E2E 竞技场 ${stamp}`, description: "3v3", startsAt, mode: "arena", kind: "community" },
    adminToken,
  );
  check("竞技场建赛", arena.status, 201);
  check("竞技场默认 2 队", arena.data?.data?.maxTeams, 2);
  check("竞技场每队 3 人", arena.data?.data?.teamSize, 3);
  check("竞技场来源=community", arena.data?.data?.kind, "community");
  const arenaLarge = await call("POST", "/admin/tournaments", { title: `E2E 竞技场超编 ${stamp}`, startsAt, mode: "arena", maxTeams: 8 }, adminToken);
  check("竞技场队伍数超限被拒", arenaLarge.status, 400);
  await call("DELETE", `/admin/tournaments/${arena.data?.data?.id}`, undefined, adminToken);

  const delTour = await call("DELETE", `/admin/tournaments/${tourId}`, undefined, adminToken);
  check("删除草稿赛事", delTour.status, 204);

  section("6. 落点：跳伞的比赛不用选点");
  // 波 P42：种子赛事不保证存在（本地栈 SEED_DEMO=false，seed 只在 users 空时跑）——
  // 自建夹具：跳伞赛 + 两队报名 review-approve 到 confirmed，9.8 尾部清理。
  const fx = await call(
    "POST",
    "/admin/tournaments",
    // kind=community：usesTeamRoster 只对官方队赛生效——夹具避开「参赛名单公布」闸。
    { title: `E2E 跳伞夹具 ${stamp}`, description: "落点夹具", startsAt, maxTeams: 20, format: "points", totalMatches: 6, kind: "community" },
    adminToken,
  );
  check("夹具建赛", fx.status, 201);
  const ladderId = fx.data?.data?.id ?? "";
  check("夹具默认跳伞", fx.data?.data?.landingMode, "ship");
  check("夹具开放报名", (await call("PATCH", `/admin/tournaments/${ladderId}`, { status: "registering" }, adminToken)).status, 200);
  const regFx = await register(`e2e_fx_${stamp}`, `e2e_fx_${stamp}@apexnexus.gg`);
  const tokenFx = regFx.data?.data?.token ?? "";
  const userFxId = regFx.data?.data?.user?.id ?? "";
  // 建队闸门：选手资料审核通过（team.go:193）——夹具队长先走资料三连。
  const fxProfile = await call("PATCH", "/me", {
    nickname: `E2E FX ${stamp}`,
    qq: "987654321",
    eaId: "E2E-FX",
    rankTier: "gold",
    rankScreenshotUrl: "https://example.com/rank-fx.png",
    historyRankScreenshotUrl: "https://example.com/history-fx.png",
  }, tokenFx);
  check("夹具选手资料完善", fxProfile.status, 200);
  await call("POST", "/me/verify", { note: "E2E 夹具审核" }, tokenFx);
  const fxApprove = await call("PATCH", `/admin/player-verifications/${userFxId}`, { status: "approved" }, adminToken);
  check("夹具选手核准", fxApprove.status, 200);
  const teamFx = await call("POST", "/teams", { name: `Eefx${letterSuffix}`, tag: `F${stamp.slice(-3).toUpperCase()}` }, tokenFx);
  check("夹具战队创建", teamFx.status, 201);
  if (teamFx.status !== 201) console.log("  TEAM FX ERR:", JSON.stringify(teamFx.data).slice(0, 160));
  const teamFxId = teamFx.data?.data?.id ?? "";
  // 新队 verifyStatus=pending，报名闸要 approved（与 section 2 同口径）。
  const fxTeamApprove = await call("PATCH", `/admin/teams/${teamFxId}`, { verifyStatus: "approved" }, adminToken);
  check("夹具战队核准", fxTeamApprove.status, 200);
  // 报名闸要满编 teamSize=3：夹具队再邀两名无队新员（注册→资料→核准→邀请→接受）。
  const fxMemberIds = [];
  for (const slot of ["b", "c"]) {
    const u = `e2e_fx${slot}_${stamp}`;
    const r = await register(u, `${u}@apexnexus.gg`);
    const tk = r.data?.data?.token ?? "";
    const uid = r.data?.data?.user?.id ?? "";
    fxMemberIds.push(uid);
    await call("PATCH", "/me", {
      nickname: `FX${slot.toUpperCase()} ${stamp}`,
      qq: "111222333",
      eaId: `E2E-FX${slot.toUpperCase()}`,
      rankTier: "gold",
      rankScreenshotUrl: "https://example.com/r.png",
      historyRankScreenshotUrl: "https://example.com/h.png",
    }, tk);
    await call("POST", "/me/verify", { note: "E2E 夹具" }, tk);
    await call("PATCH", `/admin/player-verifications/${uid}`, { status: "approved" }, adminToken);
    const inv = await call("POST", `/teams/${teamFxId}/invites`, { userId: uid }, tokenFx);
    await call("POST", `/invites/${inv.data?.data?.id}/accept`, {}, tk);
  }
  check("夹具队满编", ((await call("GET", `/teams/${teamFxId}`, undefined, tokenFx)).data?.data?.memberCount), 3);
  const reg1 = await call("POST", `/tournaments/${ladderId}/register`, { teamId }, tokenA);
  const reg2 = await call("POST", `/tournaments/${ladderId}/register`, { teamId: teamFxId }, tokenFx);
  check("两队报名", [reg1.status, reg2.status].join("/"), "201/201");
  if (reg2.status !== 201) console.log("  REG2 ERR:", JSON.stringify(reg2.data).slice(0, 180));
  // 两段式：review-approve 只置审核位（Status 仍 pending），select 才转正进名额。
  const fxRegList = await call("GET", `/admin/registrations?tournamentId=${ladderId}`, undefined, adminToken);
  for (const r of fxRegList.data?.data?.items ?? []) {
    const ap = await call("POST", `/organizer/registrations/${r.id}/actions`, { id: r.id, action: "review-approve", note: "夹具核准" }, adminToken);
    if (ap.status !== 200) console.log("  FX APPROVE ERR:", r.status, "→", ap.status, JSON.stringify(ap.data).slice(0, 160));
    const sel = await call("POST", `/organizer/registrations/${r.id}/actions`, { id: r.id, action: "select", note: "夹具入选" }, adminToken);
    if (sel.status !== 200) console.log("  FX SELECT ERR:", r.status, "→", sel.status, JSON.stringify(sel.data).slice(0, 160));
  }
  const fxConfirmed = ((fxRegList.data?.data?.items ?? []).length) &&
    ((await call("GET", `/admin/registrations?tournamentId=${ladderId}`, undefined, adminToken)).data?.data?.items ?? [])
      .filter((r) => r.status === "confirmed").length;
  check("夹具报名核准两条", fxConfirmed, 2);
  check("以前的赛事按跳伞", (await call("GET", `/tournaments/${ladderId}/landing`)).data?.data?.phase, "ship");
  check("不登录不能选", (await call("POST", `/tournaments/${ladderId}/landing/pick`, { map: "olympus", spot: "rift" })).status, 401);

  section("7. 报名批量判罚 / 恢复");
  const regs = await call("GET", `/admin/registrations?tournamentId=${ladderId}`, undefined, adminToken);
  const confirmed = (regs.data?.data?.items ?? []).filter((r) => r.status === "confirmed").slice(0, 2);
  check("取到两条已确认报名", confirmed.length, 2);
  const ids = confirmed.map((r) => r.id);

  const bulk = await call("POST", "/admin/registrations/actions", { ids, action: "disqualify", note: "E2E 批量判罚" }, adminToken);
  check("批量取消资格", bulk.status, 200);
  check("批量生效条数", (bulk.data?.data?.items ?? []).length, 2);
  check("全部状态为 disqualified", (bulk.data?.data?.items ?? []).every((r) => r.status === "disqualified"), true);

  const restore = await call("POST", "/admin/registrations/actions", { ids, action: "restore", note: "E2E 恢复" }, adminToken);
  check("批量恢复", restore.status, 200);
  check("恢复后被接受条数", (restore.data?.data?.items ?? []).length + (restore.data?.data?.failed ?? []).length, 2);
  const restoreAgain = await call("POST", "/admin/registrations/actions", { ids, action: "restore" }, adminToken);
  check("重复恢复记为失败", (restoreAgain.data?.data?.failed ?? []).length, 2);

  section("8. 审计检索 / 今日待办");
  const audit = await call("GET", "/admin/audit/filtered?action=registration.bulk_action&limit=5", undefined, adminToken);
  check("审计检索", audit.status, 200);
  check("检索到批量判罚审计", Number(audit.data?.data?.total ?? 0) >= 1, true);
  const badAudit = await call("GET", "/admin/audit/filtered?from=not-a-time", undefined, adminToken);
  check("非法时间参数被拒", badAudit.status, 400);

  const todos = await call("GET", "/admin/todos", undefined, adminToken);
  check("今日待办", todos.status, 200);
  check("待办含未录成绩单局数", typeof todos.data?.data?.matchesWithoutResults, "number");
  check("待办含今日赛事列表", Array.isArray(todos.data?.data?.tournaments), true);

  section("8.5 图片上传");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "avatar.png");
  const upload = await fetch(`${BASE}/uploads?kind=avatar`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenA}` },
    body: form,
  });
  const uploaded = await upload.json().catch(() => null);
  check("上传头像", upload.status, 201);
  const imageUrl = uploaded?.data?.url ?? "";
  check("返回 /uploads 路径", imageUrl.startsWith("/uploads/avatar/"), true);
  const origin = BASE.replace(/\/api$/, "");
  const fetched = await fetch(`${origin}${imageUrl}`);
  check("上传后可直接访问", fetched.status, 200);

  const badForm = new FormData();
  badForm.append("file", new Blob(["not-an-image"], { type: "image/png" }), "fake.png");
  const badUpload = await fetch(`${BASE}/uploads?kind=avatar`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenA}` },
    body: badForm,
  });
  check("伪造图片被拒", badUpload.status, 415);

  section("9. 聊天接口已移除");
  for (const [method, path, token] of [
    ["GET", "/chat/messages?room=global", tokenA],
    ["POST", "/chat/messages", tokenA],
    ["GET", "/admin/chat/messages", adminToken],
    ["GET", "/admin/chat/reports", adminToken],
  ]) {
    const result = await call(method, path, undefined, token);
    check(method + " " + path + " 不再提供", result.status, 404);
  }

  section("9.6 赛事复制 / CSV 导入导出 / 判负置零");
  // 用一场专门造出来的 ongoing 赛事测：演示库里没有稳定处于 ongoing 的场次
  // （jobs 会按时间自动结算），拿它测 CSV 会随机 409。
  // 开赛时间要在 3 小时 10 分钟以后（报名在开赛前 3 小时截止，2026-12-15 起）。
  const csvStartsAt = new Date(Date.now() + 4 * 3600 * 1000).toISOString();
  const csvTour = await call("POST", "/admin/tournaments", {
    // kind=community 同夹具赛：报名 review-approve 即转正，不用走参赛名单公布闸。
    title: `E2E CSV 赛 ${stamp}`, startsAt: csvStartsAt, maxTeams: 20, format: "points", mode: "battle_royale", kind: "community",
  }, adminToken);
  check("建 CSV 测试赛事", csvTour.status, 201);
  const csvTourId = csvTour.data?.data?.id ?? "";
  const mercenaries = await call("GET", `/tournaments/${csvTourId}/mercenaries`);
  check("赛事雇佣兵列表", mercenaries.status, 200);
  check("雇佣兵是数组", Array.isArray(mercenaries.data?.data?.items), true);
  await call("PATCH", `/admin/tournaments/${csvTourId}`, { status: "registering" }, adminToken);
  const csvReg = await call("POST", `/tournaments/${csvTourId}/register`, { teamId, contactQq: "123456789", lastRankScreenshotUrl: "https://example.com/rank.png" }, tokenA);
  check("测试队伍报名", csvReg.status, 201);
  // 导入闸要「已确认的队伍」：community 赛 review-approve 即转正。
  const csvRegs = await call("GET", `/admin/registrations?tournamentId=${csvTourId}`, undefined, adminToken);
  for (const r of csvRegs.data?.data?.items ?? []) {
    await call("POST", `/organizer/registrations/${r.id}/actions`, { id: r.id, action: "review-approve", note: "CSV 夹具" }, adminToken);
  }
  await call("PATCH", `/admin/tournaments/${csvTourId}`, { status: "ongoing" }, adminToken);
  await call("PATCH", `/admin/tournaments/${csvTourId}`, { status: "ongoing" }, adminToken);

  const clone = await call("POST", `/admin/tournaments/${csvTourId}/clone`, { title: `E2E 副本 ${stamp}` }, adminToken);
  check("复制赛事", clone.status, 201);
  check("副本状态=draft", clone.data?.data?.status, "draft");
  check("副本沿用模式", clone.data?.data?.mode, "battle_royale");
  await call("DELETE", `/admin/tournaments/${clone.data?.data?.id}`, undefined, adminToken);

  const newMatch = await call("POST", `/admin/tournaments/${csvTourId}/matches`, { mapName: "Storm Point" }, adminToken);
  check("创建测试对局", newMatch.status, 201);
  const matchId = newMatch.data?.data?.id ?? "";

  const csvRes = await fetch(`${BASE}/admin/tournaments/${csvTourId}/matches/${matchId}/results.csv`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  check("导出 CSV 状态", csvRes.status, 200);
  check("导出 Content-Type", String(csvRes.headers.get("content-type") ?? "").includes("text/csv"), true);
  const template = await csvRes.text();
  check("CSV 含表头 teamId", template.split("\n")[0].includes("teamId"), true);

  const csvLines = ["teamId,teamName,placement,kills"];
  csvLines.push(`${teamId},E2E Squad,${1},3`);
  const imported = await call("POST", `/admin/tournaments/${csvTourId}/matches/${matchId}/results/import`, { csv: csvLines.join("\n") }, adminToken);
  check("导入 CSV", imported.status, 200);
  if (imported.status !== 200) console.log("  CSV IMPORT ERR:", imported.status, JSON.stringify(imported.data).slice(0, 200));
  const badCsv = await call("POST", `/admin/tournaments/${csvTourId}/matches/${matchId}/results/import`, { csv: "teamId,teamName,placement,kills\nffffffff-ffff-ffff-ffff-ffffffffffff,Bad,1,0" }, adminToken);
  check("非法 CSV 被拒", badCsv.status, 400);
  const zero = await call("POST", `/admin/matches/${matchId}/results/${teamId}/zero`, {}, adminToken);
  check("单队判负置零", zero.status, 200);
  // 波 P79：单赛事赛程 ICS 导出——结构断言（VEVENT 数量视 startsAt 与对局时间而定）。
  const icsRes = await fetch(`${BASE}/tournaments/${csvTourId}/schedule.ics`);
  const icsBody = await icsRes.text();
  check("赛程 ICS 状态 200", icsRes.status, 200);
  check("赛程 ICS 是 VCALENDAR", icsBody.startsWith("BEGIN:VCALENDAR"), true);
  check("赛程 ICS 闭合", icsBody.trimEnd().endsWith("END:VCALENDAR"), true);
  check("赛程 ICS content-type", (icsRes.headers.get("content-type") ?? "").includes("text/calendar"), true);
  // 波 P80：详情端点 viewers 字段（SSE 观战人数；无人挂流为 0）。
  const detailRes = await call("GET", `/tournaments/${csvTourId}`);
  check("详情 200", detailRes.status, 200);
  check("viewers 是数字", typeof detailRes.data?.data?.tournament?.viewers, "number");
  await call("DELETE", `/admin/matches/${matchId}`, undefined, adminToken);
  await call("PATCH", `/admin/tournaments/${csvTourId}`, { status: "registering" }, adminToken);
  await call("DELETE", `/admin/tournaments/${csvTourId}`, undefined, adminToken);

  section("9.7 判罚总账");
  const penalties = await call("GET", "/admin/penalties?limit=50", undefined, adminToken);
  check("判罚列表", penalties.status, 200);
  check("判罚总数是数字", typeof penalties.data?.data?.total, "number");
  const target = (penalties.data?.data?.items ?? []).find((row) => !row.revokedAt);
  if (target) {
    const revoke = await call("POST", `/admin/penalties/${target.id}/revoke`, {}, adminToken);
    check("撤销判罚", revoke.status, 200);
  } else {
    check("撤销判罚（无判罚可撤销时跳过）", true, true);
  }

  section("9.75 直播资料 / 后台批量");
  const live = await call("PATCH", "/me", {
    livePlatform: "bilibili",
    liveUrl: "https://live.bilibili.com/123456",
  }, tokenA);
  check("保存直播资料", live.status, 200);
  check("直播平台已保存", live.data?.data?.livePlatform, "bilibili");

  const adminOne = await call("POST", "/admin/users", {
    username: `bulk_one_${stamp}`,
    email: `bulk_one_${stamp}@apexnexus.gg`,
    password: "ApexNexus2026!",
    role: "player",
  }, adminToken);
  check("后台建用户 1", adminOne.status, 201);
  const adminTwo = await call("POST", "/admin/users", {
    username: `bulk_two_${stamp}`,
    email: `bulk_two_${stamp}@apexnexus.gg`,
    password: "ApexNexus2026!",
    role: "player",
  }, adminToken);
  check("后台建用户 2", adminTwo.status, 201);
  const bulkIds = [adminOne.data?.data?.id, adminTwo.data?.data?.id].filter(Boolean);
  const bulkDelete = await call("POST", "/admin/bulk-delete", { resource: "users", ids: bulkIds }, adminToken);
  check("批量删除用户", bulkDelete.status, 200);
  check("批量删除成功 2 个", bulkDelete.data?.data?.deleted, 2);

  const analytics = await call("GET", "/admin/analytics?days=7", undefined, adminToken);
  check("分析含地区分布", Array.isArray(analytics.data?.data?.regions), true);
  check("分析含设备分布", Array.isArray(analytics.data?.data?.devices), true);
  check("分析含转化漏斗", typeof analytics.data?.data?.funnel, "object");

  section("9.77 v25 反馈详情 / 审计汇总 / 备份");
  const fb = await call("POST", "/feedback", { type: "bug", title: "E2E 反馈详情", body: "E2E 正文" });
  check("提交反馈", fb.status, 201);
  const fbId = fb.data?.data?.id ?? "";
  const fbList = await call("GET", "/admin/feedback?limit=20", undefined, adminToken);
  check("后台反馈列表", fbList.status, 200);
  const noteSaved = await call("PATCH", `/admin/feedback/${fbId}`, {
    adminNote: "请补充截图",
  }, adminToken);
  check("保存反馈备注", noteSaved.status, 200);
  const detail = await call("GET", `/admin/feedback/${fbId}`, undefined, adminToken);
  check("反馈详情", detail.status, 200);
  check("反馈详情含备注", detail.data?.data?.adminNote, "请补充截图");
  const reply = await call("POST", `/admin/feedback/${fbId}/replies`, { body: "请补图后回复本贴" }, adminToken);
  check("后台回复反馈", reply.status, 201);
  const templates = await call("GET", "/admin/role-templates", undefined, adminToken);
  check("角色模板", templates.status, 200);
  check("模板三套", (templates.data?.data?.items ?? []).length >= 3, true);
  const estimate = await call("GET", "/admin/backup/estimate?tables=teams,users", undefined, adminToken);
  check("备份预估", estimate.status, 200);
  check("预估总行数", typeof estimate.data?.data?.totalRows, "number");
  check("详情含正文", detail.data?.data?.body, "E2E 正文");

  const auditSummary = await call("GET", "/admin/audit/summary?days=7", undefined, adminToken);
  check("审计汇总", auditSummary.status, 200);
  check("汇总含操作人", Array.isArray(auditSummary.data?.data?.actors), true);
  const auditCsv = await fetch(`${BASE}/admin/audit/export.csv?days=7`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  check("审计导出 CSV", auditCsv.status, 200);

  const backup = await call("GET", "/admin/backup", undefined, adminToken);
  check("备份下载", backup.status, 200);
  check("备份含表数据", typeof backup.data?.tables, "object");

  const penaltyList = await call("GET", "/admin/penalties?limit=50", undefined, adminToken);
  const openPenalty = (penaltyList.data?.data?.items ?? []).find((row) => !row.revokedAt);
  if (openPenalty) {
    const bulkRevoke = await call("POST", "/admin/bulk-revoke", {
      resource: "penalties",
      ids: [openPenalty.id],
    }, adminToken);
    check("批量撤销判罚", bulkRevoke.status, 200);
    check("批量撤销成功 1", bulkRevoke.data?.data?.revoked, 1);
  } else {
    check("批量撤销（无在生效判罚时跳过）", true, true);
  }

  section("9.78 v26 申诉队列 / 备份 dry-run / ELO 榜");

  const publicSettings = await call("GET", "/public/settings");
  check("公开站点设置", publicSettings.status, 200);
  const myPerms = await call("GET", "/me/permissions", undefined, tokenB);
  check("我的权限", myPerms.status, 200);
  check("选手权限为空", (myPerms.data?.data?.permissions ?? []).length, 0);
  // EVO 剥除：矩阵管理面（GET/PATCH /admin/permissions）下线，
  // 授予/撤销矩阵格的来回检查随之移除；/me/permissions 读面检查保留。
  check("维护员备份下载被拒", (await call("GET", "/admin/backup", undefined, maintToken)).status, 403);

  const myPenalties = await call("GET", "/me/penalties", undefined, tokenB);
  check("我的判罚", myPenalties.status, 200);
  check("判罚是数组", Array.isArray(myPenalties.data?.data?.items), true);

  // EVO 剥除：theme.manage 经矩阵页授予/回收的往返检查随管理面下线。

  const saveSettings = await call("PATCH", "/admin/settings", {
    evoDomains: ["*.evo-e2e.test"],
    evoLock: false,
  }, adminToken);
  check("保存站点设置", saveSettings.status, 200);
  const publicAfter = await call("GET", "/public/settings");
  check("公开设置已更新", (publicAfter.data?.data?.evoDomains ?? []).includes("*.evo-e2e.test"), true);

  const backupSetting = await call("PATCH", "/admin/settings", {
    backupDaily: true,
    backupKeep: 7,
  }, adminToken);
  check("保存自动备份", backupSetting.status, 200);
  check("自动备份已开启", backupSetting.data?.data?.backupDaily, true);
  const appeals = await call("GET", "/admin/appeals?status=pending&limit=20", undefined, adminToken);
  check("后台申诉队列", appeals.status, 200);
  check("申诉队列是数组", Array.isArray(appeals.data?.data?.items), true);

  const eloStarts = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  const eloTour = await call("POST", "/admin/tournaments", {
    title: `E2E ELO ${stamp}`,
    kind: "community",
    mode: "battle_royale",
    format: "points",
    totalMatches: 6,
    scoringMode: "elo",
    startsAt: eloStarts,
  }, adminToken);
  check("建 ELO 赛事", eloTour.status, 201);
  const eloTourId = eloTour.data?.data?.id ?? "";
  const eloBoard = await call("GET", `/tournaments/${eloTourId}/elo-standings`);
  check("ELO 榜", eloBoard.status, 200);
  check("ELO 榜是数组", Array.isArray(eloBoard.data?.data?.items), true);

  const backupFiltered = await call("GET", `/admin/backup?tournamentId=${eloTourId}`, undefined, adminToken);
  check("备份按赛事筛选", backupFiltered.status, 200);
  check("筛选后只剩 1 场赛事", (backupFiltered.data?.tournaments ?? []).length, 1);
  const dry = await call("POST", "/admin/restore", {
    mode: "merge",
    dryRun: true,
    data: backupFiltered.data,
  }, adminToken);
  check("恢复 dry-run", dry.status, 200);
  check("dry-run 返回差异", typeof dry.data?.data?.differences, "object");
  await call("DELETE", `/admin/tournaments/${eloTourId}`, undefined, adminToken);

  const auditNames = await call("GET", "/admin/audit/summary?days=7", undefined, adminToken);
  const firstActor = (auditNames.data?.data?.actors ?? [])[0];
  check("审计聚合含用户名", firstActor ? typeof firstActor.username === "string" : true, true);

  section("9.785 导入 Overstat 赛果 / ELO");
  // 示例赛的数据是编的，和后端单测、graphics/ 用的是同一份
  const { readFile } = await import("node:fs/promises");
  const csv = (name) => readFile(new URL(`../../backend/internal/overstat/testdata/${name}.csv`, import.meta.url), "utf8");
  const files = await Promise.all(
    ["teams", "players", "game1", "game2", "game3", "game4", "game5", "game6"].map(async (name) => ({ name, text: await csv(name) })),
  );
  const overstat = { title: `E2E 示例赛 ${stamp}`, playedAt: new Date(Date.now() - 86400e3).toISOString(), eloWeight: 1, final: true, files };
  const denied = await call("POST", "/admin/elo/imports/preview", overstat, tokenB);
  check("选手不能导入", denied.status, 403);
  const lacking = await call("POST", "/admin/elo/imports/preview", { ...overstat, files: files.slice(0, 2) }, adminToken);
  check("有人没打满要每一局的", lacking.data?.data?.problem?.needGames, true);
  const previewed = await call("POST", "/admin/elo/imports/preview", overstat, adminToken);
  const previewPlayers = previewed.data?.data?.players ?? [];
  check("预览赛果", previewed.status, 200);
  check("全场加减分合计约为 0", Math.abs(previewPlayers.reduce((sum, p) => sum + p.delta, 0)) < 0.5, true);
  const eloImported = await call("POST", "/admin/elo/imports", overstat, adminToken);
  check("导入赛果", eloImported.status, 201);
  const importedTwice = await call("POST", "/admin/elo/imports", overstat, adminToken);
  check("同一份不能导两次", importedTwice.status, 409);
  const firstOverstat = previewPlayers[0]?.overstatId ?? "";
  const boundPlayer = await call("PATCH", `/admin/elo/players/${firstOverstat}`, { userId: userBId }, adminToken);
  check("绑定选手账号", boundPlayer.status, 200);
  const boundCard = await call("GET", `/players/${userBId}`);
  check("绑定后卡片上是这场的分", boundCard.data?.data?.eloRating, previewPlayers[0]?.after);
  const adjusted = await call("POST", "/admin/elo/adjustments", { userId: userBId, delta: 10, reason: "E2E 改分" }, adminToken);
  check("手动改分", adjusted.status, 200);
  const importRow = ((await call("GET", "/admin/elo/imports", undefined, adminToken)).data?.data?.items ?? []).find((row) => row.title === overstat.title);
  const undone = await call("DELETE", `/admin/elo/imports/${importRow?.id}`, undefined, adminToken);
  check("撤销导入", undone.status, 200);
  const afterUndo = await call("GET", `/players/${userBId}`);
  check("撤销后只剩手动改的分", afterUndo.data?.data?.eloRating, 2410);
  const adjustment = ((await call("GET", "/admin/elo/adjustments", undefined, adminToken)).data?.data?.items ?? [])[0];
  const adjustUndone = await call("DELETE", `/admin/elo/adjustments/${adjustment?.id}`, undefined, adminToken);
  check("撤销改分", adjustUndone.status, 200);

  section("9.79 v29 改密 / 角色 / 全站备份 / ELO 归位");

  const selfPwd = await call("PATCH", "/me/password", {
    currentPassword: "ApexNexus2026!",
    newPassword: "ApexNexus2026#2",
  }, tokenB);
  check("本人改密码", selfPwd.status, 200);
  const relogin = await login(playerB, "ApexNexus2026#2");
  check("新密码可登录", relogin.length > 0, true);
  const wrongPwd = await call("PATCH", "/me/password", {
    currentPassword: "wrong-password",
    newPassword: "ApexNexus2026#3",
  }, tokenB);
  check("当前密码错误被拒", wrongPwd.status, 400);

  const adminPwd = await call("PATCH", `/admin/users/${userBId}/password`, {
    password: "ApexNexus2026!",
  }, adminToken);
  check("后台改用户密码", adminPwd.status, 200);
  const reloginAdmin = await login(playerB, "ApexNexus2026!");
  check("后台改密后可登录", reloginAdmin.length > 0, true);

  // EVO 剥除：自建角色写面（POST/PATCH/DELETE /admin/roles）随「权限矩阵」页下线，
  // 这一段只剩角色列表读面检查。
  const roleList = await call("GET", "/admin/roles", undefined, adminToken);
  check("角色列表可读", Array.isArray(roleList.data?.data?.items), true);

  const backupAll = await call("GET", "/admin/backup", undefined, adminToken);
  check("全站备份", backupAll.status, 200);
  check("备份含用户密码哈希", typeof (backupAll.data?.tables?.users ?? [])[0]?.passwordHash, "string");
  check("备份含角色表", Array.isArray(backupAll.data?.tables?.roles), true);

  const pointsPlayers = await call("GET", "/points/players?limit=5");
  check("选手榜", Array.isArray(pointsPlayers.data?.data?.rows) && Array.isArray(pointsPlayers.data?.data?.leaders), true);

  section("9.80 v30 ELO 走势");

  // EVO 剥除：合作方角色演练依赖自建角色写面与矩阵授权
  // （POST /admin/roles、PATCH /admin/permissions），整段随管理面下线。

  const eloHistory = await call("GET", `/players/${userBId}/elo-history?limit=10`);
  check("ELO 走势接口", eloHistory.status, 200);
  check("ELO 走势是数组", Array.isArray(eloHistory.data?.data?.items), true);

  section("9.8 回归巡检：公开 + 登录 + 后台只读接口");
  const publicPaths = [
    "/tournaments",
    "/tournaments?kind=official",
    "/tournaments?mode=battle_royale",
    `/tournaments/${ladderId}`,
    `/tournaments/${ladderId}/registrations`,
    `/tournaments/${ladderId}/standings`,
    `/tournaments/${ladderId}/matches`,
    "/calendar",
    "/news",
    "/points/teams",
    "/points/players",
    "/hall",
    "/lft",
    "/teams",
  ];
  for (const path of publicPaths) {
    const res = await call("GET", path);
    check(`公开 ${path}`, res.status, 200);
  }
  const authPaths = ["/auth/me", "/me/teams", "/me/invites", "/me/lft", "/me/tournament-applications"];
  for (const path of authPaths) {
    const res = await call("GET", path, undefined, tokenA);
    check(`登录 ${path}`, res.status, 200);
  }
  const adminPaths = [
    "/admin/stats",
    "/admin/tournaments",
    "/admin/users?limit=5",
    "/admin/teams?limit=5",
    `/admin/registrations?tournamentId=${ladderId}`,
    "/admin/audit?limit=5",
    "/admin/audit/filtered?limit=5",
    "/admin/todos",
    "/admin/penalties?limit=5",
    "/admin/appeals?limit=5",
    "/admin/player-verifications?limit=5",
    "/admin/transfers?limit=5",
    "/admin/tournament-applications?limit=5",
    "/admin/news",
    "/admin/feedback?limit=5",
    "/admin/analytics?days=7",
  ];
  for (const path of adminPaths) {
    const res = await call("GET", path, undefined, adminToken);
    check(`后台 ${path}`, res.status, 200);
  }

  section("2.6 转会：自由选手市场 → 报价 → 接受");
  const playerD = `e2e_d_${stamp}`;
  const regD = await register(playerD, `${playerD}@apexnexus.gg`);
  check("注册 D（转会目标队队长）", regD.status, 201);
  const tokenD = regD.data?.data?.token ?? "";
  const userDId = regD.data?.data?.user?.id ?? "";
  await call("PATCH", "/me", { nickname: `E2E D ${stamp}`, qq: "323456789", eaId: "E2E-CAPTAIN-D", rankTier: "master", rankScreenshotUrl: "https://example.com/rank-d.png", historyRankScreenshotUrl: "https://example.com/history-d.png" }, tokenD);
  await call("POST", "/me/verify", {}, tokenD);
  await call("PATCH", `/admin/player-verifications/${userDId}`, { status: "approved" }, adminToken);
  const createdD = await call("POST", "/teams", { name: `EETwo${letterSuffix}`, tag: `T${stamp.slice(-3).toUpperCase()}` }, tokenD);
  check("D 建队", createdD.status, 201);
  const teamDId = createdD.data?.data?.id ?? "";
  await call("PATCH", `/admin/teams/${teamDId}`, { verifyStatus: "approved" }, adminToken);

  await call("PATCH", "/me", { openToTransfer: true }, tokenB);
  // 波 P104 市场分离：B 有队且开了转会开关，落在「转会邀请」市场（mode=invite），
  // 不再混在自由选手市场（free=纯无队）里。
  const pool = await call("GET", "/transfers/pool?mode=invite&q=" + encodeURIComponent(playerB), undefined, tokenD);
  check("转会邀请市场可搜到（有队+开放转会）", (pool.data?.data?.items ?? []).some((item) => item.userId === userBId), true);
  const offer = await call("POST", "/transfers/offers", { userId: userBId, message: "来我们队" }, tokenD);
  check("发起转会邀请", offer.status, 201);
  const inbox = await call("GET", "/me/transfers", undefined, tokenB);
  check("选手收件箱收到邀请", (inbox.data?.data?.items ?? []).some((item) => item.id === offer.data?.data?.id), true);
  const acceptTransfer = await call("POST", `/transfers/offers/${offer.data?.data?.id}/accept`, {}, tokenB);
  check("接受转会", acceptTransfer.status, 200);
  const hall = await call("GET", "/transfers?limit=10");
  check("转会大厅有记录", (hall.data?.data?.items ?? []).length >= 1, true);

  section("10. 收尾：退出 / 注销 / 删用户");
  // 队员先退出，队长再注销：这两条是玩家侧入口，比后台硬删更贴近真实操作
  // 波 P42 夹具清理：EESquad 还挂在夹具赛上——注销闸按「有效报名」拦，
  // 先把夹具赛连报名一起收掉，注销块才能干净跑。
  {
    const fxRegs2 = await call("GET", `/admin/registrations?tournamentId=${ladderId}`, undefined, adminToken);
    const fxIds2 = (fxRegs2.data?.data?.items ?? []).map((r) => r.id);
    if (fxIds2.length > 0) {
      await call("POST", "/organizer/registrations/bulk-delete", { ids: fxIds2 }, adminToken);
    }
    const delFx = await call("DELETE", `/admin/tournaments/${ladderId}`, undefined, adminToken);
    check("夹具赛清理", delFx.status, 204);
    await call("POST", `/teams/${teamFxId}/dissolve`, { confirmName: `Eefx${letterSuffix}` }, tokenFx);
    const delFxUser = await call("DELETE", `/admin/users/${userFxId}`, undefined, adminToken);
    check("夹具队长清理", delFxUser.status, 204);
    for (const mid of fxMemberIds) {
      await call("DELETE", `/admin/users/${mid}`, undefined, adminToken);
    }
  }

  const leaveB = await call("POST", `/teams/${teamDId}/leave`, {}, tokenB);
  check("队员退出战队", leaveB.status, 204);
  const dissolveD = await call("POST", `/teams/${teamDId}/dissolve`, { confirmName: `EETwo${letterSuffix}` }, tokenD);
  check("队长注销战队", dissolveD.status, 204);
  const leaveC = await call("POST", `/teams/${teamId}/leave`, {}, tokenC);
  check("队员退出原队", leaveC.status, 204);
  const dissolveA = await call("POST", `/teams/${teamId}/dissolve`, { confirmName: `EESquad${letterSuffix}` }, tokenA);
  check("队长注销原队", dissolveA.status, 204);

  await call("DELETE", `/teams/${teamId}/members/${userBId}`, undefined, tokenB);
  const delC = await call("DELETE", `/admin/users/${userCId}`, undefined, adminToken);
  check("删除测试被邀请者", delC.status, 204);
  const delB = await call("DELETE", `/admin/users/${userBId}`, undefined, adminToken);
  check("删除测试队员", delB.status, 204);
  const delD = await call("DELETE", `/admin/users/${userDId}`, undefined, adminToken);
  check("删除测试转会队长", delD.status, 204);
  const delA = await call("DELETE", `/admin/users/${userAId}`, undefined, adminToken);
  check("删除测试队长（连带解散空队）", delA.status, 204);

  // -------------------------------------------------------------------------
  // 9.8 波 P36-P41 能力回归：SSE 扇出 / 收藏闭环 / 可观测端点
  //
  // 自包含：自建赛事 + 自注册收藏者 + 自清理。SSE 用 fetch reader 挂流，
  // PATCH 状态后等 2.5s 收事件——纯收藏者（无队无报名）也能收到，
  // 这正是 P37 扇出三路的验收口径。
  // -------------------------------------------------------------------------
  section("9.8 SSE 扇出 / 收藏闭环 / 可观测端点");
  {
    const sseStartsAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
    const sseTour = await call(
      "POST",
      "/admin/tournaments",
      { title: `E2E 扇出赛 ${stamp}`, description: "SSE 扇出冒烟", startsAt: sseStartsAt, maxTeams: 20, format: "points", totalMatches: 6 },
      adminToken,
    );
    check("扇出赛建赛", sseTour.status, 201);
    const sseTourId = sseTour.data?.data?.id ?? "";

    const regE = await register(`e2e_fav_${stamp}`, `e2e_fav_${stamp}@apexnexus.gg`);
    const tokenE = regE.data?.data?.token ?? "";
    const userEId = regE.data?.data?.user?.id ?? "";
    check("收藏者注册", regE.status, 201);

    // 收藏开关
    const favOn = await call("PUT", `/tournaments/${sseTourId}/favorite`, { favorited: true }, tokenE);
    check("收藏成功", favOn.status, 200);
    check("收藏返回态", favOn.data?.data?.favorited, true);
    const favOn2 = await call("PUT", `/tournaments/${sseTourId}/favorite`, { favorited: true }, tokenE);
    check("重复收藏幂等", favOn2.status, 200);
    const favDetail = await call("GET", `/tournaments/${sseTourId}`, undefined, tokenE);
    check("详情 favorited", favDetail.data?.data?.tournament?.favorited, true);
    check("详情收藏计数", favDetail.data?.data?.tournament?.favoriteCount, 1);
    const favList = await call("GET", "/me/favorites", undefined, tokenE);
    check("收藏列表一条", favList.data?.data?.items?.length, 1);
    check("收藏列表带快照", favList.data?.data?.items?.[0]?.title, `E2E 扇出赛 ${stamp}`);

    // 波 P46 后台收藏明细：收藏者本人应在列表里（用户名 + 总数）。
    const favAdmin = await call("GET", `/admin/tournaments/${sseTourId}/favorites?limit=10`, undefined, adminToken);
    check("后台收藏明细 200", favAdmin.status, 200);
    check("收藏明细总数", favAdmin.data?.data?.total, 1);
    const favRow = (favAdmin.data?.data?.items ?? []).find((r) => r.userId === userEId);
    check("收藏明细含收藏者", !!favRow, true);
    check("收藏明细用户名", favRow?.username, `e2e_fav_${stamp}`);

    // 波 P47 慢查询面板：端点形状（扩展装没装都 200，enabled 布尔）。
    const slowQ = await call("GET", "/admin/slow-queries?limit=3", undefined, adminToken);
    check("慢查询面板 200", slowQ.status, 200);
    check("慢查询 enabled 布尔", typeof slowQ.data?.data?.enabled, "boolean");
    check("慢查询 items 数组", Array.isArray(slowQ.data?.data?.items), true);
    // 波 P48 更新记录：端点形状（entries 数组；manifest 同步窗口内可能为空）。
    const updHist = await call("GET", "/admin/update/history", undefined, adminToken);
    check("更新记录 200", updHist.status, 200);
    check("更新记录 entries 数组", Array.isArray(updHist.data?.data?.entries), true);
    // 波 P50 自动更新排程：GET 默认视图 + PUT round-trip（默认停用，
    // 调度器不会在套件期间开火；保存完恢复原值）。
    const sched0 = await call("GET", "/admin/update/schedule", undefined, adminToken);
    check("排程视图 200", sched0.status, 200);
    check("排程默认停用", sched0.data?.data?.enabled, false);
    check("排程默认时间", sched0.data?.data?.time, "04:30");
    const schedPut = await call("PUT", "/admin/update/schedule", { enabled: true, time: "05:15", confirmMigration: false }, adminToken);
    check("排程保存 200", schedPut.status, 200);
    check("排程 round-trip", schedPut.data?.data?.time, "05:15");
    check("排程迁移确认回读", schedPut.data?.data?.confirmMigration, false);
    const schedBack = await call("PUT", "/admin/update/schedule", { enabled: false, time: "04:30", confirmMigration: true }, adminToken);
    check("排程恢复 200", schedBack.status, 200);
    const schedBad = await call("PUT", "/admin/update/schedule", { enabled: true, time: "25:99" }, adminToken);
    check("排程非法时间 4xx/5xx", schedBad.status >= 400, true);

    // SSE 扇出：挂用户流 → PATCH 状态 → 收 tournament 事件。
    const ctrl = new AbortController();
    const sseRes = await fetch(`${BASE}/me/stream`, {
      headers: { Authorization: `Bearer ${tokenE}` },
      signal: ctrl.signal,
    });
    check("用户流开流", sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    const drain = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
        }
      } catch {
        /* abort 即停 */
      }
    })();
    await new Promise((r) => setTimeout(r, 900));
    const statusPatch = await call("PATCH", `/admin/tournaments/${sseTourId}`, { status: "checkin" }, adminToken);
    check("状态改 checkin", statusPatch.status, 200);
    await new Promise((r) => setTimeout(r, 2500));
    ctrl.abort();
    await drain;
    // abort 后 fetch 连接可能还吊着 event loop——显式 cancel 收干净。
    await reader.cancel().catch(() => {});
    check("收藏者收到扇出事件", sseBuf.includes("event: tournament") && sseBuf.includes(sseTourId), true);

    // 可观测端点形态
    const streamStats = await call("GET", "/admin/stream-stats", undefined, adminToken);
    check("stream-stats 200", streamStats.status, 200);
    check("hub.channels 是数字", typeof streamStats.data?.data?.hub?.channels, "number");
    const cacheStats = await call("GET", "/admin/cache-stats", undefined, adminToken);
    check("cache-stats 200", cacheStats.status, 200);
    check("cache.enabled 是布尔", typeof cacheStats.data?.data?.cache?.enabled, "boolean");
    check("命中率是数字", typeof cacheStats.data?.data?.cache?.hitRatePct, "number");
    const favTop = await call("GET", "/admin/favorites-top", undefined, adminToken);
    check("favorites-top 200", favTop.status, 200);
    check("收藏榜含扇出赛", (favTop.data?.data?.items ?? []).some((r) => r.tournamentId === sseTourId), true);

    // 清理：取消收藏 → 删赛 → 删用户。
    const favOff = await call("PUT", `/tournaments/${sseTourId}/favorite`, { favorited: false }, tokenE);
    check("取消收藏", favOff.status, 200);
    const favList2 = await call("GET", "/me/favorites", undefined, tokenE);
    check("收藏列表清空", favList2.data?.data?.items?.length, 0);
    // 删赛闸门只认 draft / registering——SSE 检查把状态推到了 checkin，
    // 删前先回 registering。
    const backPatch = await call("PATCH", `/admin/tournaments/${sseTourId}`, { status: "registering" }, adminToken);
    check("状态回 registering", backPatch.status, 200);
    const delSse = await call("DELETE", `/admin/tournaments/${sseTourId}`, undefined, adminToken);
    check("删除扇出赛", delSse.status, 204);
    const delE = await call("DELETE", `/admin/users/${userEId}`, undefined, adminToken);
    check("删除收藏者", delE.status, 204);

  }

  section("9.9 触达三档：发布 / 改期 / 取消（P52/P54/P56）");
  {
    // 管理员建赛 → 粉丝注册 → 收藏 → 三档事件各触达一条。
    const reachTour = await call("POST", "/admin/tournaments", { title: `E2E 触达杯 ${stamp}`, description: "触达三档", startsAt: new Date(Date.now() + 7 * 3600e3).toISOString(), maxTeams: 20, format: "points", totalMatches: 6 }, adminToken);
    check("触达赛建赛", reachTour.status, 201);
    const reachId = reachTour.data?.data?.id ?? "";

    const regR = await register(`e2e_reach_${stamp}`, `e2e_reach_${stamp}@apexnexus.gg`);
    const tokenR = regR.data?.data?.token ?? "";
    const userIdR = regR.data?.data?.user?.id ?? "";
    check("粉丝注册", regR.status, 201);

    const favR = await call("PUT", `/tournaments/${reachId}/favorite`, { favorited: true }, tokenR);
    check("收藏", favR.status, 200);

    // 第一档：发布。
    const pub = await call("PATCH", `/admin/tournaments/${reachId}`, { status: "registering" }, adminToken);
    check("发布", pub.status, 200);
    let notifs = (await call("GET", "/notifications", undefined, tokenR)).data?.data?.items ?? [];
    const published = notifs.find((n) => n.type === "favorite_published");
    check("档1 favorite_published", published?.type, "favorite_published");
    check("档1 body 含赛名", String(published?.body).includes(`E2E 触达杯 ${stamp}`), true);
    check("档1 link 指向详情", published?.link, `/tournaments/${reachId}`);

    // 第二档：改期。
    const res = await call("PATCH", `/admin/tournaments/${reachId}`, { startsAt: new Date(Date.now() + 9 * 3600e3).toISOString() }, adminToken);
    check("改期", res.status, 200);
    notifs = (await call("GET", "/notifications", undefined, tokenR)).data?.data?.items ?? [];
    const changed = notifs.find((n) => n.type === "favorite_time_changed");
    check("档2 favorite_time_changed", changed?.type, "favorite_time_changed");
    check("档2 body 有新旧时间", /开赛时间从 .+ 改到 .+/.test(String(changed?.body)), true);

    // 第三档：取消。
    const cancel = await call("PATCH", `/admin/tournaments/${reachId}`, { status: "cancelled" }, adminToken);
    check("取消", cancel.status, 200);
    notifs = (await call("GET", "/notifications", undefined, tokenR)).data?.data?.items ?? [];
    const cancelled = notifs.find((n) => n.type === "favorite_cancelled");
    check("档3 favorite_cancelled", cancelled?.type, "favorite_cancelled");
    check("档3 body 含赛名", String(cancelled?.body).includes(`E2E 触达杯 ${stamp}`), true);

    // 波 P63：组织者端触达历史——三档统计 + 最近明细（挂在 tournament_id 列）。
    const reachRes = await call("GET", `/organizer/tournaments/${reachId}/reach`, undefined, adminToken);
    check("触达历史 200", reachRes.status, 200);
    const reachData = reachRes.data?.data ?? {};
    check("触达 total=3", reachData.total, 3);
    check("触达 byType 三键", Object.keys(reachData.byType ?? {}).length, 3);
    check("触达明细有发布档", (reachData.items ?? []).some((it) => it.type === "favorite_published"), true);
    check("触达明细带用户名", String((reachData.items ?? [])[0]?.username ?? "").length > 0, true);

    // 清理：删赛闸门只认 draft/registering——取消态先回 registering。
    const backR = await call("PATCH", `/admin/tournaments/${reachId}`, { status: "registering" }, adminToken);
    check("回 registering", backR.status, 200);
    const delR = await call("DELETE", `/admin/tournaments/${reachId}`, undefined, adminToken);
    check("删触达赛", delR.status, 204);
    const delUserR = await call("DELETE", `/admin/users/${userIdR}`, undefined, adminToken);
    check("删粉丝", delUserR.status, 204);
  }

  console.log(`\n===== 结果：${pass} 通过 / ${failures.length} 失败 =====`);
  if (failures.length > 0) {
    failures.forEach((item) => console.log(`  - ${item}`));
  }
  // 9.8 的 SSE fetch reader 可能吊着 event loop（abort 后连接未必即关），
  // 汇总打完强制退出——否则进程跑完不撒手。
  process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("E2E 异常终止：", error);
  process.exitCode = 1;
});

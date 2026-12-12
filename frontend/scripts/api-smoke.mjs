/**
 * 快速冒烟：只读、不写库、10 秒内跑完。
 *
 * 用途：部署后立刻确认「站点活着、核心只读接口没被改坏」；
 * 完整 E2E（187 项）要写数据、要验证码，不适合每次发布都跑。
 * 用法：API_BASE=http://127.0.0.1:48880/api npm run test:smoke
 */

const BASE = (process.env.API_BASE ?? "http://127.0.0.1:48880/api").replace(/\/$/, "");

const JSON_OUT = process.argv.includes("--json");
let passed = 0;
const failures = [];
const results = [];

function check(name, ok, detail = "") {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? `：${detail}` : ""}`);
  results.push({ name, ok, detail });
  // --json 只输出一行机器可读结果：CI 里直接当摘要，不掺杂 PASS/FAIL 行。
  if (!JSON_OUT) console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `：${detail}` : ""}`);
}

async function call(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Accept: "application/json" } });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

const publicPaths = [
  "/health",
  "/tournaments?limit=5",
  "/tournaments/divisions",
  "/transfers?limit=5",
  "/news?limit=5",
  "/lft?limit=5",
  "/teams?limit=5",
  "/points/overview",
  "/hall?limit=5",
];

const health = await call("/health");
check("健康检查", health.status === 200 && health.data?.data?.status === "ok");

for (const path of publicPaths) {
  const res = await call(path);
  check(`公开 ${path}`, res.status === 200, `实际 ${res.status}`);
}

const divisions = await call("/tournaments/divisions");
check("组别汇总结构", Array.isArray(divisions.data?.data?.items));

const tournaments = await call("/tournaments?limit=5");
check("赛事列表结构", Array.isArray(tournaments.data?.data?.items));

if (JSON_OUT) {
  process.stdout.write(
    JSON.stringify({ base: BASE, passed, failed: failures.length, results }, null, 2) + "\n",
  );
} else {
  console.log(`\n===== 冒烟结果：${passed} 通过 / ${failures.length} 失败 =====`);
  failures.forEach((item) => console.log(`  - ${item}`));
}
if (failures.length) process.exit(1);

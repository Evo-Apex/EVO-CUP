// ApexNexus 压测门（波 P55）：读 battery.json 出双门判定，exit 0/1。
//
// 门一（绝对阈值）：每场景 p99 ≤ GATE_P99_MS（默认 800，bcrypt 场景 2500），
//   错误率（errors+non2xx+timeouts）/ total ≤ GATE_ERR_RATE（默认 1%）。
// 门二（基线回归）：与 baseline.json 同场景比——p99 涨超 GATE_REGRESS_PCT
//   （默认 30%）或 rps 跌超 GATE_REGRESS_RPS_PCT（默认 25%）判回归。
//   没有 baseline 时门二跳过（首次跑用 --set-baseline 落基线）。
//
// 波 P85：基线落盘进 repo——baseline.json 住 tools/loadtest/（随代码提交，
//   .tmp 清理不再丢基线）；旧位置 .tmp/loadtest/results/baseline.json 保留
//   只读回落（老工作流不炸）。--set-baseline 写 repo 位置。
//
// 用法:
//   node gate.mjs                 # 全量判定
//   node gate.mjs login web       # 按名筛选场景
//   node gate.mjs --set-baseline  # 先跑电池再落基线（调 battery.mjs）
//
// env: API_BASE / WEB_BASE 透传给 battery.mjs；GATE_* 见上。
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.LT_ROOT || path.resolve(DIR, '../..'); // 波 P60：CI 可移植
const OUTDIR = ROOT + '/.tmp/loadtest/results';
const BATTERY = OUTDIR + '/battery.json';
// 波 P85：repo 基线优先，.tmp 旧位置只读回落。
const BASELINE = ROOT + '/tools/loadtest/baseline.json';
const LEGACY_BASELINE = OUTDIR + '/baseline.json';

const GATE_P99_MS = Number(process.env.GATE_P99_MS || 800);
const GATE_P99_BCRYPT = Number(process.env.GATE_P99_BCRYPT || 2500); // bcrypt 登录天生慢
const GATE_ERR_RATE = Number(process.env.GATE_ERR_RATE || 0.01);
const GATE_REGRESS_PCT = Number(process.env.GATE_REGRESS_PCT || 0.30);
const GATE_REGRESS_RPS_PCT = Number(process.env.GATE_REGRESS_RPS_PCT || 0.25);
// 波 P61：429 容忍名单——单 IP 压生产时限流器（120/min/IP）必然开炮，
// 429 是「限流在工作」不是故障。GATE_TOLERATE_STATUS=429,503 CSV。
const TOLERATE = new Set((process.env.GATE_TOLERATE_STATUS || '').split(',').map(s => s.trim()).filter(Boolean));

const argv = process.argv.slice(2);
const setBaseline = argv.includes('--set-baseline');
const filter = argv.filter((a) => !a.startsWith('--'));

if (setBaseline) {
  if (!existsSync(BATTERY)) {
    console.error('没有 battery.json——先跑 battery.mjs 或去掉 --set-baseline');
    process.exit(2);
  }
  // 波 P85：落 repo 位置（随代码提交）；.tmp 旧位置同步一份兼容老习惯。
  copyFileSync(BATTERY, BASELINE);
  if (existsSync(OUTDIR)) copyFileSync(BATTERY, LEGACY_BASELINE);
  console.log(`基线已落: ${BASELINE}`);
}

if (!existsSync(BATTERY)) {
  console.error(`没有 ${BATTERY}——先跑 node battery.mjs`);
  process.exit(2);
}

const rows = JSON.parse(readFileSync(BATTERY, 'utf8'));
// 波 P85：repo 基线优先，旧 .tmp 位置回落。
const baselinePath = existsSync(BASELINE) ? BASELINE : (existsSync(LEGACY_BASELINE) ? LEGACY_BASELINE : null);
const baseline = baselinePath
  ? new Map(JSON.parse(readFileSync(baselinePath, 'utf8')).map((r) => [r.name, r]))
  : null;

const picked = filter.length ? rows.filter((r) => filter.some((f) => r.name.includes(f))) : rows;
if (!picked.length) {
  console.error('筛选后没有场景');
  process.exit(2);
}

const table = [];
const failures = [];
for (const r of picked) {
  const p99Gate = r.name.includes('login') ? GATE_P99_BCRYPT : GATE_P99_MS;
  // 波 P61：容忍名单内的状态码（如 429）从错误率里扣——单 IP 压生产时
  // 限流器必然开炮，429 是「限流在工作」不是故障。statusDist 键是字符串。
  let tolerated = 0;
  for (const st of TOLERATE) {
    const c = r.statusDist && r.statusDist[st] ? (r.statusDist[st].count || 0) : 0;
    tolerated += c;
  }
  const errCount = (r.errors || 0) + Math.max(0, (r.non2xx || 0) - tolerated) + (r.timeouts || 0);
  const errRate = r.total > 0 ? errCount / r.total : 1;
  const fails = [];
  if (r.p99 != null && r.p99 > p99Gate) fails.push(`p99 ${r.p99}ms > ${p99Gate}ms`);
  if (errRate > GATE_ERR_RATE) fails.push(`错误率 ${(errRate * 100).toFixed(2)}% > ${(GATE_ERR_RATE * 100).toFixed(1)}%`);

  let regNote = '—';
  if (baseline) {
    const b = baseline.get(r.name);
    if (b && b.p99 != null && r.p99 != null && b.p99 > 0) {
      const rise = (r.p99 - b.p99) / b.p99;
      if (rise > GATE_REGRESS_PCT) fails.push(`p99 较基线涨 ${(rise * 100).toFixed(0)}%（${b.p99}→${r.p99}）`);
    }
    if (b && b.rps > 0 && r.rps > 0) {
      const drop = (b.rps - r.rps) / b.rps;
      if (drop > GATE_REGRESS_RPS_PCT) fails.push(`rps 较基线跌 ${(drop * 100).toFixed(0)}%（${b.rps}→${r.rps}）`);
    }
    regNote = baseline.has(r.name) ? '比基线' : '无基线';
  }

  if (fails.length) failures.push({ name: r.name, fails });
  table.push({
    name: r.name, rps: r.rps, p50: r.p50, p99: r.p99,
    err: errCount, gate: `${p99Gate}ms/${(GATE_ERR_RATE * 100).toFixed(1)}%`,
    vs基线: regNote, 判定: fails.length ? 'FAIL' : 'PASS',
  });
}

console.table(table);
if (failures.length) {
  console.log('\n失败明细:');
  for (const f of failures) {
    console.log(`  ✗ ${f.name}: ${f.fails.join('; ')}`);
  }
  console.log(`\nGATE: FAIL（${failures.length}/${picked.length} 场景）`);
  process.exit(1);
}
console.log(`\nGATE: PASS（${picked.length} 场景，${baseline ? '双门' : '仅绝对阈值——首次跑用 --set-baseline 落基线'}）`);
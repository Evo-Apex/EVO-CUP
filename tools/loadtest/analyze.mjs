// 把 stats.csv 采样按 battery.json 的场景窗口聚合：每场景 api/pg/redis/web 的平均 CPU% 与峰值内存
import { readFileSync } from 'node:fs';

const rows = readFileSync('D:/ApexNexus/.tmp/loadtest/stats.csv', 'utf8').trim().split('\n').slice(1)
  .map(l => l.split(',')).map(([ts, c, cpu, mem]) => ({ ts: +ts, c, cpu: +cpu, mem }));
const battery = JSON.parse(readFileSync('D:/ApexNexus/.tmp/loadtest/results/battery.json', 'utf8'));

const parseMem = (m) => {
  const [v, u] = m.trim().split(/\s+/);
  const n = parseFloat(v);
  return (u === 'GiB' ? n * 1024 : n);
};

const out = [];
for (const s of battery) {
  // 只取计量窗口（跳过 5s 预热）：t0..t1
  const win = rows.filter(r => r.ts >= s.t0 - 1 && r.ts <= s.t1 + 1);
  const agg = {};
  for (const c of ['apexnexus-perf', 'apexnexus-postgres', 'apexnexus-redis', 'apexnexus-web']) {
    const cr = win.filter(r => r.c === c);
    if (!cr.length) continue;
    agg[c.replace('apexnexus-', '').replace('perf', 'api')] = {
      cpuAvg: +(cr.reduce((a, r) => a + r.cpu, 0) / cr.length).toFixed(1),
      cpuMax: +Math.max(...cr.map(r => r.cpu)).toFixed(1),
      memMaxMiB: +Math.max(...cr.map(r => parseMem(r.mem))).toFixed(1),
    };
  }
  out.push({ name: s.name, rps: s.rps, p50: s.p50, p99: s.p99, ...agg });
}
console.table(out.map(o => ({
  name: o.name, rps: o.rps, p50: o.p50, p99: o.p99,
  apiCpu: o.api?.cpuAvg, apiCpuMax: o.api?.cpuMax,
  pgCpu: o.postgres?.cpuAvg, redisCpu: o.redis?.cpuAvg, webCpu: o.web?.cpuAvg,
  apiMem: o.api?.memMaxMiB, pgMem: o.postgres?.memMaxMiB,
})));
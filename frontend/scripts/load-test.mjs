#!/usr/bin/env node
/**
 * ApexNexus API / 静态资源压测脚本（默认 30s / 端点，记录 RPS 与 p99）
 *
 * 用法：
 *   node frontend/scripts/load-test.mjs --base http://127.0.0.1:48773 --duration 30 \
 *        --out .tmp/perf/api-after.json --label after
 *   node frontend/scripts/load-test.mjs --base http://127.0.0.1:48776 --duration 30 \
 *        --paths /static/index-xxxx.js --out .tmp/perf/static-after.json --label static-after
 *   node frontend/scripts/load-test.mjs --base http://127.0.0.1:48880 --duration 30 --warm 30 \
 *        --paths "/api/tournaments?limit=20&offset=0,/api/tournaments/<id>" --label cached
 *
 * 依赖：优先用 autocannon；找不到就用脚本内置的 keep-alive 压测器（无需安装任何包）。
 * 依赖查找顺序：当前 node_modules → $PERF_MODULES → .tmp/perf/node_modules → frontend/node_modules
 *
 * 说明：只发 GET、只读接口，不写库；请对本地/测试环境跑。
 *      每个目标开跑前会先串行 `--warm`（默认 10）次请求，让连接池与读缓存进入稳态 ——
 *      带 Redis 缓存的端点（赛事列表 5s / 详情与积分榜 2s）如果没有预热，会把冷启动的
 *      一次数据库回源算进 RPS，前后对比就会失真。传 `--warm 0` 可关闭预热用来看冷态。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const requireHere = createRequire(import.meta.url);

const DEFAULT_PATHS = ["/api/health", "/api/tournaments", "/api/points/standings"];

function loadDep(name) {
  try {
    return requireHere(name);
  } catch {
    /* 继续找 */
  }
  const dirs = [
    process.env.PERF_MODULES,
    path.join(repoRoot, ".tmp/perf/node_modules"),
    path.join(repoRoot, "frontend/node_modules"),
  ].filter(Boolean);
  for (const dir of dirs) {
    try {
      return createRequire(path.join(dir, "_resolver.cjs"))(name);
    } catch {
      /* 继续找 */
    }
  }
  return null;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round(n, digits = 1) {
  const f = 10 ** digits;
  return Math.round((Number(n) || 0) * f) / f;
}

/** 预热：串行打 warm 次，让连接池 / 读缓存进入稳态；结果不计入统计。 */
async function warmup(url, warm) {
  if (!warm || warm <= 0) return;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  for (let i = 0; i < warm; i += 1) {
    await new Promise((resolve) => {
      const req = http.get(url, { agent }, (res) => {
        res.resume();
        res.on("end", resolve);
      });
      req.on("error", resolve);
    });
  }
  agent.destroy();
}

/** 没有 autocannon 时的兜底：keep-alive + 固定并发，跑满时长。 */
async function runNodeLoad(url, { duration, connections }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: connections });
  const latencies = [];
  let ok = 0;
  let failed = 0;
  let bytes = 0;
  const deadline = Date.now() + duration * 1000;

  async function worker() {
    while (Date.now() < deadline) {
      const t0 = process.hrtime.bigint();
      await new Promise((resolve) => {
        const req = http.get(url, { agent, headers: { "accept-encoding": "gzip, deflate" } }, (res) => {
          res.on("data", (chunk) => {
            bytes += chunk.length;
          });
          res.on("end", () => {
            const ms = Number(process.hrtime.bigint() - t0) / 1e6;
            latencies.push(ms);
            if (res.statusCode >= 200 && res.statusCode < 300) ok += 1;
            else failed += 1;
            resolve();
          });
        });
        req.on("error", () => {
          failed += 1;
          resolve();
        });
      });
    }
  }

  const started = Date.now();
  await Promise.all(Array.from({ length: connections }, () => worker()));
  agent.destroy();
  const elapsed = (Date.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  const total = ok + failed;
  return {
    engine: "node-http",
    url,
    durationSec: round(elapsed),
    connections,
    requests: { total, ok, failed },
    rps: round(total / elapsed),
    latency: {
      avg: round(latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length), 2),
      p50: round(pct(latencies, 50), 2),
      p99: round(pct(latencies, 99), 2),
      max: round(latencies[latencies.length - 1] ?? 0, 2),
    },
    throughputKbps: round((bytes / 1024 / elapsed) * 8),
  };
}

async function runAutocannon(autocannon, url, { duration, connections }) {
  const result = await new Promise((resolve, reject) => {
    const instance = autocannon(
      {
        url,
        connections,
        duration,
        pipelining: 1,
        headers: { "accept-encoding": "gzip, deflate" },
      },
      (err, res) => (err ? reject(err) : resolve(res)),
    );
    autocannon.track(instance, { renderProgressBar: false, renderResultsTable: false, renderLatencyTable: false });
  });

  const total = result.requests.total ?? result.requests.sent ?? 0;
  const non2xx = result.non2xx ?? 0;
  return {
    engine: "autocannon",
    url,
    durationSec: round(result.duration ?? duration),
    connections,
    requests: { total, ok: total - non2xx, failed: non2xx + (result.errors ?? 0) },
    rps: round(result.requests.average),
    latency: {
      avg: round(result.latency.average, 2),
      p50: round(result.latency.p50, 2),
      p99: round(result.latency.p99, 2),
      max: round(result.latency.max, 2),
    },
    throughputKbps: round(((result.throughput.average ?? 0) / 1024) * 8),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = (args.base ?? "http://127.0.0.1:48773").replace(/\/$/, "");
  const duration = Number(args.duration ?? 30);
  const connections = Number(args.connections ?? 50);
  const warm = Number(args.warm ?? 10);
  const label = args.label ?? "run";
  const targets = args.paths ? args.paths.split(",").map((item) => item.trim()).filter(Boolean) : DEFAULT_PATHS;
  const outFile = args.out ? path.resolve(repoRoot, args.out) : null;

  const autocannon = loadDep("autocannon");
  const engine = autocannon ? "autocannon" : "node-http";
  console.log(
    `# ${label} | base=${base} | ${duration}s/目标 | 并发 ${connections} | 预热 ${warm} | 引擎 ${engine}`,
  );

  const runs = [];
  for (const target of targets) {
    const url = `${base}${target}`;
    await warmup(url, warm);
    const row = autocannon
      ? await runAutocannon(autocannon, url, { duration, connections })
      : await runNodeLoad(url, { duration, connections });
    runs.push({ target, ...row });
    console.log(
      `  ${target.padEnd(28)} rps=${String(row.rps).padStart(7)}  p50=${String(row.latency.p50).padStart(6)}ms  p99=${String(row.latency.p99).padStart(7)}ms  失败=${row.requests.failed}`,
    );
  }

  const payload = { label, base, engine, durationSec: duration, connections, warm, ranAt: new Date().toISOString(), runs };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`  → 写入 ${path.relative(repoRoot, outFile)}`);
  }
  console.log("\n| 目标 | RPS | p50 (ms) | p99 (ms) | 失败 |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const row of runs) {
    console.log(`| \`${row.target}\` | ${row.rps} | ${row.latency.p50} | ${row.latency.p99} | ${row.requests.failed} |`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

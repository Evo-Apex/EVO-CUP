# ApexNexus 压测工具箱

四个脚本一条链：**battery 跑分 → gate 判定 → analyze 看容器开销 → sampler 采 CPU/内存**。

## 前置

- `.tmp/perf/` 里装好 autocannon（`npm i autocannon`，直调 `autocannon.js` 免 shell 引号）
- `.tmp/loadtest/login.json`：一个有效登录响应（`{"data":{"token":...}}`），auth-me 场景用
- 目标栈活着：默认 `API_BASE=http://127.0.0.1:48881`（perf 栈）/ `WEB_BASE=48773`；
  打本地开发栈就 `API_BASE=http://127.0.0.1:48880`
- `frontend/dist/static` 有构建产物（web-static-js 场景取最大 JS）

## 用法

```bash
cd tools/loadtest

# 全量电池（9 场景 × 30s + 各 5s 预热 ≈ 5 分钟）
node battery.mjs

# 按名筛选（子串匹配）
node battery.mjs health login

# 判定：绝对阈值 + 基线回归双门，exit 0/1
node gate.mjs
node gate.mjs health login        # 筛选场景

# 落基线（先跑电池，再把 battery.json 复制成 baseline.json）
node gate.mjs --set-baseline

# 容器 CPU/内存聚合（先 sampler.sh 采样出 stats.csv）
bash sampler.sh                   # 另开窗口采样
node analyze.mjs
```

## 门的规则（gate.mjs）

| 门 | 规则 | 默认 | env |
|---|---|---|---|
| 绝对 p99 | 每场景 p99 ≤ 阈值（bcrypt 登录单独放宽） | 800ms / 2500ms | `GATE_P99_MS` / `GATE_P99_BCRYPT` |
| 绝对错误率 | (errors+non2xx+timeouts)/total ≤ 阈值 | 1% | `GATE_ERR_RATE` |
| 回归 p99 | 较 baseline.json 同场景涨幅 ≤ 阈值 | 30% | `GATE_REGRESS_PCT` |
| 回归 rps | 较 baseline.json 同场景跌幅 ≤ 阈值 | 25% | `GATE_REGRESS_RPS_PCT` |

没有 baseline.json 时回归门跳过（只跑绝对门）——**每次换基线环境（perf 栈 vs 开发栈）
都要重落基线**，否则跨环境对比全是噪声（开发栈带 dev compose 的额外开销）。

## 基线纪律

1. 基线只在**同一种栈、同一台机器**上落。
2. 大版本（minor 进位）前后各跑一次电池，p99 回归超阈值就是性能债，进 CHANGELOG。
3. baseline.json 不入库（`.tmp` 下），丢了重落一次即可——基线是尺子不是数据。
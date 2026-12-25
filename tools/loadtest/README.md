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

# 全量电池（10 场景 × 30s + 各 5s 预热 ≈ 6 分钟）
node battery.mjs

# 按名筛选（子串匹配）
node battery.mjs health login

# 判定：绝对阈值 + 基线回归双门，exit 0/1
node gate.mjs
node gate.mjs health login        # 筛选场景

# 落基线（先跑电池，再把 battery.json 复制成 tools/loadtest/baseline.json——波 P85 起入库）
node gate.mjs --set-baseline

# 容器 CPU/内存聚合（先 sampler.sh 采样出 stats.csv）
bash sampler.sh                   # 另开窗口采样
node analyze.mjs
```

> **SSE 跑道（波 P70）**：`api-sse-stream` 不走 autocannon——请求/响应模型不适合
> 流式端点，改用原生 http.get 长连接池：rps=建连成功数、p50..p99=TTFB 分位、
> XFF 打散绕每 IP 配额（sse.mjs 同款手法）。赛事 TID 为空时跳过（空库守卫）。
> EVO 栈实测：50/50 建连、TTFB p99=102ms、零错，门 PASS。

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

1. 基线只在**同一种栈、同一台机器、同一条路径**上落（P62：打 web 48773 全链路，不是 api 直连）。
2. 大版本（minor 进位）前后各跑一次电池，p99 回归超阈值就是性能债，进 CHANGELOG。
3. **波 P85 起 baseline.json 入库**（`tools/loadtest/baseline.json`，随代码提交）——.tmp
   清理不再丢基线；旧位置 `.tmp/loadtest/results/baseline.json` 保留只读回落。
   基线仍是尺子不是数据：换栈/换路径/换 nginx 配置就重落一次。CI 判定前剥掉它
   （loadtest.yml gate 步 `rm -f`）——本地基线 vs 生产数字必然「回归」，回归门只在同栈同机有意义。
## CI 门（波 P60，v35.13.0）

`.github/workflows/loadtest.yml`——workflow_dispatch 手动触发，battery 子集打目标栈，gate exit 码当门。

```
gh workflow run loadtest.yml -f api_base=https://evo.apexcup.xyz -f scenarios="health tournaments-list login"
```

- **为什么打活栈而不是 CI 起栈**：CI runner 是临时的，起栈要 compose + 种子数据 + 镜像构建，~10 分钟基建换 3 分钟压测不值；打活栈零基建，顺带验证生产健康。回归门在 gate 步前剥掉 repo 基线（波 P85）自动跳过，只跑绝对门。
- **可移植性**：battery.mjs / gate.mjs 的 ROOT 从脚本位置派生（`LT_ROOT` 可覆盖），不再写死 `D:/ApexNexus`；autocannon 在 CI 里 `npm i autocannon@8` 装进 `.tmp/perf`；`WEB_JS=placeholder.js` 跳过 assets 扫描。
- **API_BASE 传裸地址**（不带 `/api`）——场景 URL 自己拼 `/api`，传带 `/api` 的会变双前缀 404。
- 凭据：secrets `LOADTEST_USER` / `LOADTEST_PASS`（缺省回落 owner，与 battery login-bcrypt 场景同源）。
- 结果 artifact：`loadtest-battery`（battery.json）。

## 生产模式（波 P61 首发实弹后）

单 IP 压生产 ≠ 压 perf 栈。首发（c=200）96% 请求 429+503，解剖：

| 信号 | 定性 | 处置 |
|---|---|---|
| **429** | 限流器按设计工作——`globalRateLimitPerMin=120`/IP，30s 窗口 ~60 发额度，29621 发里 19 个 200 正好是额度 | `GATE_TOLERATE_STATUS=429` 从错误率扣除 |
| **503（health）** | nginx 代理层洪水伪影——c=200→380（11380→380，97%↓）@ c=50 | conn_scale=0.25 收敛后基本消失 |
| **503（list）** | **响应大小相关**——health 503 1.3% vs list 503 49%，KB 级响应 vs 字节级 | 真信号：宝塔 nginx proxy buffering / CC 防护 / keepalive-1.0 churn，待面板侧排查 |

生产模式参数：`conn_scale=0.25`（连接数 ×0.25）+ `tolerate_status=429,503`（两名单内状态码从错误率扣除）。

```
gh workflow run loadtest.yml -f api_base=https://evo.apexcup.xyz \
  -f scenarios="health tournaments-list" -f conn_scale=0.25 -f tolerate_status=429,503
```

本地 gate 会因 `tools/loadtest/baseline.json` 存在而跑回归门（本地基线 vs 生产数字必然「回归」）——**CI gate 步判定前剥掉基线自动跳过**，回归门只在同栈同机有意义（P55 纪律）。

## 电池打哪条路径（波 P62 后）

**API_BASE 指 web（48773），不是 api（48880）**——生产全链路是 client→CF→web nginx→api，电池打 api 直连会跳过网关层（波 P62 的 503 真凶就在网关层）。基线也必须落在同路径上（P55 纪律：同栈同路径）。

```
API_BASE=http://127.0.0.1:48773 WEB_JS=placeholder.js node tools/loadtest/battery.mjs
node tools/loadtest/gate.mjs            # 判定
node tools/loadtest/gate.mjs --set-baseline   # 重落基线（换路径/换 nginx 配置后）
```

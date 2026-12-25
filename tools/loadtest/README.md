# ApexNexus 压测工具箱

四个脚本一条链：**battery 跑分 → gate 判定 → analyze 看容器开销 → sampler 采 CPU/内存**；
外加一把 P100 事故常驻化的浏览器级探针 **admin-probe**（见文末）。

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

## admin 爬崩探针（P100 事故常驻化）

`admin-probe.mjs`——**battery 管「扛不扛得住」，它管「点进去炸不炸」**。

出身：P100 生产事故。后端 `TopFavoriteTournaments` 用 `var rows []FavoriteRankRow` 接空结果，
空表序列化成 JSON `null`，前端 `data?.items.length` 在 null 上取长度 → 渲染期抛错 →
`RouteErrorBoundary` 把整棵后台树接成一张「页面加载失败」卡片。抓它的是 `.tmp/p100_prod_probe2.mjs`
那把一次性脚本（写死路径/token/路由）。本脚本是它的参数化常驻版。

**为什么必须浏览器级**：P100 的崩点在渲染期——API 全 200，curl/autocannon 看不出任何异常，
只有真跑 React 才看得见边界卡片立起来。

```bash
node tools/loadtest/admin-probe.mjs                      # 生产 + 24 路由全量
node tools/loadtest/admin-probe.mjs /admin,/admin/users  # 子集（裸名也吃：users → /admin/users）
WEB=http://127.0.0.1:48773 LT_USER=referee LT_PASS=apexnexus2026 \
  node tools/loadtest/admin-probe.mjs                    # 本地栈 + 本地账号
node tools/loadtest/admin-probe.mjs --list               # 打印缺省路由表
```

| 判据 | 触发 | 计入门 |
|---|---|---|
| 💥 CRASH | 边界卡片立起来（`h1` 含「页面加载失败」），且复现确认还在 | 总是 |
| ⚠ WARN | 导航失败 / 文档 4xx-5xx / 被弹回登录页 / 空壳（body < 60 字）/ API 5xx / 未被容忍的 4xx / 控制台报错 | `--strict` 时 |
| · 回落 | 被 `AdminApp gate()` 弹回 `lastAllowed`（账号没这个权限）或路由别名 | 不计门，只列明细 |

**exit code = 崩页数**（CI 门直接用），基础设施失败（无 token / 起不了浏览器）= 3。

**回落为什么要单列一类**：`gate()` 对没权限的路由 `<Navigate to={lastAllowed?.to} replace />`——
拿减权账号（生产 `test` / maintainer）爬 24 条路由，`audit`/`backup`/`design`/`settings`/`ep`/`shop`
会被一路弹回 `lastAllowed`（那个账号上是 `/admin/penalties`）。这是 PermGate 在干活，不是崩、
也不是 token 失效，所以只要 `/auth/me` 校验过身份就归到回落类；落到 `/login` 才是 token 真失效。

- **复现确认**（`--retry`，缺省 1）：边界立起来后 reload 重走一次，还在才算真崩。
  滤掉 `RouteErrorBoundary` 注释里那种「发版后浏览器拿着旧 chunk」的假崩——P100 的 null
  解引用是确定性的，两次必现；旧 chunk 假崩重走一次就好。没复现的记 `flaky`，不计门。
- **token 解析顺序**：`--token` → `--token-file`（缺省回落 `.tmp/p100_prod_token.txt`，
  裸 JWT 和 `{"data":{"token":...}}` 都吃）→ `.tmp/loadtest/login.json`（battery 惯例位置）
  → 现场 `LT_USER`/`LT_PASS` 登录。拿到后打 `/api/auth/me` 校验身份并打印角色。
- **打哪个账号**：生产的探针号是 `test` / `123456789`（maintainer）。脚本缺省的
  `owner` / `IVz0C3LrfEWeyuOu` 是**本地栈**口令（battery `login-bcrypt` 场景同源），
  打生产实测 401 `{"code":"unauthorized"}`。所以打生产要么本地已有 token 文件，
  要么 `LT_USER=test LT_PASS=123456789`（workflow 里就是这条回落）。
- **生产限流**：`globalRateLimitPerMin=120`/IP，24 路由 × 每页 5~8 个 API 调用贴着额度——
  连跑两轮就能把配额烧穿（P100 复验实测满屏 429）。429 在容忍名单里不计门，
  但打生产建议 `PROBE_THROTTLE=800` 给限流器留窗口。
- **JWT TTL 72h**：token 文件放三天就在爬取途中过期，症状是中途开始 `/api/auth/me` 401
  + 逐路由弹回 `/login`（脚本记成「token 失效 / 爬取途中过期」警告，不是崩页）。
- **登录态注入**：`ctx.addInitScript` 写 `localStorage['apexnexus.auth'] = {token, user}`
  （前端 `useAuth` 的持久化键），所以不用爬登录表单。
- **浏览器解析链**：channel msedge → channel chrome → 本机可执行文件 → playwright-core
  自带 chromium（CI 走最后一跳）。`PLAYWRIGHT_CORE` 可显式指路径。
- **产物**：崩页截图 `.tmp/loadtest/probe/<route>.png`、JSON 报告
  `.tmp/loadtest/results/admin-probe.json`、`GITHUB_STEP_SUMMARY` 里一张逐路由表。

### CI 门

`.github/workflows/admin-probe.yml`——workflow_dispatch 手动触发，崩页 > 0 即红。

```
# dispatch 认的是**默认分支上的那份文件**——新加的 workflow 要等它进了 main 才 dispatch 得动
gh workflow run admin-probe.yml -f web_base=https://evo.apexcup.xyz
gh workflow run admin-probe.yml -f routes="/admin,/admin/tournaments" -f strict=true
gh run list --workflow admin-probe.yml -L 3
gh run watch <run-id> --exit-status
```

- **凭据**：secrets `LOADTEST_LOGIN_USER` / `LOADTEST_LOGIN_PASS`，缺省回落
  `test` / `123456789`（生产探针号）。**不是** loadtest.yml 那个 `owner`——owner 口令是
  本地栈的，打生产 401（workflow 里注释写了）。token 由脚本自己现场拿，没有 curl 步。
- **`web_base` 传裸地址**（不带 `/api`）——脚本自己拼 `<web>/api` 做登录与 `/auth/me`。
- **浏览器**：runner 上 `channel msedge/chrome` 未必在，workflow 装 `playwright@1.66.1`
  （对齐 frontend 的 `playwright-core ^1.66.1`）+ `npx playwright install chromium`，
  脚本的解析链最后一跳用它。
- 结果 artifact：`admin-probe`（admin-probe.json + 崩页截图目录）。
- **strict 模式的减权噪声**：`gate()` 在 `permissions === null`（权限矩阵还没回来）时**放行**，
  靠接口 403 兜底。所以减权账号爬 `design` / `settings` 时，同一条路由可能在
  「· 回落」和「⚠ WARN（403）」之间抖——缺省模式只计崩页不受影响，跑 `-f strict=true`
  时看到这两条 403 别当回归。
- **收尾纪律**：脚本走 `process.exitCode` + 500ms 兜底 exit，不裸调 `process.exit()`——
  Windows 上后者撞上 playwright 浏览器子进程会 libuv fastfail（0xC0000409），
  CI 表现为「红了但日志截断」。

### 验收记录（v35.17.x 常驻化当轮）

| 跑法 | 浏览器 / 凭据 | 结果 |
|---|---|---|
| 生产 24 路由全量 | msedge + `.tmp/p100_prod_token.txt`（test/maintainer） | exit **0** · 崩 0 · 警告 11（当时没分类回落，全是权限回落） |
| 生产 24 路由（CI 排练） | bundled chromium + 现场登录 `test` | exit **0** · 崩 0 · 警告 5 · 回落 6 · 103.9s |
| 生产 24 路由（收口） | bundled chromium + 现场登录 `test` + throttle 800 | exit **0** · 崩 0 · 警告 3（三条同一个 `403 /api/admin/audit?limit=4`）· 回落 8 · 103.3s |
| 反向门验证 | 假 web 喂真边界 markup（`/admin` + `/admin/crash`×2） | exit **2** = 崩页数，截图 + `<pre>` 里的 message 都抓到 |
| 失败路径 | 死端口 → 登录失败 | exit **3**（跟「崩了几页」区分开），单次打印不重复 |

三条生产警告同一个根因：后台仪表盘的 todos 挂件对减权账号照发
`GET /api/admin/audit?limit=4`，maintainer 没 `audit.read` 就 403。不是崩，值得单开一条
前端守卫（`perm && <Todos/>`），但不该拦门。

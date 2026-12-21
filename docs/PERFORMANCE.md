# ApexNexus 性能基线与优化记录

> 采集时间：2026-12-11 01:0x–01:4x（本机，Docker Desktop / WSL2 后端）
> 采集对象：`frontend`（Vite 构建 + nginx 网关 + React Query 默认值）
> 本文所有数字都是**实测**，测量口径写在 §1，未达标项直接写在 §6，不做美化。

---

## 0. 先看结论

| 类别 | 变化 | 倍数 |
| --- | --- | --- |
| nginx → API 50 并发总失败数（3 个端点合计） | 89,263 → **0** | 从"高并发必崩"回到 0 失败 |
| `/api/tournaments` RPS（50 并发） | 757.4 → **3,848.8** | **5.08×** |
| `/api/health` RPS（50 并发） | 3,130.1 → **14,027.9** | 4.48× |
| `/api/points/standings` RPS（50 并发） | 970.5 → **1,339.4** | 1.38× |
| 大 JS 静态文件 RPS（50 并发） | 541.6 → **2,018.3** | 3.73× |
| 同一份 134 KB 文件（隔离 gzip_static 影响） | 1,320 → **2,001.7**，p99 144ms → **48ms** | 1.52× |
| 入口 chunk（gzip） | 132.7 KB → **40.4 KB** | −69.5% |
| 浏览器实测首屏 JS 传输 | 336.5 KB → **284.9 KB** | −15.3% |
| 首屏 FCP / LCP（6 次中位数） | 1008 / 1616 ms → 1426 / 1740 ms | 噪声内，**无可测改善** |

**v7 结论：10× 未达成**（最大 5.08×）。**v8 追加**：Redis 读缓存后 `/api/points/standings` 达 **16.4×**（811 → 13,290 RPS），赛事详情约 **9.6×**，赛事列表 2.88×；完整 v8 数据、缓存失效与风险见文末 §v8。**v10 追加**：加进程内 L1（200 ms）后缓存类接口再翻一倍（`/api/tournaments` 12,842 → **25,835**、`/api/points/standings` 13,782 → **31,130**，p99 12–13 ms → **2–3 ms**），代价是空转端点 `/api/health` −11%；完整 v10 数据、Redis 命令量（降到 1/85）与风险见文末 §v10。

---

## 1. 测量方法与口径（重要）

### 1.1 A/B 怎么做

同一份源码，**只换 `vite.config.ts` + `nginx.conf`**：

| | 构建产物 | 网关 | 端口 |
| --- | --- | --- | --- |
| before | `git show HEAD:frontend/vite.config.ts` 构建 → `.tmp/perf/dist-baseline` | `git show HEAD:frontend/nginx.conf` | 48775 |
| after | 新版 `frontend/vite.config.ts` → `.tmp/perf/dist-after` | 新版 `frontend/nginx.conf` | 48776 |
| 对照 rq15 | after 产物把 `staleTime:6e4` 补丁回 `15e3` | 新版 conf | 48777 |

两个网关都用 `nginx:1.27-alpine`，挂在 `apexnexus_default` 网络上，`proxy_pass` 打到**同一个** `apexnexus-api` 容器。这样 RPS 差异只来自网关配置，不来自后端。

### 1.2 噪声与可信度

- 测量期间源树被并行任务持续修改（`index.html`、`AppShell`、`Home`、`admin/*` 等），所以所有对比都是**同一时刻、同一源码**的 A/B；绝对值会随源码继续变化。
- 同一台机器上还有其它 agent 在跑构建/测试，`FCP` 单次波动 724–2692 ms。因此首屏指标取 **3 次 × 2 批共 6 次的中位数**，并额外做了 **rq15 对照构建**（与 after 产物字节几乎相同，只改一个常量）：rq15 的 FCP 中位数 900 ms 反而比 before 还低 —— 说明首屏差异落在噪声里，不能归因于本次改动。
- 压测并发 10 与 50 两组都跑了，避免"只有高并发才有差异"的误判。

### 1.3 工具

- 压测：autocannon（`npm install --no-save` 到 `.tmp/perf`，不写 `package.json`/`package-lock.json`）
- 浏览器：playwright-core + 本机 Chrome（`C:\Program Files\Google\Chrome\Application\chrome.exe`），headless，1440×900
- 关掉开场幕布（`localStorage["apexnexus.curtain"]="false"`），两侧一致

---

## 2. 改了什么

### 2.1 `frontend/vite.config.ts`

| 项 | 值 | 原因 |
| --- | --- | --- |
| `manualChunks` | react / router / query / motion / icons / i18n / shell 七组 | 业务入口变成小 chunk，三方库长缓存；`@tanstack/query-core`、`motion-dom`、`motion-utils` 这类分包也归到各自组，否则会被漏进别的 chunk |
| `assetsDir` | `static` | hash 产物和 `public/` 里**文件名固定**的图片分开放，才能只给前者 `immutable 1y` |
| `assetsInlineLimit` | 4096 | <4 KB 内联省请求，大图不内联 |
| `cssCodeSplit` | `true` | 按 chunk 分发 CSS |
| `target` | `es2020` | 少转译一批语法 |
| `sourcemap` | 生产 `false`（`SOURCE_MAP=1` 可开） | 不把源码和体积带到线上 |
| `modulePreload.polyfill` | `false` | 目标浏览器都支持，去掉一段内联 polyfill |
| `esbuild.drop` | `["debugger"]` | 只掉 debugger，`console.error` 保留 |
| `precompressAssets()` 插件 | 构建完给文本产物生成 `.gz`（`BROTLI=1` 时另出 `.br`） | 配 nginx `gzip_static on`，静态资源不再每请求实时压缩 |

**没有**把 `src/admin/**` 命名成 `admin` manualChunk —— 试过，Rollup 会把它变成入口的**静态 import**，`index.html` 里就多一条 `modulepreload`，首屏白拉 38 KB（gzip）后台代码。admin 已经由 `App.tsx` 的 `lazy()` 天然独立成 `AdminApp-*.js`，实测不在首屏 preload 列表里。这一条写在源码注释里，避免以后有人"顺手优化"回去。

### 2.2 `frontend/nginx.conf`

| 项 | 做法 |
| --- | --- |
| gzip | `gzip on` + `gzip_vary` + level 6 + `gzip_types`（含 `application/manifest+json`）+ **`gzip_proxied any`** |
| gzip_static | `on`，优先吃构建期生成的 `.gz` |
| hash 产物 | `/static/` → `Cache-Control: public, max-age=31536000, immutable` |
| 固定文件名媒体 | `/assets/` → `max-age=604800`（不能 immutable，文件名不变） |
| 入口 HTML | `location = /index.html` 与 SPA 兜底都 `no-cache, must-revalidate` |
| API | `/api/` → `proxy_hide_header Cache-Control` + `add_header Cache-Control "no-store" always`，保留 `proxy_buffering off`（SSE） |
| 上游连接 | `upstream apexnexus_api { keepalive 32; }` + `proxy_set_header Connection ""` |
| brotli | 官方 `nginx:alpine` 不带 `ngx_brotli`，以注释形式给了自建镜像方案（含 `load_module` 两行），`BROTLI=1` 构建即可产出 `.br` |

**实测修正一条常见误解**：`gzip_proxied` 判断的是**请求**是否带 `Via` 头（客户端是否经过代理），不是"响应是否来自上游"。所以基线在直连场景下 `/api/tournaments` 本来就有 gzip。本轮 `gzip_proxied any` 的真实价值是：**经过 CDN/上层代理（带 `Via`）时 JSON 也会被压缩**，不是"新增了 API 压缩"。

### 2.3 `frontend/src/lib/queryClient.ts`（新增）+ `main.tsx` 接线

| 参数 | 旧（main.tsx 内联） | 新 |
| --- | --- | --- |
| `staleTime` | 15 s | **60 s**（不重取窗口 ×4） |
| `gcTime` | 默认 5 min | **10 min**（回跳先用缓存渲染） |
| `refetchOnWindowFocus` | false | false |
| `refetchOnReconnect` | 默认 true | **false** |
| `retry` | 1 | 1 |
| `retryDelay` | 默认指数 | `min(1s·2^n, 8s)` |
| `mutations.retry` | 默认 0 | 0 |

`main.tsx` 只改了 3 行（去掉内联 `new QueryClient`，改为 `import { queryClient } from "@/lib/queryClient"`），页面/组件/App 一律未动。

### 2.4 `frontend/scripts/`

| 脚本 | 用途 |
| --- | --- |
| `load-test.mjs` | autocannon 压测，默认 `/api/health`、`/api/tournaments`、`/api/points/standings`，30 s/端点，输出 RPS/p50/p99/失败数 + JSON；`--paths` 可压任意静态文件；没装 autocannon 时自动退化为内置 keep-alive 压测器 |
| `web-vitals.mjs` | Playwright 采集 TTFB/FCP/LCP/DCL/CLS、首屏 JS·CSS 传输量与请求数、路由切换耗时与切换期接口请求数、"停留 N 秒后回跳是否重复请求" |

两个脚本都会按 `PERF_MODULES` → `.tmp/perf/node_modules` → `frontend/node_modules` 的顺序找依赖，**不需要**为了跑压测往 `package.json` 里加开发依赖。

---

## 3. 构建产物对比

首屏 `modulepreload` 集合（不含懒加载页面 chunk）：

| 指标 | before | after | 变化 |
| --- | ---: | ---: | --- |
| 首屏 JS 文件数 | 6 | 8 | +2 |
| 首屏 JS raw | 805.9 KB | 773.3 KB | −4.0% |
| 首屏 JS gzip | 256.6 KB | 250.8 KB | −2.3% |
| 其中入口 chunk raw | 414.3 KB | **130.8 KB** | −68.4% |
| 其中入口 chunk gzip | 132.7 KB | **40.4 KB** | **−69.5%** |
| CSS raw / gzip | 161.5 / 23.1 KB | 161.3 / 23.1 KB | 持平 |

**怎么读这张表**：首屏总字节几乎没变（−2.3%），因为该用的库首屏都还得用；真正变化的是**归属**——入口 chunk 从 132.7 KB(gz) 掉到 40.4 KB(gz)，业务代码改动时只需重下这 40 KB，vendor 走一年缓存。这是"发版成本"和"重复访问"的收益，不是首屏首次加载的收益。

浏览器实测（Playwright `transferSize`，按 URL 后缀统计，3 次中位数一致）：

| 指标 | before | after | 变化 |
| --- | ---: | ---: | --- |
| JS 传输 / 文件数 | 336.5 KB / 16 | **284.9 KB** / 17 | −15.3% |
| CSS 传输 | 29.0 KB | **23.4 KB** | −19.3% |
| 首屏总传输 / 请求数 | 1026.4 KB / 29 | **968.7 KB** / 30 | −5.6% |

（JS 口径比 §3 上半部分多，是因为浏览器把登录后的懒加载页面 chunk 也算进了首屏窗口；两侧同一口径。）

---

## 4. 压测结果（30 s/端点）

### 4.1 API，并发 50

| 端点 | before RPS | after RPS | 倍数 | before p50/p99 | after p50/p99 | before 失败 | after 失败 |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: |
| `/api/health` | 3,130.1 | 14,027.9 | **4.48×** | 21 / 84 ms | 15 / **38** ms | 65,656 | **0** |
| `/api/tournaments` | 757.4 | 3,848.8 | **5.08×** | 75 / 120 ms | 19 / **68** ms | 22,722 | **0** |
| `/api/points/standings` | 970.5 | 1,339.4 | 1.38× | 44 / 118 ms | 36 / **55** ms | 885 | **0** |

### 4.2 API，并发 10

| 端点 | before RPS | after RPS | 倍数 | before p50/p99 | after p50/p99 | before 失败 | after 失败 |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: |
| `/api/health` | 1,725.4 | 9,401.9 | **5.45×** | 19 / 72 ms | 15 / **31** ms | 23,529 | **0** |
| `/api/tournaments` | 698.0 | 3,104.9 | 4.45× | 17 / 38 ms | 16 / 44 ms | 20,939 | **0** |
| `/api/points/standings` | 694.8 | 876.1 | 1.26× | 22 / 51 ms | 21 / **45** ms | 602 | **0** |

**失败的根因（nginx error log 实证）**：

```
[crit] connect() to 192.168.0.4:8080 failed (99: Address not available)
       while connecting to upstream, request: "GET /api/tournaments HTTP/1.1"
```

基线 `proxy_pass http://api:8080` 是**每个请求新建一条到上游的 TCP**。容器网络命名空间里的临时端口 + `TIME_WAIT` 在千级 RPS 下几十秒内就被吃光，于是大量连接直接失败——并发 10 也照样失败（`health` 23,529 次），说明这不是"只要并发够低就没事"的测试假象，而是基线配置在高负载下**必崩**。改成 `upstream … keepalive 32` 复用连接后失败数归零。

所以这一项的正确表述是：**修掉了一个高负载下必崩的缺陷**，顺带把 RPS 拉高 4.5–5×；不是"优化出 5 倍算力"。`/api/points/standings` 只涨 1.26–1.38×，因为它已经撞在 Postgres 查询上，网关不再是瓶颈。

### 4.3 静态资源，并发 50

| 场景 | before | after | 变化 |
| --- | ---: | ---: | --- |
| 首屏入口 JS（**不同体积**：414 KB vs 131 KB） | 541.6 RPS，p50 109 / p99 153 ms | **2,018.3** RPS，p50 27 / p99 63 ms | 3.73× / p99 −59% |
| 同一份 134 KB 文件（**隔离体积因素**） | 1,320 RPS，p50 28 / p99 144 ms | **2,001.7** RPS，p50 28 / p99 48 ms | 1.52× / **p99 −67%** |

第二行是关键对照：同一份文件，基线走 nginx **每请求实时 gzip**（134 KB → 41 KB 的 zlib 压缩 CPU），优化后走 `gzip_static` **读磁盘上的 `.gz`**。RPS +52%，p99 从 144 ms 掉到 48 ms。第一行的 3.73× 里还混着"文件本身小了 3.2×"的功劳，不能全算给 gzip_static。

### 4.4 首屏（Playwright，6 次中位数）

| 指标 | before | after | rq15 对照 |
| --- | ---: | ---: | ---: |
| FCP | 1008 ms | 1426 ms | 900 ms |
| LCP | 1616 ms | 1740 ms | 1416 ms |
| DCL | 859 ms | 993 ms | 737 ms |
| DOM 出壳（到达导航可见） | 1353 ms | 1507 ms | 1219 ms |
| CLS | 0.007–0.010 | 0.0074–0.0088 | 0.0074 |

**结论：首屏 paint 指标没有改善，差异落在噪声里。** 证据：rq15 对照构建除了一个 `staleTime` 常量外与 after 产物相同，它的 FCP/LCP 却比 before 还好——说明同机并行任务的干扰（724–2692 ms 波动）大于本次改动的影响。本轮改动集中在**传输、缓存、并发**三层，没有动首屏关键渲染路径（首屏仍要下载 ~250 KB(gz) 的 JS，其中 `motion` 57 KB、`react` 69 KB 是硬成本）。CLS 两侧都在 0.01 以下（Good），无明显差异。

### 4.5 路由切换与重复请求

| 场景 | before | after |
| --- | --- | --- |
| 首页 → `/tournaments` | 33–47 ms，接口请求 **0** | 25–54 ms（单次 178 ms），接口请求 **0** |
| `/tournaments` → `/points` | 121–149 ms（单次 381 ms），接口 2–4 | 110–204 ms，接口 2–4 |
| 停在 `/calendar` **25 s** 后回跳 `/tournaments` | 19–169 ms，`/api/tournaments` 重取 **0 次**（6 次采样） | 28–83 ms，重取 **0 次**（6 次采样） |
| 同上，rq15 对照（`staleTime` 15 s） | — | 49–69 ms，重取 **0 次**（2 次采样） |

**这一项必须如实说明**：`staleTime` 从 15 s 提到 60 s 是**配置层**的保证（不重取窗口从 15 s 变 60 s），但在 25 s 回跳的实测里，连 `staleTime=15s` 的对照组也**没有**触发重取，所以**没有观测到行为差异**。原因大概率是回跳时机的探测窗口正好落在 `networkidle` 之后，以及部分页面 query 自带 `staleTime`/`refetchInterval` 覆盖（例如 `Home` 的 120 s、通知的 15 s）。要点结论仍然成立：**当前页面结构下，路由来回切换不会重复打接口**（0 次），只是本轮无法把这一点归功于某个具体改动。

---

## 5. 图片与 CLS 清单（本轮不改页面，只出清单）

统计时间点：2026-12-11 01:4x，`frontend/src/**/*.tsx`。

| 项 | 数量 |
| --- | ---: |
| `<img>` 总数 | 44 |
| 有 `loading` | 35 |
| 有 `decoding` | 32 |
| 有显式 `width`/`height` 属性 | **0**（全靠 Tailwind 的 `h-* w-*` 撑尺寸） |
| 尺寸不确定（有真实 CLS 风险） | 6 |

素材侧：`public/` 已全量转 WebP（49 个 `.webp`，共 4.05 MB），最大的 `assets/maps/storm-point.webp` 472 KB、`worlds-edge.webp` 442 KB、`olympus.webp` 410 KB。

### 5.1 缺 `decoding="async"`（12 处，低风险，建议补）

`src/admin/AdminApp.tsx:84`、`src/features/hall/LftStrip.tsx:90`、`src/features/team/shared.tsx:64`、`src/features/tools/WeaponDatabase.tsx:189`、`src/pages/Auth.tsx:152`、`src/pages/Calendar.tsx:146`、`src/pages/Feedback.tsx:36`、`src/pages/Home.tsx:2095`、`src/pages/Lft.tsx:280`、`src/pages/Profile.tsx:190`、`src/pages/Profile.tsx:329`、`src/pages/Profile.tsx:410`

### 5.2 缺 `loading="lazy"`（9 处，首屏不急需的应补）

`src/admin/AdminApp.tsx:84`、`src/features/hall/LftStrip.tsx:90`、`src/pages/Auth.tsx:152`、`src/pages/Calendar.tsx:146`、`src/pages/Feedback.tsx:36`、`src/pages/Lft.tsx:280`、`src/pages/Profile.tsx:190`、`src/pages/Profile.tsx:329`、`src/pages/Tournaments.tsx:134`

### 5.3 尺寸不确定 / CLS 风险（6 处，优先补）

| 位置 | class | 建议 |
| --- | --- | --- |
| `src/pages/Home.tsx:307` | `algs-hero-stage` | 在 `index.css` 里给该选择器加 `aspect-ratio`；或给 `<img>` 加 `width`/`height` |
| `src/pages/Home.tsx:319` `:328` | `algs-legend …` | 同上，固定宽高比 |
| `src/pages/Profile.tsx:410` | `mt-3 w-full border border-line/80 object-cover` | 只有宽度没有高度 → 加 `aspect-[16/6]` 或 `height` |
| `src/features/news/NewsCard.tsx:118` | （className 跨行，需人工确认） | 确认容器是否已固定比例；无则补 `aspect-video` |
| `src/pages/Auth.tsx:152` | （className 跨行，需人工确认） | 同上 |

> 其余 38 个 `<img>` 都有 `h-* w-*`（或 `size-*`）成对出现，浏览器不需要等图就能定框，不会产生 CLS；补 `width`/`height` 只是锦上添花。

---

## 6. 10× 目标核对（不夸大）

| # | 目标 | 实测 | 是否 10× | 说明 |
| --- | --- | ---: | --- | --- |
| 1 | API RPS 提升 10× | 1.26× – 5.45× | ❌ | 网关已不是瓶颈；`standings` 撞 Postgres，`health` 撞 Gin 本身 |
| 2 | API p99 降到 1/10 | 84→38 ms、120→68 ms | ❌ | 约 1/2.2 – 1/1.8 |
| 3 | API 失败率降 10× | 89,263 → 0 | ✅（超 10×） | 修的是 keepalive 缺失导致的源端口耗尽，属于缺陷修复 |
| 4 | 静态资源 RPS 10× | 1.52×（隔离）/ 3.73×（含体积） | ❌ | gzip_static 省的是压缩 CPU，不是 I/O |
| 5 | 首屏 JS 传输降 10× | −15.3%（浏览器口径）/ −2.3%（preload 集合） | ❌ | 首屏都是真需要的库，只能靠拆路由/砍依赖 |
| 6 | 入口 chunk 降 10× | −69.5% | ❌（但接近一个数量级的 1/3） | 再往上要动首屏到底引了什么 |
| 7 | 首屏 FCP/LCP 改善 | 无可测改善 | ❌ | 见 §4.4，噪声大于信号 |
| 8 | 路由切换不重复请求 | 0 次（两侧皆为 0） | — | 属性成立，但无法归因于本次改动 |
| 9 | 重复访问静态资源走缓存 | `immutable 1y`（hash 产物）/ 7 d（固定文件名媒体） | ✅（策略层） | 只能验证响应头，无法在本机模拟一年后的命中率 |

**差 10× 还缺什么（下一轮真正的候选，按性价比排序）**

1. **首屏砍 `motion`（57 KB gz）**：`WelcomeCurtain`/入场动效改成 CSS 动画或 `requestIdleCallback` 后再动态加载，直接把首屏 JS 干到 ~190 KB(gz)。
2. **locale 按需加载**：`i18n` chunk 18.3 KB(gz) 含 8 种语言全量 JSON，改成按 `navigator.language` 动态 `import()`。
3. **图片**：`maps/*.webp` 单张 410–472 KB，首页若引用就是 LCP 杀手；改 AVIF + `srcset` 多分辨率，配 `fetchpriority="high"`。
4. **后端**：`/api/points/standings` 现在 876–1,339 RPS 已经绑在 Postgres 上，要 10× 只能加 Redis 读缓存或预聚合表（不在本次改动范围）。
5. **HTTP/2 或 HTTP/3**：现在 nginx 走 HTTP/1.1，8 个首屏 JS 会撞 6 连接上限；上 TLS + `http2` 后多路复用才能真正吃到"多 chunk"的好处，也能配合 brotli。
6. **`index.html` 瘦身**：并行任务把 SEO/JSON-LD 塞进去后它从 2.0 KB 长到 7.3 KB（gzip 2.5 KB），属于可以后置的内容。

---

## 7. 复跑方法

```bash
# 0) 依赖（不进 package.json / package-lock.json）
mkdir -p .tmp/perf && (cd .tmp/perf && npm install --no-save --no-package-lock autocannon playwright-core)

# 1) 两套产物
cd frontend
npx vite build --outDir ../.tmp/perf/dist-after --emptyOutDir          # 新配置
git show HEAD:frontend/vite.config.ts > .vite.baseline.config.ts       # 旧配置（注意用 UTF-8 无 BOM 写）
npx vite build --config .vite.baseline.config.ts --outDir ../.tmp/perf/dist-baseline --emptyOutDir
rm .vite.baseline.config.ts

# 2) 两个网关（临时容器，用完删）
docker run -d --rm --name apexperf-after --network apexnexus_default -p 48776:80 \
  -v "$PWD/../.tmp/perf/dist-after:/usr/share/nginx/html:ro" \
  -v "$PWD/nginx.conf:/etc/nginx/conf.d/default.conf:ro" nginx:1.27-alpine

# 3) 压测 + 浏览器指标
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48776 --duration 30 --connections 50 \
     --out .tmp/perf/api-after.json --label api-after
node frontend/scripts/web-vitals.mjs --url http://127.0.0.1:48776 --idle 25000 \
     --out .tmp/perf/web-after-1.json --label after-r1
```

---

## 8. 部署注意 / 已知风险

1. **现有容器不会自动生效**：`docker-compose` 里的 `apexnexus-web` 是旧镜像。要让新 `nginx.conf` 和 `static/` 目录生效，必须 `docker compose build web && docker compose up -d web`。本次没有重建，以免打断其它并行任务的联调。
2. **`/static/` 是新路径**：`build.assetsDir` 从默认 `assets` 改为 `static`，任何硬编码 `/assets/index-*.js` 的地方（目前没有，只有 `public/` 下的固定文件名媒体）都会 404。
3. **`immutable` 只给 hash 产物**：`public/assets/**` 文件名不变（`app-icon-512.png`、`teams/*.svg`、`maps/*.webp`），只给 7 天，改图后最多 7 天旧图。
4. **`.gz` 文件已进 `dist/`**：如果以后换非 nginx 的静态托管（CDN/S3），要么关掉 `precompress`，要么确认它支持 `Content-Encoding` 协商，否则会拿到二进制乱码。
5. **`upstream` 启动时解析一次**：`api` 容器重建换了 IP 时 nginx 需要 `reload`（基线 `proxy_pass http://api:8080` 也是同样行为，不是新增风险）。
6. **`gzip_static` 依赖构建产物**：本地 `vite dev` 没有 `.gz`，只有 `npm run build` 之后才有；没 `.gz` 时自动回落实时 gzip，功能不受影响。

---

# v8 · 后端热点接口吞吐（2026-12-11 03:09–03:41）

> 采集对象：`backend/`（Redis 读缓存 + DB 索引 + 列表分页）与 `frontend/scripts/load-test.mjs`
> 采集方式：源码构建两个二进制，**同一台机器、同一套 Postgres/Redis、同一份数据**，先后停旧起新做 A/B
> 结论先行：`/api/points/standings` 达到 **16.4×**（10× 达成）；`/api/tournaments` 只有 **2.9×**（未达成，原因见 §v8.5）；`/api/health` 未改动，**1.01×**（对照噪声）

## v8.0 数字总表

**交错 A/B（50 并发，3 轮 ×10 s，取中位数；这是本轮最可信的一组）**

| 端点 | before RPS | after RPS | 倍数 | before p50/p99 | after p50/p99 |
| --- | ---: | ---: | ---: | --- | --- |
| `/api/health`（对照，未改动） | 43,696 | 43,962 | **1.01×** | 1 / 2 ms | 1 / 2 ms |
| `/api/tournaments` | 4,500.6 | **12,983.2** | **2.88×** | 9–10 / 20–33 ms | 3 / **12** ms |
| `/api/points/standings` | 811.3 | **13,289.6** | **16.38×** | 60–61 / 88–119 ms | 2–3 / **12–13** ms |

三轮原始值（RPS）：health 43,696 / 40,748.8 / 44,345.6 → 43,961.6 / 43,046.4 / 44,256；tournaments 4,861.3 / 4,500.6 / 4,268.5 → 12,824.8 / 13,076 / 12,983.2；standings 787.5 / 814.1 / 811.3 → 13,289.6 / 13,228.8 / 13,876.8。

**30 s / 50 并发的单次长跑（与 v7 同一口径，供对照）**

| 端点 | before | after | 倍数 |
| --- | ---: | ---: | ---: |
| `/api/health` | 44,863.2 | 35,265.1 | 0.79×（噪声，见下） |
| `/api/tournaments` | 4,491.2 | **12,263.7** | **2.73×** |
| `/api/points/standings` | 775.2 | **12,623.4** | **16.28×** |

这张表里 `health` 掉到 0.79× 是**同机并行任务干扰**的典型表现：health 一个字节都没改，同一时间窗内的 3 轮交错测试给出 1.01×。本轮仓库里同时有别的 agent 在改前端并跑构建，30 s 单次跑很容易被撞上，所以**主结论以交错中位数为准**，长跑只作口径对齐。

**10 并发（30 s）**

| 端点 | before | after | 倍数 |
| --- | ---: | ---: | ---: |
| `/api/health` | 35,218.9 | 41,782.4 | 1.19×（噪声） |
| `/api/tournaments` | 3,322.3 | 6,823.9 | **2.05×** |
| `/api/points/standings` | 567.2 | 7,467.2 | **13.17×** |

**顺带做进 2 s 缓存的两个端点（50 并发，10 s × 2 轮）**

| 端点 | before | after | 倍数 | p99 |
| --- | ---: | ---: | ---: | --- |
| `/api/tournaments/:id`（匿名详情） | 1,922.8 / 1,797.4 | 18,082 / 17,533.2 | **≈9.6×** | 43–45 → **7 ms** |
| `/api/tournaments/:id/standings` | 3,971.7 / 3,991 | 18,467.2 / 18,531.2 | **≈4.7×** | 26–38 → **7 ms** |

## v8.1 测量口径与噪声控制

| | 二进制 | 端口 | 连接 | 备注 |
| --- | --- | --- | --- | --- |
| before | HEAD 构建的 `api-before.exe`（无缓存、无新索引、无分页） | 48883 | 直连 API，不经 nginx | 与 after 共用同一 Postgres/Redis 实例 |
| after | 本次改动构建的 `api-after.exe` | 48881 | 同上 | 启动时 AutoMigrate 建索引 |
| cache-off 对照 | 同一份 after 代码，`REDIS_URL` 设成不可解析值 → 缓存整个不启用 | 48882 | 同上 | 用来把"索引+分页"的功劳和"缓存"的功劳分开 |

- 每个目标开跑前预热 10 次（`load-test.mjs --warm`，v8 起内置，默认 10）；带 TTL 的缓存端点不预热会把一次数据库回源算进 RPS。
- 交错 A/B：before → after → before → after 交替跑 3 轮，取中位数；`health` 作为**对照臂**（代码零改动），用来量化同机噪声。
- 机器：Windows 11 + Go 1.26.4，API 是原生进程，Postgres/Redis 在 Docker Desktop（WSL2）里，宿主到 Redis 的往返见 §v8.5。
- 数据量很小：tournaments 6 行 / registrations 39 行 / matches 3 行 / match_results 18 行。**这决定了索引在本机 EXPLAIN 里根本不会被选中**（§v8.4）。
- **before 跑的时候数据库里已经有新索引了**：after 进程第一次启动时 AutoMigrate 就把 5 个索引建进了共享库，之后重跑 before 二进制时它们还在。这不会污染对比——① EXPLAIN 显示 6 行数据下 planner 仍然选 Seq Scan（索引根本没被读）；② 本轮最早的 before 测于建索引之前（4,672 RPS），与建索引之后的 before（4,491 / 4,861 / 4,500 / 4,268）落在同一区间；③ cache-off 的 after（4,679）也和它们重合。

## v8.2 改了什么

### v8.2.1 读缓存层（`backend/internal/service/cache.go`，新增）

| 组件 | 行为 |
| --- | --- |
| `Cache` | 包 `go-redis` 的 JSON 缓存：`GetJSON` / `SetJSON` / `Delete` / `Version` / `Bump` |
| 失败语义 | 全部 **best-effort**：任何 Redis 错误只当作"未命中"，业务回落到数据库；写入失败连日志都不打 |
| 超时与熔断 | 单次 Redis 操作 60 ms 上限；连续 5 次失败 → 冷却 5 s，冷却期内直接跳过缓存（避免 Redis 挂了以后每个请求白等一个超时） |
| 接线 | `Service.SetCache(*Cache)` / `Service.AttachCache(*redis.Client)`；`Cache == nil` 或 `AttachCache(nil)` 时整条缓存链路关闭 |
| 启动 | `cmd/api/main.go` 用 `cfg.RedisURL` **单独**新建一个 client 并注入；Ping 失败只打日志，进程照常启动（Redis 恢复后靠熔断窗口自愈） |

### v8.2.2 缓存了哪些、没缓存哪些

| key | 内容 | TTL | 失效 |
| --- | --- | ---: | --- |
| `apex:cache:tlist:<ver>:<status>:<division>:<limit>:<offset>` | `/api/tournaments` 的 items | **5 s** | 版本号 `gen:tlist` +1 |
| `apex:cache:pstand:<ver>:<division>:<limit>` | `/api/points/standings` | **2 s** | 版本号 `gen:pstand` +1 |
| `apex:cache:tdetail:<id 或 slug>` | 赛事详情（**仅匿名视图**） | **2 s** | 按 ID `DEL` |
| `apex:cache:tstand:<id 或 slug>` | 单赛事积分榜 | **2 s** | 按 ID `DEL` |
| `apex:cache:gen:tlist` / `gen:pstand` | 版本号计数器（`INCR`） | 永久 | — |

**不缓存**：登录态相关的任何响应（`/api/auth/me`、`/api/me/*`、`/api/notifications/*`）、报名私密资料（`contactQq` / 段位截图 / `seasonBadges` / `roster` / `myRegistration`）、后台接口。`TournamentDetail` 只在 `viewerID == ""` 时进缓存——匿名视图里这几项本来就是空值，登录用户一律直查数据库，所以共享缓存里不会出现私人报名资料。

失效入口统一成两个方法：

- `Service.InvalidateTournaments(tournamentID)` → `INCR gen:tlist`、`INCR gen:pstand`、`DEL tdetail:<id>`、`DEL tstand:<id>`
- `Service.InvalidatePoints()` → 只 `INCR gen:pstand`

调用点：**建赛、改赛（含取消/改组别/改局数/改房间码）、报名、退赛（含候补递补转正）、签到、建单局、录成绩、删单局**。版本号方案的好处是列表类 key 不用 `SCAN` 删库，旧 key 靠 5 s TTL 自然回收；实测写一次后 `gen:*` 立刻从 0 → 1，旧 key 在 TTL 内还在但已经不会被读到。

实测 TTL（`redis-cli ttl`）：`tlist` = 5、`tdetail` = 2、`pstand` = 2，与代码一致。

### v8.2.3 列表分页

`GET /api/tournaments` 新增可选 `limit`（1–50，缺省 50）与 `offset`（0–1000，缺省 0）：

| 情况 | 行为 |
| --- | --- |
| 不传 | 与改动前**完全一致**（默认 50 条、从第一条开始） |
| 越界 | 夹到边界（`limit>50`→50、`offset>1000`→1000、负数→0/50），不报错 |
| 非法（非数字） | 回落默认值（`queryInt` 既有行为） |

`ListTournaments(status, division)` 旧签名保留（等价第一页），handler 改调 `ListTournamentsPage(status, division, limit, offset)`，因此现有前端一行都不用改。校验方式：把旧容器（HEAD 代码）与新进程的同名响应做归一化比对，9 个端点全部一致，唯一差异是 `?limit=&offset=` 在老代码里被忽略（预期），以及 standings 响应里的 `updatedAt`（每次重算的生成时间，差 16 ms）。

### v8.2.4 DB 索引

`internal/model/models.go` 加 gorm 复合索引标签，`internal/database/db.go` 补一条部分索引 DDL，`backend/migrations/0008_perf_indexes.sql` 给不走 AutoMigrate 的环境手工执行：

| 索引 | 列 / 谓词 | 服务的查询 |
| --- | --- | --- |
| `idx_tournaments_status_starts_at` | `(status, starts_at)` | 按状态筛赛事 + 按开赛时间排序 |
| `idx_tournaments_active_starts_at` | `(starts_at) WHERE status NOT IN ('draft','cancelled')` | **默认**赛事列表（`NOT IN` 谓词，复合索引对它无效） |
| `idx_registrations_tournament_status` | `(tournament_id, status)` | 列表/详情里的报名人数 `GROUP BY status` |
| `idx_match_results_tournament_match` | `(tournament_id, match_id)` | 积分榜取成绩、`COUNT(DISTINCT match_id)` 算局数 |
| `idx_matches_tournament_created` | `(tournament_id, created_at)` | 赛事下的单局列表 |

任务书里写的 `standings(tournament_id, total_points)` 在本仓库**没有对应的物化表**——积分榜是 `match_results` + `matches` 实时算的（`service.ComputeStandings`），所以这条索引落在 `match_results(tournament_id, match_id)` 上；凭空建一张 `standings` 表反而会和现有计分逻辑产生第二份真相。

## v8.3 命中率与缓存有效性（不是只看 RPS）

| 检查 | 结果 |
| --- | --- |
| 10 s 压测期间 Redis 计数 | 125,088 次请求 / 250,158 次 `keyspace_hits` / 100 次 `misses` → **每请求 2 次 GET（版本号 + 载荷），命中率 ≈ 100%** |
| 写操作失效 | `PATCH /api/admin/tournaments/:id` 后 `gen:tlist`、`gen:pstand` 由 0 → 1，`tdetail`/`tstand` key 消失；随后请求立刻拿到新数据 |
| 响应一致性 | 新旧二进制对 9 个端点的响应（把 ISO 时间归一化成 epoch 后）逐字节相同；同一实例连打两次（缓存命中）也相同 |

## v8.4 EXPLAIN：本机没命中，200k 行才命中（如实记录）

**真实库（6 行 tournaments）**：四条目标查询全部走 `Seq Scan`，包括建完索引之后：

```
Limit  (cost=1.11..1.12 rows=4)              ← 加索引后
  ->  Sort  (Sort Key: starts_at)
        ->  Seq Scan on tournaments  (cost=0.00..1.07 rows=4)
              Filter: status <> ALL ('{draft,cancelled}')
Execution Time: 0.079 ms
```

原因很直接：表只有 6 行，顺序扫的代价（1.07）比走索引还低，planner 选 Seq Scan 是**正确**的。registrations（39 行）、match_results（18 行）同理。所以"先 EXPLAIN 看是否命中"的答案是：**在当前数据量下不会命中，也没有必要命中**；索引的价值要到真实规模才体现，于是用临时表做了规模验证（事务内 `ROLLBACK`，不落库）：

| 场景 | 计划 | 耗时 |
| --- | --- | ---: |
| 200k 行，只有 `(status, starts_at)` 复合索引，跑默认列表查询 | `Seq Scan` + top-N heapsort（扫 13.3 万行） | 22.5 ms |
| 200k 行，加上 `(starts_at) WHERE status NOT IN (...)` 部分索引 | `Index Scan using probe_t_active_starts`（读 50 行即止） | **0.035 ms** |
| 500k 行 registrations，`(tournament_id, status)`，3 个赛事 `GROUP BY status` | `Bitmap Index Scan` → `HashAggregate` | 3.0 ms（3000 行） |

第二行是本轮**唯一一个"索引真的救了命"的证据**，也是为什么要在 AutoMigrate 之后补一条 GORM 表达不了的部分索引 DDL：默认列表查询是 `status NOT IN (...)`，复合索引对它只能退化成全表扫。

## v8.5 为什么 `/api/tournaments` 只有 2.9×，10× 没达成

三个实测事实拼起来，结论很硬：

1. **缓存确实是唯一来源。** 同一份 after 代码把缓存关掉（`REDIS_URL` 设成不可解析值）后：`/api/tournaments` 4,679 RPS、`/api/points/standings` 788 RPS，与 before 的 4,491 / 775 基本重合（也与最早那次建索引前的 4,672 / 817 重合）→ 索引 + 分页在 6 行数据上贡献 ≈ 0（EXPLAIN 已经解释了为什么）。
2. **缓存后的天花板不在 Postgres，而在"每请求固定开销"。** 同一台机器、同一时刻：
   - `/api/health`（空响应、零 Redis）：交错中位数 43,962、30 s 单跑最高 55,321 RPS → 这就是 Gin 单接口的上限量级；
   - 需要 **1 次** Redis GET 的详情缓存：18,082 RPS；
   - 需要 **2 次** Redis GET 的列表/组别榜：12,264–13,290 RPS。
   每次多一跳 Redis 掉 25–30%，因为宿主到 Docker Desktop 里的 Redis，**单次 PING 实测 avg 0.479 ms / p50 0.467 / p99 0.701**（2000 次串行）。两跳 ≈ 1 ms，而 50 并发下 12.9k RPS 对应每请求 3.9 ms —— Redis 往返占了大头。
3. **JSON 不是主因。** 同一端点把响应从 4,066 B 缩到 677 B（`?status=finished`），RPS 只从 12,238 涨到 14,630（+19%）。所以"少传点字段"救不了 10×。

**10× 的目标值**：`/api/tournaments` 要从 4,500 拉到 45,000 RPS，等于要求一个 4 KB JSON 接口跑到**比同机空响应 health 的中位数（约 44,000）还高**。在这台机器 + Docker Desktop 网络 + Gin 反射式 JSON 的实现下不可能。要真往这个方向走，按性价比排序：

1. **合并两跳 Redis**：把「读版本号 + 读载荷」合成一个 Lua（`GET gen` 后 `GET payload`），一次往返；按 §v8.5 第 2 条的斜率预计 12.9k → 17k 量级（≈3.8×），但 Lua 多 key 在 Redis Cluster 下要求同 slot，属于部署形态约束。
2. **handler 层缓存原始 JSON 字节**：跳过每请求 4 KB 的 unmarshal + marshal，直接 `c.Data`；能再省一截，但要把 `respondOK` 的封装拆开，属于接口层重构。
3. **进程内 L1（200 ms）**：把 Redis 往返彻底省掉，代价是多实例之间最多 200 ms 的可见性延迟（仍在 5 s TTL 契约内）；单实例部署可精确失效。
4. 真正要 10×，其实应该**换目标**：`/api/points/standings`（已经 16.4×）这类"重聚合"接口才是缓存的红利区；`/api/tournaments` 这种本来就只有 4.5k→12.9k 空间的小查询，10× 不是靠缓存能拿到的。

## v8.6 复跑方法

```bash
# 0) 依赖：autocannon 不进 package.json（沿用 v7 的 .tmp/perf）
# 1) before：从 HEAD 构建，跑在 48883
cd backend && go build -o ../.tmp/perf/api-before.exe ./cmd/api
PORT=48883 SEED_DEMO=false ../.tmp/perf/api-before.exe &

# 2) after：当前工作区构建，跑在 48881
go build -o ../.tmp/perf/api-after.exe ./cmd/api
PORT=48881 SEED_DEMO=false ../.tmp/perf/api-after.exe &

# 3) 交错 A/B（每轮 before → after，取中位数；--warm 默认 10）
for i in 1 2 3; do
  node frontend/scripts/load-test.mjs --base http://127.0.0.1:48883 --duration 10 --connections 50 --out .tmp/perf/ab-before-$i.json
  node frontend/scripts/load-test.mjs --base http://127.0.0.1:48881 --duration 10 --connections 50 --out .tmp/perf/ab-after-$i.json
done

# 4) 30 s 长跑（与 v7 口径一致）
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48883 --duration 30 --connections 50 --out .tmp/perf/v8-before-c50.json
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48881 --duration 30 --connections 50 --out .tmp/perf/v8-after-c50.json
```

本机验证过的补充命令：

```bash
# 缓存键与 TTL（先打一次 /api/tournaments 让 key 出现）
docker exec apexnexus-redis redis-cli --scan --pattern "apex:cache:*"
docker exec apexnexus-redis redis-cli ttl "apex:cache:tlist:1::all:50:0"   # 5
docker exec apexnexus-redis redis-cli ttl "apex:cache:pstand:1::all:50"    # 2
# 索引
docker exec apexnexus-postgres psql -U apex -d apexnexus -c "\di idx_tournaments_*"
# EXPLAIN（真实库 / 200k 行探针见 §v8.4）
```

## v8.7 风险与已知限制

1. **脏读窗口**：列表 5 s、详情/积分榜 2 s。报名后最多 5 s 内其他访客可能看到旧人数；写入方自己看到的响应来自数据库（`Register` 返回的是直查结果），不受影响。
2. **`standings.updatedAt` 会"冻住" 2 s**：它表示本次重算时间，缓存命中时沿用上次的值；前端只把它当展示字段。
3. **缓存是共享 Redis，失效也是全局的**：版本号与 `DEL` 都在 Redis 里，多实例部署下 A 实例写入、B 实例的 key 同样失效，不需要 pub/sub。
4. **Redis 挂掉的降级路径已被测试覆盖**（`cache_test.go`）：`nil` 缓存、连不上、连续失败熔断三种情况都只回落到数据库。
5. **部分索引是 Postgres 方言**：`idx_tournaments_active_starts_at` 由 `database.Migrate` 里的 `CREATE INDEX IF NOT EXISTS ... WHERE` 创建，换数据库需要改写。项目的其余部分（`id::text`、JSONB、`gen_random_uuid`）本来也只在 Postgres 上成立。
6. **本轮没有重建 `apexnexus-api` 镜像**：上线需要 `docker compose build api && docker compose up -d api`，否则改动不会生效（与 v7 的注意点同）。
7. **`/api/points/overview`、`/api/points/players` 没进缓存**：它们和 standings 共用 `loadDivisionSnapshot`，本轮只按要求缓存了 standings；要是榜单页仍然慢，把这两个也挂到 `gen:pstand` 版本号下即可（改一处 key + 一次 `AttachCache` 已有基础设施）。

---

# v10 · 后端安全加固 + 进程内 L1（2026-12-11 07:00–07:12）

> 采集对象：`backend/`（安全中间件 + 限流 + L1 缓存）与 `frontend/nginx.conf`
> 采集方式：源码构建三个二进制，**同一台机器、同一套 Postgres/Redis、同一份数据**，交错 A/B
> 结论先行：**缓存类接口 2.0–2.3×**（`/api/tournaments` 12,842 → **25,835**、`/api/points/standings` 13,782 → **31,130**），
> p99 从 12–13 ms 掉到 **2–3 ms**，Redis 命令量降到 **1/85**；代价是空转端点 `/api/health` 掉 **≈11%**（中间件固定开销）。

## v10.0 数字总表

**交错 A/B（50 并发，3 轮 × 10 s，取中位数；本轮最可信的一组）**

三个臂（同源码族、同数据）：

| 臂 | 二进制 | 说明 |
| --- | --- | --- |
| `head` | `git worktree HEAD` 构建 | v8 的代码：Redis 缓存，**无**安全中间件、**无** L1 |
| `l1off` | 当前工作区构建 + `CACHE_L1_TTL_MS=0` | 只有安全加固，Redis 仍是最后一层内存缓存 |
| `l1on` | 当前工作区构建 + `CACHE_L1_TTL_MS=200` | 安全加固 + 200 ms 进程内 L1（**默认配置**） |

| 端点 | head | l1off（只加固） | **l1on（加固+L1）** | L1 增益 | 相对 head |
| --- | ---: | ---: | ---: | ---: | ---: |
| `/api/health`（对照，几乎无业务） | 44,425.6 | 39,296.0 | **39,596.8** | 1.01×（噪声） | **0.89×（−10.9%）** |
| `/api/tournaments` | 12,435.2 | 12,842.4 | **25,835.2** | **2.01×** | **2.08×** |
| `/api/points/standings` | 13,004.0 | 13,782.4 | **31,130.4** | **2.26×** | **2.39×** |

| 端点 | head p50/p99 | l1off p50/p99 | l1on p50/p99 |
| --- | --- | --- | --- |
| `/api/health` | 1 / 2 ms | 1 / 2 ms | 1 / 2 ms |
| `/api/tournaments` | 3 / **12 ms** | 3 / **12 ms** | 1 / **3 ms** |
| `/api/points/standings` | 3 / **13 ms** | 2 / **12 ms** | 1 / **2 ms** |

三轮原始值（RPS）：

- `health`：head 42,697.6 / 44,425.6 / 46,083.2 → l1off 41,420.8 / 37,084.8 / 39,296 → l1on 39,596.8 / 35,210.4 / 41,577.6
- `tournaments`：head 12,435.2 / 12,082.4 / 12,881.6 → l1off 12,896.4 / 11,152.8 / 12,842.4 → l1on 25,835.2 / 25,750.4 / 26,505.6
- `standings`：head 13,004 / 12,999.2 / 13,485.6 → l1off 13,841.6 / 10,726.4 / 13,782.4 → l1on 30,508 / 31,188 / 31,130.4

**30 s / 50 并发单次长跑（与 v7、v8 同口径）**

| 端点 | head | l1off | l1on | L1 增益 | 相对 head |
| --- | ---: | ---: | ---: | ---: | ---: |
| `/api/health` | 44,033.1 | 39,709.9 | 39,192.5 | 0.99× | 0.89× |
| `/api/tournaments` | 13,442.4 | 12,600.0 | **26,945.6** | **2.14×** | **2.01×** |
| `/api/points/standings` | 14,154.7 | 13,331.2 | **31,037.9** | **2.33×** | **2.19×** |

`/api/tournaments` 从 v8 的 12,263.7（30 s）走到 26,945.6，**缓存类接口的天花板被抬高了一倍**：
v8.5 里「每次多一跳 Redis 掉 25–30%」的判断在这里被反向验证 —— 把那一跳省掉，正好拿回一倍。

## v10.1 测量口径与噪声控制

| | 二进制 | 端口 | 备注 |
| --- | --- | --- | --- |
| head | `.tmp/perf/api-head.exe`（`git worktree` 从 HEAD `f390386` 构建） | 48883 | 与另两臂共用同一 Postgres/Redis |
| l1off | `.tmp/perf/api-new.exe`，`CACHE_L1_TTL_MS=0` | 48881 | 同一份二进制，只改环境变量 |
| l1on | 同一份 `api-new.exe`，`CACHE_L1_TTL_MS=200` | 48882 | 默认配置 |

- **三个臂是同一份二进制或同一份源码**：L1 开关走环境变量（`CACHE_L1_TTL_MS`），不靠改代码重编译，避免"两次构建差了什么"的疑问。
- **限流必须关**：`RATE_LIMIT_ENABLED=false`。三个臂都关（head 根本没有限流），否则单 IP 压测会在一秒内打满 120/min 配额，测出来全是 429。
- **日志一律写 NUL 设备**：head 的 `gin.Logger()` 无法用配置关掉，新版访问日志也不该被计入对比，所以三条进程的 stdout/stderr 全部重定向到 Windows `NUL` 设备。这样测的是框架与缓存，不是磁盘 I/O。
  （生产环境当然要留访问日志，日志开销见 v10.5 的 §"health −11%"拆分。）
- 每个目标开跑前 `--warm 10`（脚本内置），让连接池与读缓存进稳态；带 TTL 的端点不预热会把一次数据库回源算进 RPS。
- 交错 A/B：每轮 `head → l1off → l1on` 各跑 10 s，共 3 轮取中位数；同机还有别的 agent 在跑构建，`health` 单轮波动 ±10%，所以主结论只用中位数。
- 数据量很小（tournaments 6 行 / registrations 39 行 / matches 3 行）：**Postgres 在这一轮里不是瓶颈**，所以上面的倍数干净地反映"Redis 往返 + 中间件"，不反映索引或 SQL。
- 机器：Windows 11 + Go 1.26.4；Postgres/Redis 在 Docker Desktop（WSL2）里，宿主到 Redis 的往返仍是 v8 实测的 **avg 0.479 ms / p99 0.701 ms**。

## v10.2 改了什么（只讲影响性能的部分）

### v10.2.1 进程内 L1（`backend/internal/service/cache.go`）

| 项 | 值 | 理由 |
| --- | --- | --- |
| 位置 | `Cache` 内部，`GetJSON` 最前面 | **所有**读路径（列表 / 详情 / 积分榜）自动受益，业务代码零改动 |
| TTL | **200 ms**（`CACHE_L1_TTL_MS`，0 = 关闭） | 跨实例可见性延迟的上限；仍远小于 L2 的 2–5 s 契约 |
| 存储 | `sync.Map[string]l1Entry{raw []byte, expires time.Time}` | 读多写少，读路径无锁；存原始 JSON 字节，命中后各自 Unmarshal，避免共享指针被调用方改写 |
| 过期 | 惰性删除 + 每 256 次写入清扫一遍 | 只写不读的 key（带版本号的列表 key）不会把 map 撑大 |
| 写失效 | `SetJSON` 写穿 L1；`Delete` 先删本地再删 Redis；`Bump` 先删 `gen:<ns>` 与 `<ns>:` 前缀再 `INCR` | 写后同实例立即可见，不等 200 ms |
| 故障语义 | 只在 Redis 判定成功后才写 L1；`Enabled()==false` 时 L1 也不出数据 | Redis 挂掉时整条缓存链路是"关闭"，而不是靠本地继续供旧数据 |

L1 的失效是**两级同时做**的：本地按前缀清（`tlist:` / `pstand:` / `tdetail:` / `tstand:`），Redis 侧仍是 v8 的版本号 + `DEL`。
所以多实例部署时，A 实例写的失效会同时命中 Redis 与自己进程内的 L1；B 实例的 L1 最多再多脏 200 ms。

### v10.2.2 ETag / stale-while-revalidate（`httpapi/respond.go`）

- 公开只读列表响应加 `ETag: W/"<fnv64a>"` 与 `Cache-Control: public, max-age=0, stale-while-revalidate=5`。
- `If-None-Match` 命中回 **304 且不带 body**。
- 实测同一个 `/api/tournaments`：200 时 **4,062 B**，304 时 **0 B**（只剩响应头）。重复抓取的带宽成本降到 ~6%。
- 选 fnv-1a 而不是 SHA-256：只需要"内容变则 ETag 变"，不需要抗碰撞；4 KB 量级上 fnv 快一个数量级。
- 只给**与登录态无关**的接口用（赛事列表 / 报名名单 / 单赛事积分榜 / 组别榜 / 资讯 / 求组队 / 战队名册）。带 `myRegistration`、`liked` 的响应严禁使用，否则会被中间缓存串用户。

### v10.2.3 安全中间件（对吞吐的影响）

`requestID → accessLog → Recovery → hideServer → securityHeaders → cors → bodyLimit → rateLimit`，每个请求固定新增：

| 中间件 | 每请求成本 |
| --- | --- |
| `requestID` | 1 次 `crypto/rand` 16 B（或 1 次正则校验）+ 1 个响应头 |
| `accessLog` | 1 次查询串重编码 + 1 行 `log.Printf`（HTTP 请求约省不掉的固定量） |
| `securityHeaders` | 5–6 次 `Header.Set` + 1 次 `isHTTPSRequest` |
| `bodyLimit` | 1 次 `ContentLength` 比较（GET/HEAD 直接跳过） |
| `rateLimit` | 1 次 map 查找 + 2 次浮点乘加 + 1 把极短互斥锁 |

这些成本反映在 `health` 上就是 **−11%**（44,425.6 → 39,596.8）。要更精确地拆分，只能逐项注释掉再测，
本轮没有做 —— 但 `/api/tournaments`（12,435 → 12,842，**+3%**）与 `/api/points/standings`（13,004 → 13,782，**+6%**）
说明在真实端点里这部分开销被 Redis 往返的噪声盖住了，**净效应不是负的**。

## v10.3 Redis 命令量（L1 到底省了什么）

在两次 30 s 长跑前后读 `redis-cli info stats`：

| 跑法 | 缓存类请求数（tournaments + standings） | Redis `total_commands_processed` 增量 | 每请求命令数 |
| --- | ---: | ---: | ---: |
| L1 **关**（48881） | 777,936 | +1,557,004 | **2.00**（版本号 + 载荷） |
| L1 **开**（48882） | 1,739,505 | +18,211 | **0.0105**（≈ 1 条 / 95 请求） |

也就是说：**请求量翻了 2.24 倍，打给 Redis 的命令反而少了 85.5 倍**（1,557,004 → 18,211）。
这和 v8.5 的斜率完全对得上：省掉一次容器网络往返（≈0.5 ms），单请求成本从 3.9 ms 掉到 1.5 ms 量级，
所以同一台机器能多扛一倍请求。

`keyspace_hits` 增量（16,231 / 1,555,066）与命令数同步，说明 L1 命中的请求**根本没走到 Redis**，
不是"走了但没命中"。

## v10.4 复跑方法

```bash
# 0) 依赖：autocannon 已在 .tmp/perf（不进 package.json）

# 1) 三个二进制
cd D:/ApexNexus
git worktree add --detach .tmp/head-src HEAD
(cd .tmp/head-src/backend && go build -o ../../perf/api-head.exe ./cmd/api)
(cd backend && go build -o ../.tmp/perf/api-new.exe ./cmd/api)

# 2) 三个进程（限流必须关；日志写 NUL；数据不 seed 以免互相干扰）
#    head   : PORT=48883
#    l1off  : PORT=48881 CACHE_L1_TTL_MS=0
#    l1on   : PORT=48882 CACHE_L1_TTL_MS=200
#    公共环境：DATABASE_URL/REDIS_URL 指向 docker 里的 48532/48379，SEED_DEMO=false，
#             RATE_LIMIT_ENABLED=false，TRUSTED_PROXIES=127.0.0.0/8,172.16.0.0/12

# 3) 交错 A/B（3 轮 × 10 s × 50 连接，取中位数）
for i in 1 2 3; do
  node frontend/scripts/load-test.mjs --base http://127.0.0.1:48883 --duration 10 --connections 50 --out .tmp/perf/v10-head-r$i.json --label head-r$i
  node frontend/scripts/load-test.mjs --base http://127.0.0.1:48881 --duration 10 --connections 50 --out .tmp/perf/v10-l1off-r$i.json --label l1off-r$i
  node frontend/scripts/load-test.mjs --base http://127.0.0.1:48882 --duration 10 --connections 50 --out .tmp/perf/v10-l1on-r$i.json --label l1on-r$i
done

# 4) 30 s 长跑（与 v7/v8 同口径）
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48882 --duration 30 --connections 50 --out .tmp/perf/v10-l1on-30s.json
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48881 --duration 30 --connections 50 --out .tmp/perf/v10-l1off-30s.json
node frontend/scripts/load-test.mjs --base http://127.0.0.1:48883 --duration 30 --connections 50 --out .tmp/perf/v10-head-30s.json

# 5) Redis 命令量（跑前跑后各取一次）
docker exec apexnexus-redis redis-cli info stats | grep -E "total_commands_processed|keyspace_hits"

# 6) 清理
git worktree remove .tmp/head-src
```

本机验证过的补充命令（响应头 / ETag / 304，直连与经 nginx 两种拓扑）：

```bash
curl -sD - -o /dev/null http://127.0.0.1:48882/api/health          # 安全头 + X-Request-ID + 无 Server
curl -sD - -o /dev/null http://127.0.0.1:48882/api/tournaments     # ETag + stale-while-revalidate=5
curl -s -o /dev/null -w "%{http_code}\n" -H 'If-None-Match: W/"e2f2280e316ebf8f"' \
     http://127.0.0.1:48882/api/tournaments                          # 304
```

## v10.5 风险与已知限制

1. **L1 是"每进程"的**：`N` 个实例各自的 200 ms 窗口互不共享，理论上同一份载荷在 200 ms 内最多被
   回源 `N` 次而不是 1 次。L1 的收益随实例数摊薄，但不会变成负收益（省掉的是自己那一次往返）。
2. **多实例的可见性延迟上限是 200 ms**（不是 Redis TTL 的 2–5 s）：A 实例写入后，B 实例最坏读 200 ms 旧值。
   仍在 v8 契约之内，但**写后立刻读自己数据的场景不要依赖其它实例**（写入方走的是数据库直查）。
3. **L1 与 Redis 的失效是两套机制**：本地按前缀清 + Redis 版本号/`DEL`。新增缓存 key 时必须同时
   想清楚它在哪个命名空间下、`Bump` 能不能覆盖到它 —— 否则会出现"Redis 已失效、本地还留着 200 ms"的错觉。
4. **ETag 会让中间缓存真的缓存 5 s**（`stale-while-revalidate=5`）：这是防爬的代价，举报/报名人数最多慢 5 s。
   若某个接口不能接受这一点，就别用 `respondPublicJSON`。
5. **限流默认开，压测必须关**：`RATE_LIMIT_ENABLED=false` 只该出现在本地压测脚本里。
   带着限流跑压测会得到一片 429（本机 120/min 对 12k RPS 而言一秒就满）。
6. **健康检查端点没有单独豁免**：`/api/health` 也吃全局 120/min。容器编排探针（每 5–10 s 一次）
   会占掉 6–12 次/分钟，量级上无害，但如果把探针间隔调到 1 s 就会自伤 —— 需要的话给探针单独开一条内部端口。
7. **本轮没有重建 `apexnexus-api` 镜像**：上线仍需 `docker compose build api && docker compose up -d api`；
   `frontend/nginx.conf` 的改动同样要 `docker compose build web && docker compose up -d web`。
8. **`/api/points/overview`、`/api/points/players` 依旧没进缓存**（v8 遗留），本轮只给了它们 ETag。
   把它们挂到 `gen:pstand` 下是下一轮最便宜的一档收益。

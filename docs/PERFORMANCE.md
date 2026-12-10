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

**10× 目标：未达成。**最大单项 5.08×（`/api/tournaments` RPS）。唯一达到"数量级"的是失败率（89,263 → 0）与"发版后入口重下载量"（−69.5%），但这两项都不是 RPS，不能算 10×。详见 §6。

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

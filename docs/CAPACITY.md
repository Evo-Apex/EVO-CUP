# ApexNexus 容量规划与压测报告

> 实测日期：2026-12-22 · 压测机：32 核 / 39 GB（Docker Desktop / WSL2，单机全栈）
> 被测对象：`apexnexus-api`（GHCR latest 镜像）+ `apexnexus-web`（nginx）+ PostgreSQL 16 + Redis 7，docker compose 同机部署
> 工具：autocannon（HTTP 电池）+ 自研 SSE 并发器 + docker stats 2 s 采样
> 脚本与原始数据：[`tools/loadtest/`](../tools/loadtest/) · 结果 JSON：[`results/battery-2026-12-22.json`](../tools/loadtest/results/battery-2026-12-22.json)

---

## 0. 一页结论

**每核效率（实测锚点）**：混合读 ≈ **800 RPS/核**（api+PG 合计，100% 预算）；按 60% 生产预算 = **~480 RPS/核**。登录 bcrypt 是唯一贵操作：**~21 次/核/秒**。SSE 极便宜：**~30–50 KB/连接**，2000 条建连 6.7 s、零失败。

### 0.1 单机配置 → 承载能力速查表

假设：混合流量（70% 缓存读 / 20% 认证读 / 10% 列表与写），60% CPU 预算，api+web+PG+Redis 同机。

| 配置 | 持续混合 RPS | 同时在线活跃¹ | 在线²（含挂 SSE） | 登录洪峰³ | SSE 观众⁴（内存口径） | 估算 DAU⁵ |
| --- | --- | --- | --- | --- | --- | --- |
| **2C 4G** | ~500 | ~7,500 | ~30,000 | ~1,500/min | ~8k | 6–15 万 |
| **4C 8G** | ~1,000 | ~15,000 | ~60,000 | ~3,000/min | ~16k | 12–30 万 |
| **8C 16G** | ~2,000 | ~30,000 | ~120,000 | ~6,000/min | ~32k | 25–60 万 |
| **16C 32G** | ~4,000 | ~60,000 | ~240,000 | ~12,000/min | ~64k | 50–120 万 |
| **32C 64G**（本次实测机） | ~8,000（缓存读实测 13k） | ~120,000 | ~480,000 | ~24,000/min | ~128k | 100–240 万 |

¹ 同时在线活跃 = 每 15 s 发一次请求的用户（RPS × 15）。
² 在线 = 挂着页面/SSE、每 60 s 至多一次请求（RPS × 60）。
³ 全员同时登录的极端洪峰（bcrypt 上限），实际被「登录 10/min/IP」限流二次收敛。
⁴ 内存口径 = 可用 RAM ÷ 50 KB/连接；**真正的闸门是应用配额：单场比赛 200 条/实例**（见 §4.3）。
⁵ DAU ≈ 峰值在线 × 3–5（社区赛站点经验比值），仅作量级参考。

### 0.2 反向查：我要接 N 个用户，买什么

| 目标（同时在线活跃） | 最低配置 | 舒服配置 |
| --- | --- | --- |
| ≤ 1,000（一场中型社区赛日常） | 2C 4G | 4C 8G |
| ≤ 5,000（热门赛报名日） | 2C 4G | 4C 8G |
| ≤ 20,000（大型赛开赛夜） | 4C 8G | 8C 16G |
| ≤ 50,000 | 8C 16G | 16C 32G |
| ≤ 120,000 | 16C 32G | 32C 64G 或拆库 |
| 更规模 → 先拆 | PG/Redis 独立主机，api 无状态横向扩（SSE 配额按实例算，见 §4.3/§6） | |

**内存全线不是瓶颈**：全场景 api 容器 40–124 MB、PG ~100–130 MB、Redis <20 MB。4G 机器跑全栈绰绰有余，**买大就买核**。

---

## 1. 测量方法

- **压测容器**：与生产同镜像，`RATE_LIMIT_ENABLED=false` + `TRUSTED_PROXIES=127.0.0.0/8,172.16.0.0/12,10.0.0.0/8`，端口 48881，与生产容器（48880，限流开）共享同一 PG/Redis。主容器全程未动，做对照。
- **电池**：每场景预热 5 s + 计量 30 s，autocannon JSON 输出；读场景 200 连接，POST 场景 50 连接（bcrypt 重，避免连接堆积掩盖真实延迟）。
- **SSE**：`tools/loadtest/sse.mjs`，XFF 打散 IP 绕开每 IP 5 条配额，100 条/批建连，保持 20 s 后全断，对比 docker stats 与 `/proc/1/fd`。
- **采样**：`tools/loadtest/sampler.sh` 每 2 s 记 4 容器 CPU%/内存，`analyze.mjs` 按场景窗口聚合。
- **已知偏差（如实记录）**：① 压测机与被测机同机，autocannon 自身吃 CPU，RPS 是**下界**；② Docker Desktop NAT 使大静态文件吞吐被生成端卡住（§3 web-static-js）；③ 数据量为 170 场比赛 / 千级用户的真实库，不是空库。

---

## 2. HTTP 电池实测（30 s / 场景）

| 场景 | 并发 | RPS | p50 | p99 | max | api CPU | PG CPU | api 内存 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET /api/health | 200 | **14,316** | 13 ms | 31 ms | 102 ms | 3.4 核 | 0.8 核 | 40 MB | 空转基线 |
| GET /api/tournaments | 200 | **3,376** | 54 ms | 134 ms | — | 5.9 核（峰 12.8） | 0.9 核 | 124 MB | **未缓存**，JSON 序列化重 |
| GET /api/tournaments/:id | 200 | **13,294** | 13 ms | 50 ms | — | 4.4 核 | 0.5 核 | 61 MB | L1+Redis 缓存命中 |
| GET /api/points/standings | 200 | **12,128** | 12 ms | 18 ms | — | 4.9 核 | 1.6 核 | 117 MB | 缓存命中 |
| GET /api/auth/me | 200 | **13,382** | 13 ms | 39 ms | — | 8.0 核 | **7.7 核** | 57 MB | RPS 高但 **PG 每请求都打** |
| POST /api/auth/login | 50 | **404** | 105 ms | 361 ms | 778 ms | **17.2 核** | 1.8 核 | 45 MB | bcrypt cost 10，纯 CPU 墙 |
| POST /api/feedback | 50 | **4,205** | 9 ms | 51 ms | 290 ms | 5.6 核 | 4.2 核 | 44 MB | 12.6 万条 INSERT 零失败 |
| GET /（web nginx） | 200 | **11,589** | 19 ms | 42 ms | 97 ms | — | 0.5 核 | web 1.5 核 | 静态+gzip_static |
| GET /static/AdminApp.js（643 KB） | 200 | **283** | 611 ms | 1,258 ms | 1,405 ms | — | — | — | ≈178 MB/s，**Docker Desktop NAT 上限**，非 nginx 上限 |

派生效率（api+PG 合计核数）：

| 路径 | RPS/核 | 备注 |
| --- | --- | --- |
| health | ~3,400 | 纯网络栈 |
| 缓存读（detail/standings） | ~1,900–2,900 | 最便宜的业务路径 |
| auth-me | ~850 | PG 占一半成本 |
| tournaments 列表 | ~500 | 缓存化后预计 ×3–4 |
| 写（feedback INSERT） | ~430 | PG pool 24 连接内 |
| **login** | **~21** | 全系统最贵，贵 40–160 倍 |

---

## 3. SSE 实时通道专项

| 档位 | 建连耗时 | 失败/429 | 内存 Δ | 每连接 | fd Δ | 断开回收 |
| --- | --- | --- | --- | --- | --- | --- |
| 200（1 场，配额顶格） | 0.8 s | 0 | +13.8 MiB | ~71 KB | +200 | fd 精确归位 |
| 1,000（5 场） | 3.7 s | 0 | +51.4 MiB | ~53 KB | +1,000 | fd 精确归位 |
| 2,000（10 场） | 6.7 s | 0 | +54.1 MiB | ~28 KB | +2,000 | fd 精确归位 |

- 静置时 SSE **零 CPU**（无事件不写），成本全在内存与 fd。
- 2,000 连接时 api 容器 CPU 0%、内存 151 MB —— Go 的 goroutine-per-conn 模型毫无压力。
- **外推**：10k 连接 ≈ 300–500 MB 内存；50k ≈ 1.5–2.5 GB。Linux 服务器把 `nofile` 提到 100k+ 即可（容器内实测 fd 与连接 1:1，无泄漏）。

### 3.1 真正的 SSE 闸门：应用配额

[`stream_guard.go`](../backend/internal/httpapi/stream_guard.go)：`streamMaxPerTournament = 200`、`streamMaxPerIP = 5`。

- **单场比赛在单实例上最多 200 个实时跳分观众**，第 201 个直接 429 `sse_quota`。
- 这是**进程内**配额：横向扩 N 个 api 实例 = N×200（但需要 sticky 或广播总线，见 §6）。
- 热门决赛夜 >200 人看跳分是大概率事件——**这是容量表里最先撞到的业务墙**，不是服务器墙。建议把 200 提成环境变量（如 `SSE_MAX_PER_TOURNAMENT`），单机先给到 2,000（内存账：2,000×50 KB=100 MB，毫无压力）。

---

## 4. 容量模型（数字怎么来的）

### 4.1 公式

```
持续 RPS      = 核数 × 800 × 0.6        （800 = 实测混合每核 RPS；0.6 = 生产预算）
同时在线活跃  = RPS × 15 s              （P2 活跃用户模型）
在线          = RPS × 60 s              （P1 挂机/SSE 模型）
登录洪峰/min  = 核数 × 21 × 60 × 0.6    （bcrypt 实测每核 21 次/秒）
SSE 内存      = 连接数 × 50 KB
```

交叉验证：32 核实测缓存读 13,294 RPS；模型 32×800×0.6 = 15,360 —— 同量级，模型偏乐观 ~15%，速查表已按此收过。

### 4.2 为什么 60% 预算

同机全栈要分账：PG（写路径 4.2 核 @4k RPS）、redis、nginx web、OS、以及**突发余量**（开赛夜 RPS 是日常 5–10 倍）。压到 60% 意味着任何单场景打满时还有 40% 缓冲吸收突发与 GC 毛刺。

### 4.3 各资源的先到上限（按本次实测排序）

| 资源 | 上限点 | 先撞谁 |
| --- | --- | --- |
| bcrypt 登录 | 21 次/核/秒 | 开赛/报名洪峰最先死这里 |
| SSE 配额 | 200 条/场/实例 | 热门赛决赛夜第 201 个观众 429 |
| tournaments 列表 | 500 RPS/核（未缓存） | 首页流量大时 CPU 烧在 JSON 上 |
| auth-me | PG 7.7 核 @13k RPS | 认证读没有缓存，PG 先累 |
| PG 连接池 | MaxOpenConns=24 | 写路径 4.2k RPS 内没撞（实测零失败） |
| 内存 | 全线 <130 MB/容器 | 最后才轮到它 |
| fd | 1/连接 | nofile 调好即可 |

---

## 5. 生产默认限流对容量的影响

[`ratelimit.go`](../backend/internal/httpapi/ratelimit.go)：全局桶 **120/min/IP** + 路由桶（登录 10/min、注册 20/min、验证码 120/min、上传/反馈 10/min、埋点 60/min）。

- P2 活跃用户 1 req/15 s = 4/min/IP，离 120 很远；**但校园/网吧 NAT 出口几百人共享一个 IP** 时会撞——这正是 `TRUSTED_PROXIES` + 真实客户端 IP 必须在 nginx 层传对的原因（压测容器靠 XFF 打散才绕开）。
- 限流器是**进程内**令牌桶：多实例下每实例各算各的，等效配额 ×N（方向是松不紧，安全）。
- 登录 10/min/IP 把 bcrypt 洪峰从「服务器上限」变成「IP 配额上限」：2C 机器 1,500 登录/min 的服务器能力，需要 ≥150 个不同 IP 同时登录才会被撞——实际比内存先到的概率低。

---

## 6. 扩容路线（撞墙之后怎么办）

1. **先调两个常量**（零风险）：`SSE_MAX_PER_TOURNAMENT` 200→2000；tournaments 列表进 L1/Redis 缓存层（detail 已有样板）→ 首页路径 500→2,500+ RPS/核。
2. **auth-me 缓存化**：用户资料进 L1（200 ms TTL）或直接把 role 塞进 JWT claims，PG 那 7.7 核直接省掉。
3. **单机 → 双机**：PG+Redis 搬出去（4C8G 小机器够用到很大规模），api/web 留在主机的比例变成纯 API 核。
4. **api 横向扩**：api 无状态（JWT + PG + Redis），nginx upstream 多实例即可；唯一有状态的是 **SSE 配额表与 Hub 广播**——多实例后跳分广播需要 Redis pub/sub 或粘性会话，这是横向扩前唯一要写的代码。
5. **登录墙**：真到 bcrypt 打满（单场数万人同时登录），给登录接口前面垫 CDN/边缘缓存没有意义，正解是**错峰**（报名日提前发令牌）或临时调低 bcrypt cost（10→9 减半成本，安全性仍够）。

---

## 7. 复跑方法

```bash
# 0) 前置：perf 容器（同镜像 + 关限流 + 信 XFF），主栈照常 up
docker rm -f apexnexus-perf 2>/dev/null
docker run -d --name apexnexus-perf --network apexnexus_default \
  -e PORT=8080 \
  -e DATABASE_URL='postgres://apex:apex@postgres:5432/apexnexus?sslmode=disable' \
  -e REDIS_URL='redis://redis:6379/0' \
  -e JWT_SECRET='<与 .env 一致>' \
  -e RATE_LIMIT_ENABLED=false \
  -e TRUSTED_PROXIES='127.0.0.0/8,172.16.0.0/12,10.0.0.0/8' \
  -p 48881:8080 ghcr.io/ytmour/apexnexus-api:latest

# 1) 登录拿 token（写进 .tmp/loadtest/login.json 供 battery 用）
curl -s -X POST http://127.0.0.1:48881/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"login":"owner","password":"<BOOTSTRAP_ADMIN_PASSWORD>"}' > .tmp/loadtest/login.json

# 2) 采样器（后台）+ 电池
bash tools/loadtest/sampler.sh 1500 &
node tools/loadtest/battery.mjs            # 全量 9 场景；或 battery.mjs login feedback 按名筛选

# 3) SSE 三档
node tools/loadtest/sse.mjs 200 20
node tools/loadtest/sse.mjs 1000 20
node tools/loadtest/sse.mjs 2000 20

# 4) 聚合对账
node tools/loadtest/analyze.mjs

# 5) 清理
docker rm -f apexnexus-perf
docker exec apexnexus-postgres psql -U apex -d apexnexus \
  -c "delete from feedbacks where page='/loadtest';"
```

> 注意事项：`battery.mjs` 依赖 `.tmp/perf/node_modules` 里的 autocannon（`npm install --no-save autocannon` 到 `.tmp/perf`）；`sse.mjs` 的每 IP 5 条配额靠 XFF 打散，要求 TRUSTED_PROXIES 覆盖压测来源；写场景会灌 feedback 行，跑完按 `page='/loadtest'` 清。

---

## 8. 与历史基线的对照

| 指标 | PERFORMANCE.md v10（2026-12-11） | 本次（2026-12-22） | 说明 |
| --- | --- | --- | --- |
| /api/tournaments RPS@50c | 25,835（L1 开） | 3,376@200c | **实锤：list handler 至今没有任何缓存调用**（只有 Cache-Control 头，每请求直打 PG），v10 的高分是当时带缓存的实验路径 |
| /api/points/standings | 31,130 | 12,128@200c | 同因（当时 50 连接 + 全缓存命中） |
| /api/health | 14,028 | 14,316 | 一致 ✅ |

health 对得上说明压测链路本身没毛病；tournaments/standings 的差距就是**缓存命中率差**——进一步佐证 §6.1「列表缓存化」是第一优先级。
# ApexNexus 安全说明（威胁模型 / 限流 / 权限矩阵 / 部署注意）

> 适用版本：v10（2026-12-11）
> 代码位置：`backend/internal/httpapi/security.go`、`backend/internal/httpapi/ratelimit.go`、
> `backend/internal/service/authz.go`、`frontend/nginx.conf`
> 行为验证：`cd backend && go test ./...`（安全头 / 限流 / 权限三类断言都在里面）
>
> **波 P33 审计补记（2026-12-23）**：v10 时点快照，正文不改。现行差异——
> ① 权限键 33 × 5 分组（见 [PERMISSIONS.md](PERMISSIONS.md) 补记）；
> ② 旧跳点板 drop-board 路由与 `AuthorizeDropPick` 已整链拔除（波 P33），落点走 `landing` 三态 +
> advisory lock；③ 注册防刷双闸（验证码 + IP 日配额）与越权测试矩阵仍在役，
> 后端测试文件现值 88 个。

> **2026-12-15 起取消签到**（维护者定的）：`POST /api/tournaments/:id/checkin` 已删除，报名在开赛前 3 小时截止，房间码只看「已确认 + 开赛前 5 分钟」。下文和签到有关的条目是当时的记录，不再适用。

---

## 1. 威胁模型

### 1.1 我们要保护的东西

| 资产 | 位置 | 泄露后果 |
| --- | --- | --- |
| 房间码（自定义比赛密码） | `tournaments.room_code` | 未签到的队伍能进比赛房，赛事作废 |
| 报名资料（QQ / 段位截图 / 赛季徽章 / 阵容） | `registrations` | 个人信息外泄；截图链接可被爬 |
| 账号凭据 | `users.password_hash`（bcrypt） | 撞库成功后账号失守 |
| JWT | 客户端 `Authorization: Bearer` | 72h 内可冒用身份 |
| 战队邀请码 | `teams.invite_code` | 陌生人可加入战队 |
| 未发布资讯 / 草稿赛事 | `news_posts.status=draft`、`tournaments.status=draft` | 未公开内容提前曝光 |
| 后台审计流水 | `audit_logs` | 管理员操作习惯暴露 |

### 1.2 对手与手段

| 对手 | 典型手段 | 本轮的拦截点 |
| --- | --- | --- |
| 匿名爬虫 / 采集站 | 高频拉列表、详情、积分榜 | 全局 IP 限流 120/min、公开列表 ETag + 304、`stale-while-revalidate=5` |
| 撞库脚本 | 对 `/api/auth/login` 刷密码 | 登录 10/min、注册 5/min；bcrypt 比对方慢 |
| 接口刷子 | 匿名灌 `/api/feedback`、`/api/analytics/track` | 分别 10/min、60/min；JSON body 1MB 上限 |
| 越权玩家 | 改别人队伍、替别人报名、看别人房间码 | 服务层 `authz.go` 守卫 + 路由层 `authRequired`/`adminOnly` |
| 观战旁路 | 先占观战席位，再报名拿房间码 | 观战 ↔ 参赛双向互斥（§4.4） |
| 内部误操作 | 普通玩家调到后台写接口 | `/api/admin/*` 双闸（中间件 + 服务层），全部写进审计 |
| 指纹扫描 | 读 `Server` 头判断 nginx/Go 版本 | 后端删 `Server`/`X-Powered-By`，nginx `server_tokens off` |

### 1.3 明确不在范围内

- **没有做**：多因素认证、登录失败账号锁定（只有 IP 限流）、JWT 主动吊销/黑名单
  （token 72h 内有效，改密码不会使旧 token 失效）、CSRF token（接口用 `Authorization`
  头而不是 Cookie 传凭据，浏览器不会自动附上）、WAF、DDoS 清洗（靠云厂商）、
  依赖漏洞扫描（`go vet` 与 `npm audit` 不在本轮）。
- **信任边界**：Postgres / Redis 只监听内网或本机端口，**不做**应用层加密与访问控制；
  对数据库有直接访问权的人视为已完全受信。
- **限流是单机内存**：多实例部署时每个实例各自计数，实际上限 = 实例数 × 表内配额。
  要精确全局限流需要换成 Redis 计数（见 §7）。

---

## 2. 安全基线（每个请求都过一遍）

实现见 `backend/internal/httpapi/security.go`，装配顺序见 `router.go` 的 `NewRouter` 注释。

### 2.1 响应头

| 头 | 值 | 说明 |
| --- | --- | --- |
| `X-Content-Type-Options` | `nosniff` | 禁止浏览器猜类型 |
| `X-Frame-Options` | `DENY` | 禁止被 iframe 嵌套（防点击劫持） |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | 跨站只带 origin，不带路径与查询串 |
| `Permissions-Policy` | 最小集合（见下） | 摄像头/麦克风/定位/支付/USB/FLoC 全部 `()` |
| `Cross-Origin-Resource-Policy` | `same-site` | 跨站不能直接 `<script>`/`<img>` 引用本 API 响应 |
| `Strict-Transport-Security` | `max-age=15552000` | **仅当请求是 https 时下发**（直连 TLS 或可信代理带 `X-Forwarded-Proto: https`） |
| `Server` / `X-Powered-By` | 删除 | 前后各删一次，nginx 侧 `proxy_hide_header` 双保险 |

`Permissions-Policy` 实际值：

```
accelerometer=(), autoplay=(self), camera=(), display-capture=(), encrypted-media=(),
fullscreen=(self), geolocation=(), gyroscope=(), magnetometer=(), microphone=(),
midi=(), payment=(), usb=(), interest-cohort=()
```

> HSTS 不带 `includeSubDomains` / `preload`：本项目可能挂在某个子域名下，
> 贸然加 `includeSubDomains` 会波及同域其它服务。要加请先确认整域都上 TLS。

### 2.2 请求 ID

- 客户端可以自带 `X-Request-ID`（8–64 位 `[A-Za-z0-9._:-]`），合法则原样回显；
  不合法（超长、换行注入、中文、太短）一律重新生成 32 位十六进制。
- 响应头一定带 `X-Request-ID`；访问日志里也带 `rid=`，用户报障时可直接定位单条请求。
- nginx 侧优先透传客户端 ID，没有则用 `$request_id` 填充。

### 2.3 访问日志脱敏

替换了 `gin.Logger()`（它会把 `path?query` 原样写日志，登录/邀请码链接一旦被采集，
等于把凭据落到磁盘）。现在的规则：

- **不记录任何请求头**，`Authorization` / `Cookie` 绝不进日志；
- 查询串里的 `token`、`access_token`、`refresh_token`、`password`、`passwd`、`pwd`、
  `secret`、`api_key`、`apikey`、`key`、`code`、`invite`、`invite_code`、`signature`、
  `sig`、`session`、`session_id` 的值统一替换成 `***`；
- 查询串整体超过 200 字符截断；畸形查询串不原文回显，只保留字节数；
- `User-Agent` 截断到 120 字符并过滤控制字符（防日志注入）；
- 每条日志格式：`[api] METHOD path?query STATUS SIZE 耗时 rid=… ip=… ua="…"`。

### 2.4 请求体上限

- 所有非 GET/HEAD 请求：**1 MB**（`maxJSONBody`）。
- `Content-Length` 超过上限直接 413（连读都不读）；chunked 上传由 `http.MaxBytesReader`
  在读取期截断，`bindJSON` 把 `*http.MaxBytesError` 翻译成 413 + 统一错误信封
  `{"error":{"code":"payload_too_large",…}}`。
- nginx 侧 `client_max_body_size 2m` 兜一层（略宽，让后端给出结构化错误）。

### 2.5 CORS

| 配置 `CORS_ORIGINS` | 行为 |
| --- | --- |
| 具体 origin（默认 `http://localhost:48773,http://127.0.0.1:48773`） | 只回显命中的 origin，并允许 `credentials`；未命中不发任何 CORS 头 |
| 空 | **默认拒绝**（旧实现是"没配置等于全放行"，已修） |
| `*` | 回显 origin 但**不带** `Access-Control-Allow-Credentials` |

硬规则：`Access-Control-Allow-Origin: *` 与 `Allow-Credentials: true` 绝不同时出现。
预检 `OPTIONS` 一律 204（未放行的 origin 也 204，但没有 CORS 头，由浏览器拦截）。

---

## 3. 限流（内存令牌桶）

实现见 `backend/internal/httpapi/ratelimit.go`。

### 3.1 规则表

| 组名 | 方法 + 路由 | 上限 | 记账键 | 备注 |
| --- | --- | --- | --- | --- |
| `global` | 所有 `/api/*`（含 404） | **120 / 分钟 / IP** | `global\|<ip>` | 任何请求先扣全局桶 |
| `auth_login` | `POST /api/auth/login` | **10 / 分钟 / IP** | `rule:auth_login\|<ip>` | 除全局桶外**再**扣一次 |
| `auth_register` | `POST /api/auth/register` | **5 / 分钟 / IP** | `rule:auth_register\|<ip>` | |
| `feedback` | `POST /api/feedback` | **10 / 分钟 / IP** | `rule:feedback\|<ip>` | 允许匿名提交 |
| `analytics_track` | `POST /api/analytics/track` | **60 / 分钟 / IP** | `rule:analytics_track\|<ip>` | 前端埋点 |

命中任一组上限即返回：

```
HTTP/1.1 429 Too Many Requests
Retry-After: 6
Content-Type: application/json

{"error":{"code":"rate_limited","message":"请求过于频繁（auth_login 上限 10 次/分钟），请 6 秒后重试"}}
```

### 3.2 令牌桶语义

- 桶容量 = 该组每分钟配额，补充速率 = 配额 / 60 每秒。**允许一个 IP 瞬时用完整分钟配额**
  （例如首屏同时打十几个接口不会互相饿死），之后按秒补齐。
- `Retry-After` = `ceil((1 - 当前令牌数) / 每秒补充速率)`，最小 1 秒。
  10/min → 6 秒；5/min → 12 秒；60/min → 1 秒。
- 判定完全在进程内：一次 map 查找 + 几次浮点运算，锁临界区只有十几行。

### 3.3 内存清理（防泄漏）

- 每个桶记录 `last`；每判定 256 次顺手扫一遍，丢弃空闲超过 **10 分钟** 的桶
  （桶在 1 分钟内必定补满，丢掉再建等价于满桶，语义不变）。
- 显式入口 `limiter.sweep()` 供测试与运维调用。
- 单机内存上界 ≈ 「活跃 IP 数 × 5 个桶 × 约 48 字节」，一万个活跃 IP 也只有几 MB。

### 3.4 开关与压测

`RATE_LIMIT_ENABLED=false` 关闭全部限流（**只用于本地压测**，否则单 IP 压测会在第一秒
打满配额）。生产环境必须留默认值 `true`。

### 3.5 客户端 IP 怎么取（决定限流是否可绕过）

`TRUSTED_PROXIES` 决定"信不信转发头"：

| 直连对端 | 取值 | 说明 |
| --- | --- | --- |
| 不在可信网段 | `RemoteAddr` | **忽略** `X-Forwarded-For` / `X-Real-IP`，防止伪造 IP 换桶 |
| 在可信网段 | `X-Forwarded-For` 右→左跳过可信跳，取第一个不可信地址 | 多级代理也成立 |
| 在可信网段但没有 XFF | `X-Real-IP` → 最后回落 `RemoteAddr` | |

默认值（`config.Load()`）：

```
TRUSTED_PROXIES=127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7
```

即「只信任本机与私网来的转发头」——正好覆盖 `docker-compose` 里 nginx → api 的拓扑；
公网直连的客户端永远只能用自己的真实地址记账。`TRUSTED_PROXIES=none` 表示一个都不信。

---

## 4. 权限矩阵

路由装配见 `backend/internal/httpapi/router.go`；规则见 `backend/internal/service/authz.go`
（纯函数，`backend/internal/service/authz_test.go` 逐格断言）。

### 4.1 角色

| 角色 | 判定处 |
| --- | --- |
| 匿名 | 无 `Authorization` |
| 玩家 `player` | `users.role = player` |
| 队长 | `teams.captain_id = 当前用户`（**不是** `team_members.role`，转让队长会同步两处） |
| 管理员 `admin` | `users.role = admin`（`service.IsAdmin`） |

### 4.2 路由级（第一道闸）

`/api/admin/*` 全部 `authRequired + adminOnly`；其它写接口全部 `authRequired`，
只有 4 条「设计上允许匿名」的写接口：

| 路由 | 保护 |
| --- | --- |
| `POST /api/auth/register` | 5/min 限流；body 1MB |
| `POST /api/auth/login` | 10/min 限流 |
| `POST /api/feedback` | `authOptional` + 10/min |
| `POST /api/analytics/track` | `authOptional` + 60/min |

这条口径被 `TestEveryWriteRouteRequiresLogin` 锁死：路由表里任何新的写方法，
如果既不在上面的白名单里、又没挂 `authRequired`，测试直接失败。

### 4.3 业务规则（第二道闸）

| 操作 | 接口 | 匿名 | 玩家（非队长） | 队长 | 管理员 |
| --- | --- | --- | --- | --- | --- |
| 建队 | `POST /api/teams` | ❌ 401 | ✅ | ✅ | ✅ |
| 用邀请码入队 | `POST /api/teams/join` | ❌ 401 | ✅ | ✅ | ✅ |
| 改队内角色 / 转让队长 | `PATCH /api/teams/:id/members/:userId` | ❌ 401 | ❌ 403 | ✅ | ❌ 403（也须是队长） |
| 移除队员 | `DELETE /api/teams/:id/members/:userId` | ❌ 401 | 仅自己退队 | ✅ 任何人 | ❌ 403 |
| 提交报名 | `POST /api/tournaments/:id/register` | ❌ 401 | ❌ 403 | ✅ | ❌ 403（管理员不是队长） |
| 退赛 | `POST /api/tournaments/:id/withdraw` | ❌ 401 | ❌ 403 | ✅ | ❌ 403 |
| 签到 | `POST /api/tournaments/:id/checkin` | ❌ 401 | ❌ 403 | ✅（需 confirmed + 窗口内） | ❌ 403 |
| 取房间码 | `GET /api/tournaments/:id/room-code` | ❌ 401 | 需 confirmed + 已签到 + 已解锁 | 同左 | ✅ 直通（裁判排障） |
| 选点 | `POST /api/tournaments/:id/landing/pick` | ❌ 401 | ❌ 403（队员不可代选） | ✅（须轮到本队） | ❌ 403 |
| 重新抽落点 | `POST /api/tournaments/:id/landing/reset` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ + 审计 |
| 申请观战 | `POST /api/tournaments/:id/spectate` | ❌ 401 | ✅（未参赛、名额未满） | ✅ | ✅ |
| 撤回观战 | `DELETE /api/tournaments/:id/spectate` | ❌ 401 | 仅自己 | 同左 | 同左 |
| 查观战名单 | `GET /api/admin/tournaments/:id/spectators` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ |
| 发大厅帖 | `POST /api/hall` | ❌ 401 | ✅（挂战队须是队内成员） | ✅ | ✅（可挂任意战队） |
| 删大厅帖 | `DELETE /api/hall/:id` | ❌ 401 | 仅自己的 | 仅自己的 | ✅ + 审计 |
| 评论 / 点赞 | `POST /api/hall/:id/comments`、`/like` | ❌ 401 | ✅ | ✅ | ✅ |
| 改用户角色 | `PATCH /api/admin/users/:id` | ❌ 401 | ❌ 403 | ❌ 403 | ✅（不能给自己降级） |
| 建 / 改赛、建单局、录成绩、删单局 | `/api/admin/tournaments*`、`/api/admin/matches*` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ + 审计 |
| 读后台列表 | `/api/admin/{stats,users,teams,registrations,audit,analytics,news,feedback}` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ |
| 通知（读/已读） | `/api/notifications*` | ❌ 401 | 仅自己 | 仅自己 | 仅自己 |

### 4.4 观战 ↔ 参赛互斥（双向）

| 方向 | 检查点 | 结果 |
| --- | --- | --- |
| 先观战，后报名 | `RegisterForTournamentWithDetails` 报名前查「本队成员里已 approved 的观战申请」 | 有则 **409**：`队伍成员已通过本场观战申请，请先撤回观战再报名` |
| 先报名，后观战 | `ApplyForSpectator` 在赛事行锁内查「当前用户是否在已报名队伍里」 | 有则 **409**：`你已报名参赛，无需再申请观战` |

两个方向都在事务内（观战侧用 `SELECT … FOR UPDATE` 锁赛事行），避免并发窗口。

### 4.5 房间码三道锁

`GET /api/tournaments/:id/room-code` 只有在同时满足下面三条时才返回码：

1. 报名状态 `confirmed`（候补 / 待审 / 取消都不行）；
2. `is_checked_in = true`（**本轮补上的关键一环**：以前只校验 confirmed，
   报名了但没签到的队伍也能拿到房间码）；
3. 赛事已到解锁时间（`ongoing` / `finished`，或 `checkin` 且距开赛 ≤ 5 分钟）。

任何一条不满足都返回 403 + 明确原因，不会返回空字符串当成功。
`RoomCodeUnlocked` 字段单独告诉前端"到没到解锁时间"，与"有没有资格"分开表达。

---

## 5. 本轮修复的问题

| # | 问题 | 位置 | 影响 | 修法 |
| --- | --- | --- | --- | --- |
| 1 | `ResetDropBoard` 只校验"已登录"，没有校验管理员 | `service/drop.go` | 任何登录用户都能清空全场选点、改地图 | 加 `AuthorizeTournamentAdmin`；路由挂到 `/api/admin` 下 |
| 2 | 跳点板三个 handler 存在但**从未注册路由** | `httpapi/router.go` | 功能不可达；一旦有人"顺手"注册，上面那条越权就立刻上线 | 按公开读 / 队长写 / 管理员重置三种权限注册 |
| 3 | 房间码只校验 `confirmed`，不校验签到 | `service/tournament.go` | 报名了但没签到的队伍也能拿到房间码 | 抽出 `AuthorizeRoomCode`（confirmed + checked_in + unlocked） |
| 4 | 签到只校验 `status=checkin`，不校验 `checkinOpensAt` | `service/tournament.go` | 管理员提前切状态，选手就能提前签到，候补递补时序错乱 | 抽出 `AuthorizeCheckinWindow`，补窗口起点判断 |
| 5 | 观战 ↔ 参赛互斥只有单向（先观战后能报名） | `service/tournament.go`、`service/spectator.go` | 同一人既能观战又能参赛拿房间码 | 双向互斥，两个方向都加纯函数守卫 + 测试 |
| 6 | CORS 在 `CORS_ORIGINS` 为空时"全放行 + 允许凭据" | `httpapi/middleware.go` → `security.go` | 配置漏写就等于任意站点带 Cookie 读接口 | 空配置 = 默认拒绝；`*` 与 credentials 互斥 |
| 7 | 用 `gin.Logger()` 记录原始查询串 | `httpapi/router.go` | `?token=` / `?code=` 原样落盘 | 换成脱敏访问日志 |
| 8 | 无请求体上限 | 全局 | 单请求可以打 100MB 内存 | JSON 1MB + 413 |
| 9 | `GET /api/invite-codes/:code` 读的是 `?code=` | `httpapi/team_handlers.go` | 路径参数被忽略，按路径调永远 400 | 改读 `c.Param("code")`，兼容旧 `?code=` |
| 10 | `RemoveTeamMember` 允许非本队成员走到后续分支 | `service/team.go` | 错误码不精确（404 而非 403），容易被当成"资源探测" | 先判 `isTeamMember(actor)` |
| 11 | `Server` / `X-Powered-By` 未处理 | 后端 + nginx | 暴露 nginx/Go 版本 | 后端删头 + `server_tokens off` + `proxy_hide_header` |

---

## 6. 部署注意

### 6.1 TLS / HSTS

- **HSTS 只在 https 请求上下发**（`r.TLS != nil` 或可信代理带 `X-Forwarded-Proto: https`）。
  明文 80 上发 HSTS 是无效的，还会在回退 http 时把浏览器锁在打不开的站点上。
- nginx 现在只监听 80。上 TLS 请按 `frontend/nginx.conf` 末尾的注释启用 443 +
  `http2 on`，并把 80 改成 301 跳转；**每个写了 `add_header` 的 location 都要补 HSTS**
  （nginx 的 `add_header` 不继承，文件头有专门说明）。
- 上 TLS 时**不要**把 `proxy_set_header X-Forwarded-Proto` 写成硬编码 `http`，
  否则后端永远认为自己在明文下，HSTS 不会下发。

### 6.2 反向代理与真实 IP

1. `docker-compose` 拓扑：浏览器 → nginx（80）→ api（8080）。
   nginx 已经传 `X-Real-IP $remote_addr` 与 `X-Forwarded-For`，后端默认信任私网对端，
   **开箱即用**，不需要额外配置。
2. 前面**再挂 CDN / SLB** 时：
   - nginx 侧放开 `set_real_ip_from <CDN 回源网段>; real_ip_header X-Forwarded-For; real_ip_recursive on;`
     并且**只填那一层的网段**；
   - 后端把 `TRUSTED_PROXIES` 收紧到 nginx 所在网段（或保留默认私网）；
   - 若 CDN 不回源到私网，务必确认 `X-Forwarded-For` 的第一跳不可被客户端伪造。
3. 直连公网且没有反向代理时：**不要**放开 `TRUSTED_PROXIES`，否则任何人都能
   用一个伪造的 `X-Forwarded-For` 换限流桶、污染审计日志。
4. 限流按 IP 记账，**NAT / 校园网 / 公司出口**后面的用户会共享一个桶。
   120/min 对正常浏览够用（首屏约 10–20 个请求），但几十人同出口时会互相挤。
   这种情况下优先考虑按 nginx 的 `$binary_remote_addr` 在网关层再放一档更宽的限流，
   而不是直接关掉后端限流。

### 6.3 CORS

- 生产 `CORS_ORIGINS` 必须是**精确 origin**（含 scheme 与端口），不要写 `*`。
- 前后端同源部署（nginx 同时提供静态资源与 `/api` 反代）时，浏览器根本不会发
  `Origin` 预检，`CORS_ORIGINS` 留空也可以；此时"默认拒绝"不影响功能。
- 改了 `CORS_ORIGINS` 需要重启 API 进程（配置只在启动时读一次）。

### 6.4 凭据与环境变量

| 变量 | 生产要求 |
| --- | --- |
| `JWT_SECRET` | **必须换掉**默认值 `change-me-in-production-apexnexus`；建议 32 字节以上随机串 |
| `DATABASE_URL` / `REDIS_URL` | 不要暴露到公网；compose 里已绑到宿主高位端口，公网部署请去掉 `ports` 或加防火墙 |
| `SEED_DEMO` | 生产设 `false`，否则会写入演示管理员（`referee` / `apexnexus2026`） |
| `RATE_LIMIT_ENABLED` | 生产保持 `true` |
| `TRUSTED_PROXIES` | 见 §6.2 |
| `CACHE_L1_TTL_MS` | 默认 200ms；调大只影响"跨实例可见性延迟"，不影响正确性 |

### 6.5 公开列表的 ETag / 缓存

- 只有**与登录态无关**的公开列表走 `respondPublicJSON`（赛事列表 / 报名名单 /
  单赛事积分榜 / 积分中心 / 资讯 / 求组队 / 战队名册）。
- 这些响应里的敏感字段本来就是空值：公开报名名单的 `contactQq`、`lastRankScreenshotUrl`、
  `seasonBadges`、`roster` 恒为空；战队名册不含 `inviteCode`。
- **新增接口时注意**：任何带 `myRegistration` / `liked` / 个人资料的响应**禁止**
  使用 `respondPublicJSON`，否则会被中间缓存串给别的用户。
- nginx 侧用 `map $uri` 给这几个路径放行 `stale-while-revalidate=5`，其余 `/api`
  仍是 `Cache-Control: no-store`（`proxy_hide_header Cache-Control` 后重写，避免双值）。
- 写操作后最多 5 秒内其他访客可能看到旧列表（SWR 窗口），写入方自己看到的是直查结果。

### 6.6 日志与隐私

- 访问日志**不含**请求头与 body，查询串已脱敏；`ip=` 是个人信息，按当地要求限定保留期。
- 审计日志（`audit_logs`）记录管理员操作，不做脱敏，不要外发。
- 崩溃日志（`gin.Recovery`）会打印请求方法、路径与堆栈，不含 body / header。

---

## 7. 已知限制与后续

1. **限流是单机内存**：多实例要全局精确限流得换 Redis（`INCR` + `EXPIRE` 或 Lua），
   代价是每个请求多一次 Redis 往返。
2. **没有账号级锁定**：撞库只受 IP 限流约束，分布式 IP 仍然可以慢速试密码；
   下一步可加"同账号连续失败 N 次锁 15 分钟"。
3. **JWT 无法吊销**：`TokenTTL = 72h`，改密码 / 封号都不会让旧 token 立刻失效。
   要支持吊销需要引入版本号 claim 或黑名单。
4. **管理员可直读房间码**：这是设计的排障通道（`RoomCode` 对 admin 直通），
   但意味着拿到 admin 就等于拿到所有房间码；回收 admin 权限要及时。
5. **`X-Forwarded-For` 的可信度完全取决于 `TRUSTED_PROXIES` 配置**，
   配错（把 `0.0.0.0/0` 填进去）等于限流失效。
6. **`/api/hall` 允许关联战队发帖**，管理员可以为任意战队发帖（用于官方公告），
   这条口径在 `CreateHallPost` 里显式分支，后续如果收紧要做迁移。
7. **防爬只有"轻量"一层**：ETag + SWR + 全局限流。够挡住普通采集脚本，
   挡不住分布式低频爬虫；要更强需要登录墙、签名 URL 或 `robots.txt` + 法律手段。

---

## 8. 怎么验证（可复跑）

```bash
# 1) 全部单测（含安全头 / 限流 / 权限矩阵断言）
cd backend && go test ./... -v -run "TestSecurity|TestRateLimit|TestAdminOnly|TestPlayer|TestOnlyCaptain|TestNoRoomCode|TestCheckinWindow|TestSpectatorAndParticipant|TestEveryWriteRoute|TestAllAdminRoutes"

# 2) 静态检查
go vet ./...

# 3) 手工看响应头（本地 API）
curl -sD - -o /dev/null http://127.0.0.1:48880/api/health
#   期望：X-Content-Type-Options / X-Frame-Options / Referrer-Policy /
#         Permissions-Policy / Cross-Origin-Resource-Policy / X-Request-ID，
#         且**没有** Server；http 下也**没有** Strict-Transport-Security

# 4) 手工触发限流（13 次登录尝试，第 11 次开始 429）
for i in $(seq 1 13); do
  curl -s -o /dev/null -w "%{http_code} " -X POST http://127.0.0.1:48880/api/auth/login \
       -H 'Content-Type: application/json' -d '{"login":"x","password":"y"}'
done; echo

# 5) ETag / 304
ETAG=$(curl -sD - -o /dev/null http://127.0.0.1:48880/api/tournaments | grep -i '^etag:' | tr -d '\r' | cut -d' ' -f2-)
curl -s -o /dev/null -w "%{http_code}\n" -H "If-None-Match: $ETAG" http://127.0.0.1:48880/api/tournaments
#   期望：304
```

测试覆盖对照表：

| 断言 | 测试 |
| --- | --- |
| 安全头齐全、HSTS 只在 https | `TestSecurityHeadersBaseline`、`TestSecurityHeadersHSTSOnlyOnHTTPS` |
| 隐藏 `Server` | `TestHideServerHeader` |
| 请求 ID 回显与非法 ID 重新生成 | `TestRequestIDAcceptedAndGenerated` |
| 日志脱敏且不含 Authorization | `TestAccessLogRedactsSecretsAndNeverLogsAuthHeader` |
| CORS 只放行配置 origin、`*` 不带凭据 | `TestCORSOnlyConfiguredOrigins` |
| body 1MB → 413 | `TestBodyLimitReturns413` |
| 全局 120/min、路由 10/5/10/60 | `TestRateLimitGlobalPerMinute`、`TestRateLimitRouteRules` |
| 按 IP 隔离、过期桶清理、开关 | `TestRateLimitIsolatesPerIP`、`TestRateLimitSweepsIdleBuckets`、`TestRateLimitCanBeDisabled` |
| player 不能访问 admin | `TestAdminOnlyRejectsPlayer`、`TestAllAdminRoutesRequireLogin` |
| 每个写接口都要登录 | `TestEveryWriteRouteRequiresLogin` |
| 不能改他人队伍 | `TestPlayerCannotModifyOthersTeam` |
| 非队长不能报名 / 选点 | `TestOnlyCaptainCanRegister`、`TestOnlyCaptainCanPickPOI` |
| 未签到不能拿房间码 | `TestNoRoomCodeBeforeCheckin` |
| 观战参赛互斥（双向） | `TestSpectatorAndParticipantMutuallyExclusive` |
| 签到时间窗 | `TestCheckinWindowAndIdentity` |
| 公开列表 ETag / SWR | `TestPublicJSONETag`、`TestETagMatches`、`TestPublicListRoutesEmitETag` |

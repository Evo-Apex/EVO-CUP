# ApexNexus 权限与越权审计（角色 × 能力矩阵 + 实测）

> 本文件是**只读审计报告**：不修改任何业务代码。凡认定为实现缺陷的，统一编号为 `BUG-xx` 并标注「交 lead 定夺」。
> 审计时间：2026-12-11 06:47 – 07:35 (+08:00)　审计人：agent-42（ApexNexus QA）
> 被测环境：`apexnexus-api` / `apexnexus-web` Docker 容器（API `http://127.0.0.1:48880`，Web `http://127.0.0.1:48773`）
> **2026-12-15 起取消签到**（维护者定的）：`POST /api/tournaments/:id/checkin` 已删除，报名在开赛前 3 小时截止，房间码只看「已确认 + 开赛前 5 分钟」。下文和签到有关的条目是当时的记录，不再适用。
>
> 证据脚本与原始结果：`.tmp/perm42/`（`api-matrix.mjs` / `api-matrix2.mjs` / `browser*.mjs` / `results*.json` / `shots/*.png`，均为 `.gitignore` 内的临时产物）
>
> **波 P33 审计补记（2026-12-23）**：本报告是 v12 时点的只读快照，正文不改。现行差异——
> ① 权限键现值 **33 个 × 5 分组**（备份 / 审计 / 社区治理 / 运营 / 站点），v29 起细分键
> （applications.review、registrations.manage、users.password、tournaments.create/update/delete、
> teams.members、news.publish、feedback.read、appeals.read/review、roles.manage 等）已全量入册；
> ② 正文 `drop.reset` 审计动作与 drop-board 越权条目所指的旧跳点板，代码链已在波 P33 整链拔除
> （表保留），`landing` 三态是唯一在役落点入口；
> ③ 签到取消后的房间码校验 = 成员身份 + CONFIRMED + 时间窗三重。

---

## 0. 结论（先看这五条）

1. **服务端鉴权整体是硬的**：11 个 `/api/admin/*` 只读端点 + 8 类写操作，匿名一律 `401`、player/队长/队员一律 `403`，只有 `role=admin` 通过；角色判定来自数据库实时查询，JWT 里的 `role` claim 改了也没用（实测 `403`）。
2. **队伍级权限（队长 / 队员）也守住了**：改他人队内角色、踢人、报名、签到、退赛、发入队邀请，非队长全部 `403`，实测 12 个用例零穿透。
3. **但边界上有 6 个真问题**：3 个是接口契约缺陷（slug 404、邀请码查询 400、跳点板路由未挂载），1 个是数据完整性漏洞（同一人可同时加入多支战队），1 个是隐私口径不一致（邀请码对全体队员可见），1 个是上线前必须关掉的演示凭据（登录页明文 demo 账号 + 默认 JWT 密钥可伪造管理员 token）。
4. **体验层的"越权感"来自前端不做队长判定**：非队长能打开报名表单、点"退出报名"确认框，走完流程才在最后一步吃 `403`。权限没错，但白填表、白点击。
5. **"ops" 不是角色**：代码里只有 `player` / `admin` 两个用户角色，`ops` 只是种子数据里一个被赋予 `admin` 的测试账号。也就是说当前"运营"和"超级管理员"权限完全等价，没有任何降权。

---

## 1. 被测环境与方法

| 项目 | 值 |
| --- | --- |
| 仓库 HEAD | `f390386`（2026-12-11 05:37 +08） |
| 运行镜像 | api/web 镜像构建于 2026-12-11 05:35–05:36 +08，落后 HEAD 最后两个 `theme`/`docs` 提交（仅配色与截图）。**注意时差**：07:00 之后工作区出现了并行改动（`security.go` / `ratelimit.go` / 字号上调 / `middleware.go` 拆分），本报告的实测与源码行号均以 **HEAD `f390386` + 运行镜像** 为准 |
| API | Gin，`http://127.0.0.1:48880/api`（web 侧 `/api` 反向代理同源可用） |
| 数据 | PostgreSQL 16（`localhost:48532`）+ Redis（候补队列），`SEED_DEMO=true` 全量演示数据 |
| API 测试工具 | Node 24 内置 `fetch`（零依赖，不装包） |
| 前端测试工具 | headless **Edge 158** + 原生 CDP（`WebSocket` 直连，零依赖）。登录态通过 `localStorage['apexnexus.auth']` 注入，与线上真实读取路径一致 |
| 覆盖量 | API 138 个用例（`results.json` 113 + `results-2.json` 25）；浏览器 37 个场景（`browser-results*.json`） |

### 1.1 测试身份

| 身份 | 账号 | 用户角色 | 队内角色 |
| --- | --- | --- | --- |
| 匿名 | — | — | — |
| player（无战队） | `solo_runner` | player | — |
| 队员（非队长） | `bangalore_ace`（Neon Wraiths）/ `night_glide`（Night Owls）/ `wraith_veil`（Wraithline） | player | member |
| 队长 | `wraith_king`（Neon Wraiths，3 人满编） | player | captain |
| admin | `referee` | admin | — |
| ops | `ops`（种子账号） | **admin** | — |

统一密码 `apexnexus2026`（种子数据设定，见 `backend/internal/service/seed.go:27`）。

---

## 2. 角色模型：只有两级用户角色 + 三级队内角色

```text
用户角色 model.Role        player | admin            ← 全站唯一的两级闸门 adminOnly()
队内角色 model.MemberRole  captain | member | sub    ← 只影响"队伍内"操作，不是用户角色
```

* 唯一的服务端角色闸门是 `httpapi/middleware.go:adminOnly()`：`user == nil || user.Role != admin → 403`。
* 身份解析 `service.Authenticate`（`service/auth.go:135`）**每次请求都按 `claims.UserID` 回库取用户**，所以 JWT 里的 `role` 只作记录、不作授权（实测见 §6-B）。
* 队伍内权限在 service 层用 `isTeamCaptain(team, userID)` 逐个方法校验（报名 `tournament.go:731`、签到 `:1020`、退赛 `:974`、改角色 `team.go:288`、踢人 `team.go:355`、发邀请 `lft.go:169`）。
* **没有 ops / 运营 / 裁判等细分角色**，也没有按资源分域的权限（例如"只能看不能改"的只读管理员）。`seed_extra.go:204-223` 把 `ops`、`ops2` 建成 `Role: model.RoleAdmin`，因此它们与 `referee` 完全同权。

> 结论：任何"给运营一个只读后台"的需求，当前架构做不到，必须新增角色枚举 + 分级中间件。**这是需求层面的缺口，不是 bug。**

---

## 3. 角色 × 能力矩阵（实测）

图例：`✅` 允许（实测通过的期望值）｜`⛔` 拒绝（实测状态码）｜`—` 不适用

### 3.1 站点级能力

| 能力 / 端点 | 匿名 | player | 队员(非队长) | 队长 | admin（含 ops） |
| --- | --- | --- | --- | --- | --- |
| 浏览赛事/积分/资讯/大厅（GET） | ✅ 200 | ✅ | ✅ | ✅ | ✅ |
| 注册 / 登录 | ✅ 201/200 | — | — | — | — |
| 提交反馈、埋点上报（匿名允许） | ✅ 201 | ✅ | ✅ | ✅ | ✅ |
| 发大厅帖 / 点赞 / 评论 | ⛔ 401 | ✅ | ✅ | ✅ | ✅ |
| 删除他人大厅帖 | ⛔ 401 | ⛔ 403（仅作者或管理员） | ⛔ 403 | ⛔ 403 | ✅ |
| 查看自己的报名/观战/通知（`/me/*`） | ⛔ 401 | ✅ 200 | ✅ | ✅ | ✅ |
| `/api/admin/*` 全部（读 + 写） | ⛔ **401** | ⛔ **403** | ⛔ **403** | ⛔ **403** | ✅ **200** |

`/api/admin/*` 全量实测（11 个只读端点 × 6 身份 = 66 次 + 14 次写操作 = 80 次请求）结果见 §4.1，零例外：匿名 `401 unauthorized: 请先登录`，三个非管理员身份 `403 forbidden: 仅管理员可执行此操作`。

### 3.2 队伍内能力（真人多队场景）

| 能力 / 端点 | 匿名 | 陌生玩家 | 他队队员 | 本队队员 | 本队队长 |
| --- | --- | --- | --- | --- | --- |
| 看队伍公开信息 | ✅ 200（无邀请码） | ✅ | ✅ | ✅ | ✅ |
| 读邀请码 | ⛔ 未返回 | ⛔ 未返回 | ⛔ 未返回 | ⚠️ **仍返回**（见 BUG-04） | ✅ |
| `PATCH /teams/:id/members/:userId` 改队内角色 | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✅（含队长转让） |
| `DELETE /teams/:id/members/:userId` 踢人 | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✅ |
| 自行退队 | ⛔ 401 | — | — | ✅ | ✅（需先转让或全员离队） |
| `POST /lft/invites` 发入队邀请 | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✅ |

### 3.3 赛事能力

| 能力 / 端点 | 匿名 | 无队玩家 | 队员(非队长) | 队长 | admin |
| --- | --- | --- | --- | --- | --- |
| 报名 `POST /tournaments/:id/register` | ⛔ 401 | ⛔ 403 | ⛔ **403** `仅队长可提交报名` | ✅（3 主力齐 + 资料齐全） | 受同一规则（admin 无特权） |
| 退赛 `POST /tournaments/:id/withdraw` | ⛔ 401 | ⛔ 403 | ⛔ **403** `仅队长可操作退赛` | ✅（仅报名阶段） | 无特权 |
| 签到 `POST /tournaments/:id/checkin` | ⛔ 401 | ⛔ 403 | ⛔ **403** `仅队长可执行签到` | ✅（窗口内 + 已转正） | 无特权 |
| 取房间码 `GET /tournaments/:id/room-code` | ⛔ 401 | ⛔ **403** | ⛔ 403（未签到） / ✅（已确认+已签到，队员也放行） | ✅ 已签到+已解锁 | ✅ **旁路**（无视解锁与签到） |
| 申请观战 `POST .../spectate` | ⛔ 401 | ✅ 200 自动通过 | ✅（未参赛时） | ⛔ **409** `你已报名参赛，无需再申请观战` | ✅ |
| 观战状态/房间码 `GET .../spectate` | ⛔ 401 | ✅ 仅 approved+解锁才给码 | ✅ | ✅ | ✅ |
| 建赛 / 改赛 / 录分 / 删对局 | ⛔ 401 | ⛔ 403 | ⛔ 403 | ⛔ 403 | ✅ |
| 取消资格 / 判负 / 强制退赛 | — | — | — | — | ❌ **接口不存在**（见 BUG-08） |
| 跳点板（查看 / 选点 / 重置） | — | — | — | — | ❌ **路由未挂载**（见 BUG-05） |

---

## 4. 实测明细（状态码 → 业务码 → 结论）

### 4.1 `/api/admin/*`：6 身份 × 11 只读端点 = 66 次

| 端点 | 匿名 | player | 队长 | 队员 | ops | admin |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /admin/stats` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/users` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/teams` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/tournaments` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/registrations` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/audit` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/news` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/feedback` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/analytics` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/tournament-applications` | 401 | 403 | 403 | 403 | 200 | 200 |
| `GET /admin/tournaments/:id/spectators` | 401 | 403 | 403 | 403 | 200 | 200 |

写操作（非管理员一律被拦，**没有任何一次写入被执行**）：

| 用例 | 身份 | 状态 | 业务码 |
| --- | --- | --- | --- |
| `POST /admin/tournaments` | 匿名 | 401 | `unauthorized` |
| `POST /admin/tournaments` | player | 403 | `forbidden` |
| `PATCH /admin/users/:id {role:admin}`（把自己提权） | player | 403 | `forbidden` |
| `PATCH /admin/users/:id {role:admin}` | 队长 | 403 | `forbidden` |
| `POST /admin/news` | 匿名 / player | 401 / 403 | — |
| `PATCH /admin/feedback/:id` | player | 403 | — |
| `PATCH /admin/tournament-applications/:id {status:approved}` | player | 403 | — |
| `POST /admin/matches/:id/results` | player | 403 | — |
| `DELETE /admin/matches/:id` | player | 403 | — |
| `PATCH /admin/users/:self {role:player}` | admin | 400 | `bad_request: 不能把自己降级为普通玩家`（防呆正确） |

### 4.2 战队成员越权（全部拦住）

| 用例 | 身份 | 结果 |
| --- | --- | --- |
| 改 Neon Wraiths 队员角色 | 匿名 | 401 |
| 改 Neon Wraiths 队员角色 | 陌生玩家 `solo_runner` | **403** `仅队长可调整队内角色` |
| 改 Neon Wraiths 队员角色 | 他队队员 `wraith_veil`（Wraithline member） | **403** |
| 改 Wraithline 队员角色 | Neon Wraiths 队长 `wraith_king` | **403**（队长只管自己队） |
| 改角色但传非法 role | 本队队长 | 400 `未知的队内角色`（校验先于写入） |
| 踢 Neon Wraiths 队员 | 陌生玩家 / 他队队长 | **403** `仅队长可移除其他成员` |
| 踢人 | 匿名 | 401 |
| 发入队邀请 `POST /lft/invites` | 他队队员 | **403** `仅队长可发送邀请` |
| 大厅发帖挂他人战队 `POST /hall {teamId}` | 陌生玩家 | **403** `只能为所在战队发帖` |

### 4.3 报名 / 签到 / 房码

| 用例 | 身份 | 结果 |
| --- | --- | --- |
| `POST /tournaments/:id/register` | 匿名 | 401 |
| 同上（带他队 teamId） | 队员 | **403** `仅队长可提交报名` |
| 同上（带他队 teamId） | 陌生玩家 | **403** |
| 同上（本队已报名） | 队长 | 409 `该战队已报名本赛事` |
| `POST .../checkin`（`registering` 赛事，**UUID 直连**） | 队员 / 队长 | 409 `签到通道尚未开启或已关闭`（阶段判定先于角色判定，两者都拦） |
| `POST .../checkin`（`registering` 赛事，**slug**） | 队员 / 队长 | 404 `赛事不存在`（BUG-01，还没走到角色校验） |
| `POST .../checkin`（临时切到签到阶段的赛事） | 队员 | **403** `仅队长可执行签到` |
| 同上 | 队长 | 200 `isCheckedIn:true` |
| `GET .../room-code` | 匿名 | 401 |
| 同上（已报名未签到） | 队长 | **403** `房间码仅对已确认且已签到的队伍成员可见` |
| 同上（非参赛玩家） | 玩家 | **403**（同上文案） |
| 同上（已签到 + 已解锁） | 队长 | **200** `{"roomCode":"AXN-S1-8842"}` |
| 同上（已签到 + 已解锁，**普通队员**） | 队员 `bangalore_ace` | **200** `{"roomCode":"AXN-S1-8842"}`（设计如此：门禁是"已确认+已签到"，不区分队内角色） |
| 同上（临时赛事，已签到但未到解锁点） | 队长 | **403** `房间码将在开赛前 5 分钟解锁` |
| 同上 | admin | **200**（旁路，实测无视解锁） |
| `POST .../withdraw` | 队员（本队已报名） | **403** `仅队长可操作退赛`（未产生任何数据变更） |

> 说明：为了覆盖"签到阶段 + 未解锁"两个分支，我临时建了一场 `QA 权限校验场 A42-57677`（`startsAt = now+45min`），让 Neon Wraiths 报名、切到 `checkin`、跑完签到与房码用例后置为 `cancelled`。该赛事不会出现在公开列表（列表排除 `draft/cancelled`）。

### 4.4 观战 ↔ 参赛互斥与房间码门禁

| 用例 | 身份 | 结果 |
| --- | --- | --- |
| `POST .../spectate` | 匿名 | 401 |
| `POST .../spectate`（已报名该赛事） | 队长 | **409** `你已报名参赛，无需再申请观战` |
| `POST .../spectate`（已报名该赛事，临时赛事后复测） | 队员 | **409**（同一文案，说明是按"队伍是否报名"判定，而不是按"是否队长"） |
| `POST .../spectate` | 无队玩家 | 200 `approved`（自动通过） |
| `GET .../spectate`（未解锁赛事） | 已 approved | 200 `roomCode:""` + `roomCodeMessage:"房间码将在开赛前 5 分钟解锁"` |
| `GET .../spectate`（进行中赛事） | 已 approved | 200 `roomCode:"AXN-S1-8842"`、`roomCodeUnlocked:true` |
| `GET .../spectate`（未申请） | 玩家 | 200 `status:"none"`、码空 |
| `DELETE .../spectate`（未申请过） | 队员 | 404 `尚未提交观战申请` |
| 后端房码出口 `spectatorRoomCode`（`service/spectator.go:300`） | — | 非 approved 一律空串；未解锁 / 未填码只回提示文案 |

**结论：观战与参赛互斥成立（409），观战房码严格等于 `approved && unlocked && RoomCode != ""`。**

### 4.5 前端路由与按钮（headless Edge 实测）

| 场景 | 身份 | 落地 URL | 表现 |
| --- | --- | --- | --- |
| 直接访问 `/admin` | 匿名 | **`/login`** | 登录页（`RequireAuth` 重定向，带 `state.from`） |
| 直接访问 `/admin` | player | **`/`** | 回首页，无后台残影 |
| 直接访问 `/admin` | 队长 | **`/`** | 同上 |
| 直接访问 `/admin` | ops / referee | `/admin` | 正常渲染「运营总览」 |
| `localStorage` 手改 `user.role=admin`（token 仍是 player） | player | **`/admin`** | 后台外壳整页渲染，5 个面板全部红块「仅管理员可执行此操作」+ 重试按钮；`lib/api.ts` 只对 401 做登出，403 不做全局处理（见 BUG-09） |
| `/profile` | 匿名 | **`/login`** | 登录页 |
| `/profile` | player | `/profile` | 正常渲染「个人档案」 |
| 队伍页 `/teams/:id` | 队员（非队长） | 同页 | 显示「邀请码仅队长可见」；**无**"转让队长/移出队伍"按钮 |
| 队伍页 `/teams/:id` | 队长 | 同页 | 显示邀请码 chip、角色调整、踢人入口 |
| 队伍页 `/teams/:id` | 匿名 | 同页 | 「邀请码仅队长可见」+ 加入入口 |
| 赛事详情（报名中，本队未报名） | 队员 | 同页 | **「提交报名」按钮可点** → 打开「提交报名资料」模态 → 填完 QQ/截图点提交 → toast **「仅队长可提交报名」** + 网络 403 |
| 赛事详情（本队已报名） | 队员 | 同页 | 显示「我的报名」卡 + **「退出报名」按钮** → 确认框 → 确认 → toast **「仅队长可操作退赛」** + 403 |
| 赛事详情 | 队长 | 同页 | 「我的报名」+ 退出报名（真实可用） |
| 赛事详情 | 无队玩家 | 同页 | 「你还没有加入任何战队」引导去战队中心 |
| 赛事详情 | 匿名 | 同页 | 报名通道 / 观战通道都降级为「登录 / 注册」CTA |
| 观战卡：本人队伍已参赛 | 队员 | 同页 | **整张观战卡不渲染**（`TournamentDetail.tsx:681` 以 `myRegistration` 为互斥条件） |
| 观战卡：未参赛 | 玩家 | 同页 | 「观战通道」+「申请观战」；点击 → toast「观战申请已通过」 |
| 观战卡：已通过 + 已解锁 | 玩家 | 同页 | 「已通过」徽章 + 房间码 + 「撤回观战申请」 |
| 观战卡：已通过 + 未解锁 | 玩家 | 同页 | 显示倒计时「距解锁」 |
| 未知路由 | 匿名 | 同页 | 404 页 |

### 4.6 隐私字段校验（防泄露）

| 检查 | 结果 |
| --- | --- |
| 公开报名列表 `GET /tournaments/:id/registrations`（6 行） | `contactQq` / `lastRankScreenshotUrl` / `roster` / `seasonBadges` **全空**（泄露行 = 0） |
| 公开详情 `GET /tournaments/:id`（匿名） | 无 `myRegistration` 字段 |
| 队伍详情（匿名 / 非成员） | 无 `inviteCode` |
| 队伍详情（队员） | ⚠️ 有 `inviteCode`（BUG-04） |
| `/api/admin/registrations`（含 QQ / 截图 / 阵容） | 仅 admin 可读（其余 401/403） |
| 审计日志 | 管理员操作留痕：`tournament.create` / `tournament.update` / `tournament.room_code` / `user.role` / `application.review` / `hall.delete` / `drop.reset`（实测我本轮建赛、改房码、置 cancelled 全部落库） |

---

## 5. 问题清单（不改代码，交 lead）

> 严重度口径：**P0** = 上线阻断（安全/信任）；**P1** = 功能或数据正确性缺陷；**P2** = 体验/口径不一致；**P3** = 打磨项。

### BUG-01 · P1 · 三个赛事子接口只认 UUID，传 slug 一律 404「赛事不存在」

* 端点：`POST /api/tournaments/:id/checkin`、`POST /api/tournaments/:id/withdraw`、`GET /api/tournaments/:id/room-code`
* 证据（同一身份，同一赛事，只换标识）：

```bash
# slug → 404
$ curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T_CAPTAIN" \
    http://127.0.0.1:48880/api/tournaments/apexnexus-community-cup-s1/room-code
404
# UUID → 200 + 房间码
$ curl -s -H "Authorization: Bearer $T_CAPTAIN" \
    http://127.0.0.1:48880/api/tournaments/4148eb21-71a9-4ba6-95a6-479ecb02afc8/room-code
{"data":{"roomCode":"AXN-S1-8842"}}
```

* 根因：这三处走 `s.DB.First(&t, "id = ?", tournamentID)`（`service/tournament.go:962`、`:1000`、`:1043`），而 `loadTournament`（`:521`）才支持 `id::text = ? OR slug = ?`；报名 / 详情 / 名单 / 观战都走后者。
* 影响：详情页路由参数可以是 slug（分享链接就是 slug 形态），一旦页面用路由参数直接调这三个接口就会拿到「赛事不存在」；当前前端碰巧统一用 `tournament.id`，所以线上没暴露，但契约不一致，脚本/第三方必踩。
* 建议（给 lead）：让三个方法改走 `loadTournament`；或统一规定"子资源接口只收 UUID"并写进 `docs/API.md`。

### BUG-02 · P1 · `GET /api/invite-codes/:code` 永远返回 400「请输入邀请码」

* 证据：

```bash
$ curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:48880/api/invite-codes/NW7X9Q
400
$ curl -s http://127.0.0.1:48880/api/invite-codes/x?code=NW7X9Q | head -c 80
{"data":{"id":"921ff71f-...","name":"Neon Wraiths",...
```

* 根因：`team_handlers.go:65` 读的是 `c.Query("code")`，而路由是 `/invite-codes/:code`（`router.go:55`）。
* 影响：接口形同废掉；前端没有调用（grep 无引用），但文档/第三方会踩。附带一个安全点：这个接口**无需登录**即可凭 6 位码探测战队是否存在，属于可枚举面。

### BUG-03 · P1 · 同一用户可以同时加入多支战队（跨队唯一性缺失）

* 证据（一次性账号，测完已退队，`/me/teams` 归零）：

```text
register qa42probe7127 -> 201
POST /teams/join {"code":"NW7X9Q"} -> 200 Neon Wraiths
POST /teams/join {"code":"WL3007"} -> 200 Wraithline        # ← 仍然成功
GET /me/teams -> ["Neon Wraiths","Wraithline"]
```

* 根因：`JoinTeamByCode`（`service/team.go:249`）只校验 `isTeamMember(该队)`；DB 唯一索引是 `idx_team_user` = `(team_id, user_id)`，**没有 `user_id` 单列唯一**。
* 连带影响（都在服务端逻辑里）：
  * `registrationForUser`（`tournament.go:676`）用 `team_id IN (…全部队伍…)` + `First()`（无显式排序）→ 跨队成员命中哪一支不确定；
  * `CheckIn` / `Withdraw` 用它取 `reg`，再用 `isTeamCaptain(reg.Team, …)` 判定 → 可能拿到"自己不是队长的那支队的报名"，返回 403 或作用到错误队伍；
  * 观战互斥统计（`service/spectator.go:92`）按 `team_members` join 计数，同一个人跨队会在多队命中；
  * 3 主力 / 4 人上限按"队"计，单人可以同时占多队的主力位。
* 建议（给 lead）：`team_members` 增加 `user_id` 唯一约束（或加入前先查"是否已在任一队"）；`registrationForUser` 显式按 `is_team_captain` 排序后再取。

### BUG-04 · P2 · 邀请码对**全体队员**可见，与前端文案「邀请码仅队长可见」冲突

* 证据：`GET /api/teams/921ff71f-…` 用队员 `bangalore_ace` 的 token → `data.inviteCode = "NW7X9Q"`；同请求用匿名/陌生人 → 无该字段。
* 源码：`TeamDetail` 用 `isTeamMember(...)` 决定是否带 `inviteCode`（`service/team.go:232`），注释也写"仅对队内成员可见"；但 `TeamDetail.tsx:275` 只在 `isCaptain` 时渲染，并把非队长文案写成「邀请码仅队长可见」。
* 影响：口径不一致 —— 队员"看不见"却能在网络响应里拿到码，随时可以绕过 UI 拉人入队；如果产品真意是"仅队长"，需要服务端改成 `isTeamCaptain`。
* 建议（给 lead）：先定产品口径，再决定改服务端还是改文案。

### BUG-05 · P2 · 跳点板（DROP BOARD）后端实现完整，但路由没挂载

* 证据：

```bash
$ curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:48880/api/tournaments/neon-blitz-night/drop
404   # gin 默认 404 "page not found"，不是业务错误体
$ curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "Authorization: Bearer $T_ADMIN" \
    http://127.0.0.1:48880/api/tournaments/neon-blitz-night/drop/reset -d '{"map":"worlds-edge"}'
404
```

* 根因：`httpapi/drop_handlers.go` 里 `board` / `pick` / `reset` 三个 handler 齐全，`service.ReserveDropPOI`、`DropBoard` 等业务逻辑也齐全，但 `router.go` 只留了一行注释「`// 跳点板：查看公开，选点需队长登录`」（`:81`），没有任何 `api.GET/POST(...drop...)`。前端 `grep drop` 也无调用。
* 影响：整块功能是死代码；若有人按注释接上，选点权限已在 service 里实现（队长 + 顺位校验），可以放心挂。
* 建议（给 lead）：要么挂路由 + 前端入口一起上，要么明确标注"未上线"从源码里摘掉，避免误以为可用。

### BUG-06 · P2 · 前端报名 / 签到 / 退赛不做队长判定，非队长走完全流程才吃 403

* 证据：`night_glide`（Night Owls 队员）在 `/tournaments/neon-blitz-night` 点「提交报名」→ 模态「提交报名资料」正常打开（截图 `shots/modal-member-open.png`）→ 填 `#registration-qq=1234567`、`#registration-screenshot=…` → 点模态内提交 → toast **「仅队长可提交报名」**，网络 `403`（`shots/modal-member-submit.png`）。
* 证据 2：`bangalore_ace` 点「退出报名」→ 弹「确认退出」→ 确认 → toast **「仅队长可操作退赛」**，网络 403。
* 根因：`RegistrationPanel.tsx` 的 `canRegister`（`:417`）只判 `tournament.status` + 主力数；`canCheckin`（`:146`）/「退出报名」（`:367`）也没有 `是否队长` 条件（store 里 `user` 可用，但没接进来）。
* 影响：纯体验/信任问题，权限本身没错。建议：非队长时按钮禁用 + 文案「仅队长可报名/签到/退赛」，并在队伍成员 ID 与 `teams[].captainId` 之间做一次比对。

### BUG-07 · P2 · 后台「设为管理员 / 降为玩家」一键生效，无二次确认

* 证据：`admin/pages/Users.tsx:76-81` 的 `toggleRole` 直接 `mutate`；只有"改自己"被禁用（`isSelf`）。截图 `shots/admin-users.png` 每行一个橙色按钮。
* 影响：误点即授权（虽然写审计 `user.role`，可回溯但不可撤销误操作体验）。建议加确认框 + 输入用户名二次确认。

### BUG-08 · P1（产品缺口）· 后台没有"取消资格 / 判负 / 强制退赛 / 移出报名"

* 现状：`/api/admin/registrations` 只读；`model.RegDisqualified` 状态存在、种子数据里也有 3 条 `disqualified`，但**没有任何写接口**能把报名置为 `disqualified` 或删除报名（`router.go:128-160` 全量核对）。
* 影响：违规/代打/迟到队伍只能改库处理，运营闭环缺最后一步；后台也没有"解散战队 / 踢人 / 封禁用户"。
* 建议（给 lead）：补 `PATCH /admin/registrations/:id{status}` + `DELETE`，复用现有 `RegistrationStatus` 校验与审计流水。

### BUG-09 · P2 · 403 没有全局处理，客户端守卫只信 `localStorage`

* 证据：player 的 token + 手改 `localStorage.apexnexus.auth.user.role="admin"` → `/admin` 完整渲染，5 个面板红块「仅管理员可执行此操作」（截图 `shots/admin-tampered-role.png`）。服务端全 403，**没有任何数据泄露**。
* 根因：`App.tsx:39` 的 `adminOnly` 判的是 store 里的 `user.role`；`lib/api.ts:49` 只对 401 做"清 token + 跳 /login"，403 直接抛给组件。
* 影响：观感像"后台坏了"；建议 403 时全局 toast + 回首页（或重拉 `/auth/me` 纠正角色），并把 `role` 的权威来源改为 `/auth/me`。

### BUG-10 · P0（上线前必须处理）· 登录页把演示账号与统一密码明文摊开，一键填充管理员

* 证据：`/login` 页面「演示账号 · 点击填充」列出 `referee / 裁判台·赛程与结果录入 / 管理员` 与 `wraith_king / 玩家`，下方小字「统一密码 · apexnexus2026」（截图 `shots/login-demo.png`）；源码 `pages/Auth.tsx:42-52、405-425`。
* 影响：任何访客一键拿到管理员账号，可改赛事、发资讯、改角色、看全站流量。演示环境无妨，**公开上线必须用环境变量（如 `VITE_DEMO_ACCOUNTS=off`）关掉，并改掉种子密码**。

### BUG-11 · P0（上线前必须处理）· `JWT_SECRET` 仍是仓库默认值，可离线伪造管理员 token

* 证据（本地演示环境，只读请求 `GET /admin/stats`）：

```text
A 用默认密钥 "change-me-in-production-apexnexus" 自签 {uid: referee, role: admin} → 200  ← 提权成功
B 合法 player token 把 role claim 改成 admin 并用同一密钥重签          → 403  ← 服务端以 DB 角色为准（设计正确）
C 用其它密钥签名                                                       → 401
D alg=none 空签名                                                      → 401
```

* 根因：`.env` / `.env.example` 的 `JWT_SECRET=change-me-in-production-apexnexus`，`docker-compose.yml` 还用 `${JWT_SECRET:-change-me-in-production-apexnexus}` 兜底；`Authenticate` 只验签 + 用 `uid` 回库取用户，所以"知道默认密钥 + 知道任一 admin uid"= 完整管理员权限（uid 可从公开 API 侧信道推断，如队长 ID、`createdBy`）。
* 建议（给 lead / 运维）：启动时校验 `JWT_SECRET` 长度与黑名单默认值，不满足直接拒绝启动；`.env` 不入库（当前已在 `.gitignore`，但 `.env.example` 里的默认值仍会被照抄上线）。

---

## 6. 信任边界实测（JWT 与鉴权链）

| 检查 | 结果 | 判断 |
| --- | --- | --- |
| JWT 里改 `role=admin`（player uid，合法密钥） | `403` | ✅ 服务端以 DB 为准，claim 不作授权 |
| 用错误密钥签名 | `401` | ✅ 验签生效 |
| `alg=none` | `401` | ✅ 拒绝降级算法 |
| 用默认密钥伪造 admin uid | **`200`** | ❌ 见 BUG-11（密钥强度问题，不是验签逻辑问题） |
| Token 过期 | `401 unauthorized: 登录已过期，请重新登录` | ✅ |
| 无 `Authorization` 头 | `401 请先登录` | ✅ |
| `authOptional` 遇到坏 token | 静默降级为匿名（不 500） | ✅ 合理 |

---

## 7. 复现

```bash
# 0) 取 token（PowerShell 也可用 Invoke-RestMethod）
API=http://127.0.0.1:48880/api
tok() { curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
        -d "{\"login\":\"$1\",\"password\":\"apexnexus2026\"}" | jq -r .data.token; }
T_PLAYER=$(tok solo_runner); T_CAPTAIN=$(tok wraith_king); T_ADMIN=$(tok referee); T_MEMBER=$(tok bangalore_ace)

# 1) /api/admin/* 全量（138 个用例，含浏览器场景另计）
node .tmp/perm42/api-matrix.mjs      # admin 读写 × 6 身份、战队/报名/签到/房码/观战/跳点板
node .tmp/perm42/api-matrix2.mjs     # UUID 路径、临时 checkin 赛事闭环、隐私字段（会建 1 场临时赛事并 cancelled）

# 2) 前端角色表现（headless Edge + 原生 CDP，无任何 npm 安装）
node .tmp/perm42/browser.mjs         # 32 个场景：/admin、/profile、队伍页、报名/观战按钮
node .tmp/perm42/browser2.mjs        # 5 个交互流 + 冷启动性能
node .tmp/perm42/browser3.mjs        # 模态提交真实 403、字号、登录页 demo 账号

# 3) 单点 curl（示例）
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T_PLAYER" $API/admin/stats          # 403
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH -H "Authorization: Bearer $T_MEMBER" \
     -H 'Content-Type: application/json' -d '{"role":"sub"}' \
     $API/teams/921ff71f-e0dc-4387-9f0c-98da50f94e3c/members/1d867707-5510-4ec2-814e-6539465b6c31      # 403
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T_CAPTAIN" \
     $API/tournaments/apexnexus-community-cup-s1/room-code                                              # 404（BUG-01）
```

原始结果：`.tmp/perm42/results.json`（113 条）、`results-2.json`（25 条）、`browser-results.json`（32 场景）、`browser-results-2.json`、`browser-results-3.json`、`font-stats.json`、`mobile.json`。

状态码分布（API 138 次）：`200×42`、`201×2`、`400×3`、`401×18`、`403×56`、`404×14`、`409×3`。
其中 `404` 的 14 次可拆成三类：6 次是"用 slug 打 `checkin`/`room-code`/`withdraw`"（BUG-01 复现）、3 次是跳点板路由未挂载（BUG-05）、其余 5 次是"资源不存在"的正常语义（撤销未申请的观战、删不存在的帖子/邀请、点不存在的对局）。

---

## 8. 测试产生的数据副作用与清理

| 副作用 | 数量 | 状态 / 处理 |
| --- | --- | --- |
| 临时赛事 `QA 权限校验场 A42-57677`（slug `qa-a42-57677-3807`） | 1 | 已 `PATCH status=cancelled`（公开列表不展示），房码已清空；审计日志有 create/update/room_code 三条 |
| 该赛事上 Neon Wraiths 的报名（含本次签到） | 1 | **未删除**（无接口），随赛事一起 cancelled；如需清理：`DELETE FROM registrations WHERE tournament_id='27959b2e-6c8c-4185-96ba-2e64e410b3b2';` |
| 一次性账号 `qa42probe7127`（多队验证用） | 1 | 已退出全部战队；账号本身保留（无删号接口），如需清理：`DELETE FROM users WHERE username LIKE 'qa42probe%';` |
| 观战申请（support_main@neon、solo_runner@cup、blue_hour@canyon） | 3 | **已全部 `DELETE` 撤回**，观战人数回到 0（cup 的 1 人为审计前既有数据） |
| `blue_hour` 在 canyon 的观战申请（浏览器交互流） | 1 | 已撤回 |
| 管理员 `PATCH /admin/users/:ops {role:admin}`（幂等 no-op） | 1 | 无实际变更，写入 1 条 `user.role` 审计 |
| `PATCH /me {bio:"权限实测"}`（solo_runner） | 1 | 该账号 bio 被改写，无业务影响；如需还原：`UPDATE users SET bio='' WHERE username='solo_runner';` |

---

## 9. 未覆盖 / 建议补测

1. **并发越权**：两名队长同时抢最后 1 个名额、同时签到、同时按候补顺序递补（`lobby` 有行锁与 Redis 原子扣减，逻辑存在，但本轮未压并发）。
2. **100 人观战上限**：未跑到容量边界。
3. **SSE 通道越权**：`GET /tournaments/:id/stream` 公开，推送内容是"公开视图 + 公开积分榜"（代码已确认不含 QQ/阵容），建议补一条回归断言，防止将来把 `myRegistration` 塞进广播。
4. **上传面**：项目无文件上传接口（截图只存 URL 字符串），所以没有附件越权面；但 `lastRankScreenshotUrl` 允许任意 `http(s)` 外链，等于把裁判浏览器暴露给外部域名（建议白名单或转存）。
5. **后台角色细分**：如产品需要"只读运营"，需要新角色 + 分级中间件（当前只有 `adminOnly` 单一闸门）。

---

## 10. v11 角色细分与本次修复（2026-12）

> 第 5 条「后台角色细分」已落地：现在是五级角色 + 一条主办人自助通道。

### 10.1 五级角色与能力边界

| 角色 | 后台 | 改用户角色 | 删用户 | 自己办赛 | 队伍实权 |
| --- | --- | --- | --- | --- | --- |
| `admin` 超级管理员 | ✅ | ✅ | ✅ | ✅ | — |
| `maintainer` 管理维护员 | ✅ | ❌ 403 | ❌ 403 | ✅ | — |
| `organizer` 主播/爱好者 | ❌ | ❌ | ❌ | ✅ 仅自己 `created_by` 的赛事 | — |
| `captain` 战队队长 | ❌ | ❌ | ❌ | ❌ | 报名/签到/选点/成员管理 |
| `player` 玩家 | ❌ | ❌ | ❌ | ❌ | 仅本人操作 |

判定集中在 `service/authz.go`（`IsStaff` / `IsSuperAdmin` / `AuthorizeTournamentAdmin` / `AuthorizeSuperAdmin`）与 `service/organizer.go`（`AuthorizeTournamentManage`）。JWT 不再携带 `role`，每次请求从数据库读最新角色 —— 降级立即生效，也不存在伪造 role claim 提权的面。

### 10.2 本次修复的三个真实缺陷

1. **邀请码入队失败（BUG-02 残留 + 前端门槛）**
   - 后端 `/api/invite-codes/:code` 已改为读路径参数；预览只返回队名/标签/简介/人数，不再带成员名单（防 6 位码枚举阵容）。
   - 前端「预览失败就不能点确认加入」的门槛去掉：预览只作提示，提交以服务端校验为准。
   - 未登录点「加入战队」不再先填码再吃 401：入口直接跳登录并带 `from`。

2. **一人多队（BUG-03）**
   - `team_members(user_id)` 增加唯一索引（迁移前先按 `joined_at` 去重保留最早一条）。
   - `JoinTeamByCode` 在事务里锁 `teams` 行重数成员，返回可读文案：「你已加入「X」，请先退出原战队再加入新队」。
   - `registrationForUser` 改为「自己是队长的那条报名优先」，避免跨队残留数据导致签到/退赛误判 403。

3. **后台只有「提权」一个按钮（BUG-07/08）**
   - 用户：`PATCH /api/admin/users/:id` 支持改用户名/邮箱/EA ID/段位/段位分/角色；`DELETE /api/admin/users/:id` 事务级清理关联数据（队籍、报名、邀请、通知、观战、大厅、反馈）。
   - 赛事：`DELETE /api/admin/tournaments/:id`，只允许 draft/registering，其它状态 409 并提示改用取消。
   - 所有写操作写审计流水（`user.update` / `user.delete` / `tournament.delete` / `organizer.*`）。

### 10.3 本地端到端验证

`docker compose` 之外新增了一条不依赖容器的手工验证路径（PostgreSQL 16 便携版 + `go run ./cmd/api`），40 项断言覆盖：注册 → 邀请码预览 → 入队 → 重复/换队拦截 → 选手卡片 → 管理员资料编辑/角色/删用户 → 维护员越权 403 → 建赛/切模式/删赛 → 办赛申请 → 组织者自助改赛与越权 403 → 删用户收尾。另有 16 项跳点板断言覆盖「按顺位选点 / 点位不可重复 / 非顺位 403 / 管理员重置」。

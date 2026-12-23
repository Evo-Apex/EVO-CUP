# EVO 规则逻辑差异与主题恢复指南 · v0.1

> 2026-12-15 · 配套《EVO版本合并与大版本品牌_v0.1.md》。那份讲**怎么合**，这份讲**合进来的是什么规则、旧规则长什么样、以后 apex / ember 主题想恢复或优化该去哪根锚点拆**。合并方向：ba25da5（EVO 版本逻辑）→ 大版本；07ff6e7（赛事级品牌）合并后移植；hero-arena.webp 保留；措辞有些地方直接跟随 EVO。
> **归档（波 P33 文档审计 · 2026-12-23）**：工作快照按原样保留——计划写于落地前，
> 落地后的真实现状以 [PROJECT_SPEC.md](../PROJECT_SPEC.md) 与 [API.md](../API.md) 为准。
>

---

## 1. 规则差异总表

| # | 规则组 | 旧逻辑（f9e3fa9 快照） | 新逻辑（ba25da5） | 主题恢复/优化路径 |
|---|---|---|---|---|
| 1 | 常用定位 | 五类传奇定位：突击 assault / 游击 skirmisher / 侦察 recon / 控制 controller / 支援 support | 一号位 slot1 / 二号位 slot2 / 三号位 slot3 | 数据级（旧值启动时清空）；恢复见 §3 |
| 2 | 战队人数 | 主力 + 替补（MemberSub），有人数上限 | 不限人数、不分主力替补 | 数据级（sub 启动时改 member）；恢复见 §3 |
| 3 | 入队方式 | v22 申请制：POST /api/teams/:id/applications 申请 + 队长审批（取代邀请码） | 队长邀请 + 选手同意，入队申请整套删掉 | 代码级：apply handler 是整文件删除，恢复=从 f9e3fa9 捞回 |
| 4 | 签到 | T-30 自动开签到、T-5 未签到正选判负递补、T-0 锁定 | **取消签到**；T-3h 报名自动截止；状态 checkin 改义「报名已截止等开赛」 | 代码级：路由/handler 删除；恢复见 §1.4 |
| 5 | 报名阵容 | 一队最多 4 人，阵容=整队 | 报名时队长选 3～4 人上场，记 UserID | 字段级：新增列，旧行无 UserID 兼容 |
| 6 | 传奇记录 | 无 | 裁判录分可记每人每局用的传奇（MatchLegendPick） | 纯新增，无旧逻辑 |
| 7 | 雇佣兵 | 旧规则（无合同表） | 最多 3 队；每队上场≤2 算报名数；同场不给两队；邀请+同意；赛结束前不能解除 | 代码级：新文件 service/mercenary_contract.go + 迁移 0019 |
| 8 | 转会大厅选手卡 | 审核标记 + EA ID | ELO + 参赛场数 | 前端级：features/player 组件，skin 条件可切 |
| 9 | 措辞 | 「三人小队」 | 「战队」；地图名中文 | 前端级：跟随 EVO（已定）；恢复=skin 条件文案 |
| 10 | 首页 | 说明块 + 「从报名到冠军」流程 + AI 插画 hero | 瘦身；统计=注册战队/选手/已举办比赛；纯色底 | 前端级：Home.tsx 结构，skin 条件可切 |
| 11 | 赛事详情 | 信息行 + 分享按钮 | 都去掉 | 前端级：TournamentDetail，skin 条件可切 |
| 12 | 资产 | 4 张 AI 插画 + app-icon-512 + 3 covers + 5 webp 传奇图标 | 插画全删纯色底；图标换 SVG 套 | hero-arena.webp **保留**（已定）；其余随 EVO |

## 2. 逐条锚点与细节

### 2.1 定位：五类 → 三个 slot
- `model/models.go`：`PosAssault/PosSkirmisher/PosRecon/PosController/PosSupport` → `PosSlot1/PosSlot2/PosSlot3` + `Positions()` 帮助函数
- `database/db.go`：`cleanupLegacyPositions` 启动时清旧值（旧新对不上没法换算，玩家重选）；不跑 AutoMigrate 用 `migrations/0016_positions_slots.sql`
- **恢复路径**：恢复五定位 = 常量加回 + 清理函数停跑 + 前端定位选择器换选项；建议做成皮肤条件（apex/ember 五定位、evo 三 slot）需要后端规则开关，见 §4-C

### 2.2 人数：主力替补 → 不限
- `models.go`：`MemberSub` 停用，常量留着读旧数据
- `db.go`：`cleanupLegacySubs` 把 `role='sub'` 全改 `member`；`migrations/0018_no_subs.sql`
- 停用冻结面变化：`申请/码入/邀请/审批` 409 → `发邀请/发转会邀请/接受入队/报名` 409（team service + handlers 注释同步改）

### 2.3 入队：申请制 → 邀请制
- 删除：`applyTeamInput` 类型、`teamHandler.apply`、`svc.ApplyToTeam`、`POST /api/teams/:id/applications` 路由、队长审批流
- 保留：邀请（战队页/自由人发）、`RespondInvite` 接受
- 入队时 `endMercenaryContractsOnJoin`：入队即终止该选手的雇佣兵合同
- **恢复路径**：apply 系列是纯删除，从 `f9e3fa9` 对应文件捞回即可；前端 features/team/dialogs.tsx 的申请对话框同删同捞

### 2.4 签到：取消，状态改义
- 删除：`POST /tournaments/:id/checkin` 路由、`tournamentHandler.checkin`、`svc.CheckIn`、`AuthorizeCheckin`
- **状态值沿用**：`TStatusCheckin = "checkin"` 不改名（改值要动所有旧数据+前端），语义变「报名已截止、等开赛」，开赛前 3 小时定时任务切过来
- **列名沿用、含义变**：`CheckinOpensAt` → 存报名截止时间（T-3h）；`CheckinClosesAt` → 存房间码解锁时间（T-5m）；`IsCheckedIn`/`CheckedInAt` 不再读写，列留着保存旧记录
- 自动流程：T-3h 截止报名 → 正选退赛时候补递补 → T-0 锁定名单
- **恢复路径**：恢复签到 = 路由/handler/service 三件套从 f9e3fa9 捞回 + 定时任务改回 T-30/T-5 + 前端签到按钮；列都是现成的，数据不丢

### 2.5 报名阵容：3～4 人上场
- 报名行新增 `UserID string`（`gorm:"size:36"`，`json:"userId,omitempty"`）：2026-12-15 起队长从队员里选 3～4 人
- 旧报名/手填阵容没有它（那时阵容=整队），读取侧兼容空值

### 2.6 传奇记录（纯新增）
- `model/legends.go` + `service/match_legends.go` + `migrations/0017_match_legend_picks.sql`；`MatchLegendPick` 与成绩表同生同灭
- 前端：ScoreEntryPanel 录分面板加传奇选择（legends SVG 图标约 30 个 + LICENSE）

### 2.7 雇佣兵合同
- 新文件：`service/mercenary_contract.go` + `migrations/0019_mercenary_contracts.sql` + `MercenaryContract` 模型
- 规则：≤3 队 / 每队上场≤2 算报名人数 / 同场不给两队 / 队长邀请+选手同意 / 双方可解除 / 比赛结束前不能解除 / 入队即终止（2.3）

### 2.8 转会大厅选手卡
- `features/player/PlayerCardDialog.tsx` + `usePlayerCard.ts`：审核标记 + EA ID → ELO + 参赛场数

### 2.9～2.12 措辞 / 首页 / 详情 / 资产
- 措辞「战队」+ 中文地图名：全局字面量，**跟随 EVO**（已定）
- 首页瘦身 + 统计三项 + 纯色底：`pages/Home.tsx`（EVO 版结构）；hero-arena.webp 保留当分享图与兜底封面
- 赛事详情去信息行 + 分享按钮：`features/tournament/*` + TournamentDetail
- 资产：`hero-arena.webp` 保留；`app-icon-512.png`/`covers×3`/`legends webp×5` 随 EVO 删；传奇 SVG 套新增

## 3. 数据迁移清单（不可逆警告）

| 迁移 | 内容 | 可逆性 |
|---|---|---|
| 0016_positions_slots | 清旧定位值 | **不可逆**——旧值清空后玩家重选；恢复五定位只能接受旧值已丢 |
| 0017_match_legend_picks | 加传奇记录表 | 可逆（删表） |
| 0018_no_subs | sub → member | **不可逆**——改完分不出谁是替补；恢复替补制要重新指定 |
| 0019_mercenary_contracts | 加合同表 | 可逆（删表） |

启动清理（`database.Migrate`）与手工迁移做同样的事；生产不跑 AutoMigrate 就按 0016→0019 顺序手工执行。

## 4. 主题恢复/优化的三条路

- **A. 跟随 EVO（默认）**：apex/ember 的 UI 适配新规则——措辞「战队」、三 slot 定位、无签到、邀请制。零成本，已定基调。
- **B. 皮肤条件（前端级）**：`data-skin` + `usePreferencesStore().skin` 做文案/结构分支——Home.tsx 的 skin 条件 Seo、WelcomeCurtain BRANDING 是现成样板。适合措辞、首页结构、详情信息行、选手卡字段这类**展示层**差异。
- **C. 后端规则开关（长期最优）**：仿 `siteSettings` 的 evoDomains/evoLock 模式，KV 里加规则旗标（`positions: slot|five`、`checkin: on|off`、`teamJoin: invite|apply`、`subs: on|off`），后端按站点/Host 读旗标走分支。适合**数据模型级**差异（定位、签到、入队制）。evoDomains 已经是「按 Host 分行为」的现成范式，规则开关照抄即可。

## 5. SSR 裁决与 nginx 双壳方案

**裁决：不上 SSR。** 理由：

1. **evo 前缀域名已配**（siteSettings 的 evoDomains 命中 `matchHostTheme` → evo 皮肤，不需要 localStorage）→ Googlebot 无头渲染 JS 时在 evo 子域名上直接看见 EVO CUP 的 title/og/JSON-LD，Host 检测天然生效。
2. 唯一缺口：**无 JS 的抓取方**（百度蜘蛛、微信/钉钉/Slack/Discord 分享卡片）只读静态壳 → 一律 ApexNexus。
3. 补法（按成本排序）：
   - **nginx 按 Host 出双静态壳**（推荐）：构建期从 index.html 派生一份 EVO CUP 壳（title/og/twitter/JSON-LD 换品牌），nginx `map $host` 命中 evo 前缀时 serve 派生壳。零 SSR 重写，只动 nginx.conf + 构建脚本。
   - SSR/prerender 全量：重写前端渲染层，成本最高，等流量与收录规模上来再说。

实施位置：`frontend/nginx.conf` 加 `map $host $apex_shell { default index.html; ~^evo[.-] index-evo.html; }`（域名模式对齐 siteSettings 的 evoDomains 写法），`location /` 的 try_files 用 `$apex_shell`；构建脚本加一步 sed/模板派生 index-evo.html。

## 6. 恢复锚点速查

| 想恢复 | 去哪捞 |
|---|---|
| 五定位常量 + 清理 | `model/models.go` Pos* / `database/db.go` cleanupLegacyPositions / `f9e3fa9` 同文件 |
| 替补制 | `models.go` MemberSub / cleanupLegacySubs / 0018 |
| 入队申请 | `httpapi/team_handlers.go` apply / `service/team.go` ApplyToTeam / 路由表 / `features/team/dialogs.tsx` |
| 签到 | `httpapi/tournament_handlers.go` checkin / `service/tournament.go` CheckIn / `AuthorizeCheckin` / 路由 `/tournaments/:id/checkin` / 定时任务 T-30/T-5 |
| 雇佣兵旧规则 | `service/mercenary_contract.go` + 0019 整表删 |
| 首页流程块 / 详情信息行 | `f9e3fa9` 的 `pages/Home.tsx` / TournamentDetail |
| AI 插画资产 | `git checkout f9e3fa9 -- frontend/public/assets/`（hero-arena 已保留；covers×3 按需） |

---

*关联：《EVO版本合并与大版本品牌_v0.1.md》· ba25da5 提交信息 · `f9e3fa9`（分叉快照）· CG mem_1797325348973_d28501*
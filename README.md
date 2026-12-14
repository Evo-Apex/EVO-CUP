# ApexNexus · Apex 社区赛指挥中枢

> 面向《Apex 英雄》玩家的社区赛报名、三人小队集结与自动化赛事组织平台。

![ApexNexus 首页](docs/screenshots/home.png)

## 这是什么

社区赛最脏最累的活，交给系统：

- **三人小队**：6 位邀请码入队，3 主力 + 1 替补；自由人挂牌已并入组队大厅。
- **20 队原子名额**：Redis Lua 一次算完「查重 + 判容量 + 落位」，高并发抢位不超卖；第 21 队自动进候补并显示实时位次。
- **自动化赛前**：T-30 自动开签到，T-5 未签到正选判负并自动递补，T-0 锁定名单开赛。
- **房间码保险箱**：自定义房间密码只对 `CONFIRMED + CHECKED_IN` 的队伍成员可见，开赛前 5 分钟解锁。
- **ALGS 计分引擎**：12/9/7/5/4/3/3/2/2/2/1×5/0×5 + 击杀分 + 四级同分顺位 + 赛点制夺冠冻结。
- **SSE 实时跳分**：裁判录分后所有前端积分榜免刷新更新。
- **作战日历**：月视图展示签到开启 / 签到截止 / 开赛 / 每局时间，登录后叠加“我的签到提醒”，支持导出 `.ics` 到系统日历。
- **赛事积分中心**：按精英 / 挑战 / 新秀组别汇总赛季积分、战队排名与选手数据，支持 URL 深链。
- **作战资讯**：裁判组发布的赛事预告、版本说明与社区规则，支持置顶与标签筛选。
- **管理后台**：`/admin` React 路由 + 独立懒加载 chunk，包含数据看板、资讯 CRUD、赛事/组别/房间码管理、录分、用户角色、战队与审计日志。
- **三套皮肤 × 明暗双模式**：霓虹突击 / 余烬缎带 / EVO 三平面，浏览器本地记忆。
- **8 种语言**：简体中文（默认）、English、日本語、한국어、Español、Português、Français、Deutsch。
- **分享与 SEO**：赛事 / 战队 / 招募 / 资讯一键分享，Web Share + 复制链接；每页 title/OG/canonical/JSON-LD、robots、sitemap。
- **系统化体验**：跟随系统明暗（手动切换后记住选择）、EVO 风格欢迎幕布、⌘K 命令面板、路由骨架屏、三皮肤独立首页/页脚布局。
- **报名资料**：昵称、QQ、上赛季段位截图、全赛季徽章、EA ID 与阵容快照，公开列表不泄露联系方式。
- **通知与审计**：报名/递补/判负/对局结算站内通知；管理操作审计日志（资讯、赛事、房间码、角色）。
- **ALGS 主皮肤**：参考 ALGS 官网的左侧栏 + 顶部赛程条 + Teko 大字号 + 黑白红转播气质，官方舞台/传奇素材。
- **主题分发**：默认域名走主皮肤，`/evo` 与 `/ember` 入口强制对应皮肤并持久化，适合多品牌分发。
- **组队大厅**：招募 / 求组 / 素材分享，点赞、评论、筛选与外链集锦。
- **Apex 工具箱**：画质配置生成、启动项、带真实武器图标的数据库、封禁追踪、地图与服务器参考。
- **反馈中心**：Bug / 功能建议 / 体验问题，后台分诊与状态流转。
- **站点分析**：PV/UV、会话、Top 页面与来源、反馈队列，后台独立看板。
- **参赛 / 观战分流**：观战申请自动通过，开赛解锁后同步房间号；参赛队伍成员不再展示观战入口。
- **开源式仪表盘**：KPI 导轨、平滑面积图、系统健康、今日待办、Top 赛事、反馈队列与快捷操作。
- **六套有色主题**：Apex 改为 ALGS 红橙黑撞色（亮色用暖沙底而非纯白），Ember / EVO 保留咖啡、羊皮纸、海军蓝、冷纸。
- **字体**：全站切换为 **阿里巴巴普惠体 3.0**（免费商用，本地 WOFF2 子集），见 `docs/FONTS.md`。
- **设计库**：`design/ALGS_DESIGN` 与 `design/EVO_DESIGN` 固化两套主题规范，附 tokens.css 与组件样例。
- **社区办赛**：用户在赛事页提交办赛申请，管理员审核通过后自动生成 draft 赛事。
- **性能与素材**：全站内容图 WebP、nginx keepalive/gzip_static/immutable、Vite 分包、React Query 缓存与 Redis 热点读缓存；积分榜吞吐 **16.4×**、赛事详情约 9.6×。详见 `docs/PERFORMANCE.md`。
- **自动化**：`npm run test:e2e` 冒烟测试、`npm run perf:load` / `perf:vitals`、GitHub Actions CI。
- **安全与权限**：安全响应头、IP 限流（登录 10/min / 注册 5/min）、1MB body 上限、ETag/304、角色权限矩阵与越权测试；见 `docs/SECURITY.md`、`docs/PERMISSIONS.md`。
- **体验复盘**：普通用户 / 管理员双视角评审与改进清单见 `docs/PRODUCT_REVIEW.md`。
- **测试数据**：20 支战队 / 65 名用户 / 3 个管理员账号，24 小时可复现演示。
- **战绩海报**：一键生成 1080×1350 竖版海报，含排名、总分、击杀与二维码。

完整立项与技术规格：[`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md) · API 契约：[`docs/API.md`](docs/API.md)

## 技术栈

| 前端 | 后端 | 基础设施 |
| --- | --- | --- |
| React 19 · TypeScript · Vite 6 · Tailwind CSS 4 | Go 1.25 · Gin · GORM | PostgreSQL 16（JSONB） |
| TanStack Query · Zustand · RHF + Zod | JWT · bcrypt · SSE Hub · 状态机 ticker | Redis 7（Lua 原子名额） |
| i18next · motion · html-to-image · qrcode.react | 日历聚合 / iCalendar / 积分聚合 | Docker Compose |

## 快速开始

### 一键全栈（推荐）

```bash
cp .env.example .env
docker compose up -d --build
```

- Web：<http://localhost:48773>
- 管理后台：<http://localhost:48773/admin>
- API：<http://localhost:48880/api/health>

### 本地开发

```bash
# 1. 基础设施（冷门高位端口，避免冲突）
docker compose up -d postgres redis      # 48532 / 48379

# 2. 后端
cd backend
go run ./cmd/api                          # :48880

# 3. 前端
cd frontend
npm install
npm run dev                               # :48773，/api 代理到 48880
```

首次启动且数据库为空时会写入演示数据（`SEED_DEMO=true`）。

### 站内聊天

三频道（世界 / 战队 / 赛事）+ SSE 实时推送；发送前经过归一化词表过滤（辱骂 / 政治敏感 / 色情 / 广告），
命中即拦截并留档到后台「聊天治理」。规则与后台能力见 [docs/CHAT.md](docs/CHAT.md)。

### 注册防刷

注册需要图形验证码（`GET /api/auth/captcha`，一次性、5 分钟有效），并按 IP 记日配额：

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `SIGNUP_DAILY_LIMIT` | `5` | 同一 IP 每天最多注册几个账号；`<=0` 关闭 |
| `CAPTCHA_DEV_CODE` | 空 | **仅本地联调**：设置后任何有效验证码 id + 该固定答案可通过；生产必须留空 |

验证码实现见 `backend/internal/captcha`（服务端渲染 SVG，无第三方依赖；Redis 可用时自动切换为跨实例存储）。

### 接口端到端自检

```bash
# 本地（API 在 48880，.env 里已配 CAPTCHA_DEV_CODE=246810）
cd frontend && npm run test:api

# 容器全栈
API_BASE=http://127.0.0.1:49880/api CAPTCHA_DEV_CODE=246810 node frontend/scripts/api-e2e.mjs
```

脚本不需要 psql / 浏览器，覆盖注册验证码 → 邀请码入队 → 选手卡片 → 后台资料/角色 → 建赛与跳点选点 → 报名批量判罚/恢复 → 审计检索 → 今日待办，失败以非 0 退出；CI 的 `api-e2e` job 会起 docker compose 全栈后自动跑这一套。

### 演示账号

| 账号 | 密码 | 身份 |
| --- | --- | --- |
| `referee` | `apexnexus2026` | 管理员 / 裁判 |
| `ops` / `ops2` | `apexnexus2026` | 运营管理员 |
| `caster` | `apexnexus2026` | 主播 / 爱好者（可自己办赛） |
| `wraith_king` | `apexnexus2026` | Neon Wraiths 队长 |
| `catalyst_main` | `apexnexus2026` | Iron Protocol 队长 |
| `octane_rush` | `apexnexus2026` | Solstice Squad 队长 |

> 演示库已补齐 20 支战队 / 65 名用户，所有测试账号统一密码 `apexnexus2026`；新环境启动时由 seed 自动生成。

## 仓库结构

```text
ApexNexus/
├── backend/
│   ├── cmd/api/                 # 入口：配置、DB、Redis、路由、定时任务
│   └── internal/
│       ├── model/               # GORM 模型（users/teams/tournaments/...）
│       ├── scoring/             # ALGS 计分 / 顺位 / 赛点（纯函数 + 单测）
│       ├── lobby/               # 名额分配器：Redis Lua + 内存降级（+ 单测）
│       ├── service/             # 用例：鉴权/战队/LFT/赛事/录分/状态机/种子数据
│       ├── events/              # SSE Hub
│       ├── httpapi/             # Gin 路由、中间件、handlers
│       ├── database/            # 连接池与迁移
│       └── config/
├── frontend/
│   ├── public/assets/           # 品牌 Logo / 主视觉 / 赛事封面 / 战队徽章
│   └── src/
│       ├── admin/               # 后台壳、看板、资讯/赛事/用户/战队/设置
│       ├── pages/               # 首页/赛事/详情/日历/资讯/积分/战队/大厅/工具箱/反馈/档案/认证
│       ├── components/fx/       # Aurora / Particles / Spotlight / Tilt / CountUp / GradientText
│       ├── i18n/ + locales/     # 8 语言资源与 i18next 初始化
│       ├── features/tournament/ # 实时榜、报名面板、对局、海报、SSE hook
│       ├── features/calendar/   # 月视图、当日时间线、事件色标、ICS 导出
│       ├── features/news/       # 资讯卡片、筛选、正文渲染
│       ├── features/points/     # 组别切换、总览、战队榜、选手榜
│       ├── features/admin/      # 赛程控制、录分、建赛
│       ├── features/team/       # 阵容/对话框/共享组件
│       ├── components/ui/       # shadcn 风格基础组件
│       ├── lib/                 # API 客户端、类型、格式化
│       └── store/               # 鉴权会话 + 皮肤/语言偏好（Zustand）
├── docs/                        # 规格书、API、截图
├── docker-compose.yml
└── Makefile
```

## 端口

全部使用冷门高位端口，避免与本机其它项目冲突：

| 服务 | 端口 |
| --- | --- |
| Web（Vite / Nginx） | **48773** |
| API | **48880** |
| PostgreSQL | **48532** |
| Redis | **48379** |

可通过 `.env` 的 `API_PORT / POSTGRES_PORT / REDIS_PORT` 覆盖。

## 测试与构建

```bash
make test                 # go test ./...（计分引擎 + 名额分配器）
cd frontend && npm run build   # tsc --noEmit + vite build
```

## 设计语言

暗黑机甲 / 战术 HUD：深空底色 + 霓虹红橙、Rajdhani 标题、JetBrains Mono 遥测标签、切角面板、扫描线与网格漂移。全站 1680px 宽容器 + 12 栏栅格，重要区块全宽出血，避免大屏两侧留白。

三套皮肤共用一套语义 token，右上角「外观与语言」随时切换，偏好本地持久化：

| 皮肤 | 特征 |
| --- | --- |
| 霓虹突击 Apex | 深空黑 + 霓虹红橙、切角 HUD |
| 余烬缎带 Ember | 暖黑舞台 + 鎏金主色、紫红缎带、大圆角 |
| EVO 三平面 | 纯黑/纯白/Evo 蓝、0 圆角、0.571 斜切 |

![余烬缎带](docs/screenshots/theme-ember.png)

![EVO 三平面](docs/screenshots/theme-evo.png)

浅色主题（象牙 / 羊皮纸 / 冷纸，不使用纯白）：

![Apex 浅色](docs/screenshots/theme-apex-light.png)

![Ember 浅色](docs/screenshots/theme-ember-light.png)

![EVO 浅色](docs/screenshots/theme-evo-light.png)

开场幕布（可在「外观与语言」中关闭）：

![欢迎幕布](docs/screenshots/curtain.png)

![赛事详情](docs/screenshots/detail.png)

## 性能与 SEO

性能基线、压测数字与未达标项见 [docs/PERFORMANCE.md](docs/PERFORMANCE.md)。v10 Redis + 进程内 L1 后：赛事列表 12,435 → 25,835 RPS，积分榜 13,004 → 31,130 RPS，p99 2–3ms；安全头与限流固定开销见文档。SEO 的 sitemap/robots 使用 `https://apexnexus.example` 占位，上线前替换为正式域名。

## 设计库

两套可执行规范：`design/ALGS_DESIGN`（侧栏 + 赛程条 + Teko 字标 + 黑白红）与 `design/EVO_DESIGN`（三平面 + 斜切）。每个目录含 README、`tokens.css` 与可打开的 `components.html`。

![ALGS DESIGN](docs/screenshots/design-algs.png)

## 管理后台

React 路由 `/admin`，与前台共享登录态与设计 token，通过懒加载独立成 chunk，不进入前台首屏包。

![管理后台](docs/screenshots/admin.png)

![观战通道](docs/screenshots/spectator.png)

![赛事矩阵与办赛申请](docs/screenshots/tournaments.png)

![作战日历](docs/screenshots/calendar.png)

![赛事积分中心](docs/screenshots/points.png)

![作战资讯](docs/screenshots/news.png)

![组队大厅](docs/screenshots/hall.png)

![Apex 工具箱](docs/screenshots/tools.png)

![站点分析](docs/screenshots/analytics.png)

## 许可

**GNU Affero General Public License v3.0**，全文见 [LICENSE](LICENSE)；版权归属、换证记录（Apache-2.0 → AGPL-3.0）与第三方素材谱系见 [NOTICE](NOTICE)；EVO 主题素材的上游项目关系（Evo-Apex/Evo）见 [UPSTREAM.md](UPSTREAM.md)。

本项目为社区粉丝项目，与 EA / Respawn Entertainment 无隶属关系；Apex Legends、ALGS 及相关官方素材版权归其权利人所有，站内素材（含 algs.ea.com、EA CDN、GameMaps 公开地图缩略图与 GitHub ApexLegendsImages 武器/角色图标）仅作社区展示与学习用途。


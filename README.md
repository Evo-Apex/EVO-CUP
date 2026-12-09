# ApexNexus · Apex 社区赛指挥中枢

> 面向《Apex 英雄》玩家的社区赛报名、三人小队集结与自动化赛事组织平台。

![ApexNexus 首页](docs/screenshots/home.png)

## 这是什么

社区赛最脏最累的活，交给系统：

- **三人小队**：6 位邀请码入队，3 主力 + 1 替补，自由人（LFT）大厅按定位/段位筛选。
- **20 队原子名额**：Redis Lua 一次算完「查重 + 判容量 + 落位」，高并发抢位不超卖；第 21 队自动进候补并显示实时位次。
- **自动化赛前**：T-30 自动开签到，T-5 未签到正选判负并自动递补，T-0 锁定名单开赛。
- **房间码保险箱**：自定义房间密码只对 `CONFIRMED + CHECKED_IN` 的队伍成员可见，开赛前 5 分钟解锁。
- **ALGS 计分引擎**：12/9/7/5/4/3/3/2/2/2/1×5/0×5 + 击杀分 + 四级同分顺位 + 赛点制夺冠冻结。
- **SSE 实时跳分**：裁判录分后所有前端积分榜免刷新更新。
- **作战日历**：月视图展示签到开启 / 签到截止 / 开赛 / 每局时间，登录后叠加“我的签到提醒”，支持导出 `.ics` 到系统日历。
- **战绩海报**：一键生成 1080×1350 竖版海报，含排名、总分、击杀与二维码。

完整立项与技术规格：[`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md) · API 契约：[`docs/API.md`](docs/API.md)

## 技术栈

| 前端 | 后端 | 基础设施 |
| --- | --- | --- |
| React 19 · TypeScript · Vite 6 · Tailwind CSS 4 | Go 1.25 · Gin · GORM | PostgreSQL 16（JSONB） |
| TanStack Query · Zustand · RHF + Zod | JWT · bcrypt · SSE Hub · 状态机 ticker | Redis 7（Lua 原子名额） |
| html-to-image · qrcode.react · motion | 日历聚合 / iCalendar 导出 | Docker Compose |

## 快速开始

### 一键全栈（推荐）

```bash
cp .env.example .env
docker compose up -d --build
```

- Web：<http://localhost:48773>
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

### 演示账号

| 账号 | 密码 | 身份 |
| --- | --- | --- |
| `referee` | `apexnexus2026` | 管理员 / 裁判 |
| `wraith_king` | `apexnexus2026` | Neon Wraiths 队长 |
| `catalyst_main` | `apexnexus2026` | Iron Protocol 队长 |
| `octane_rush` | `apexnexus2026` | Solstice Squad 队长 |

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
│   ├── public/assets/           # 品牌 Logo / 主视觉 / 赛事封面 / 战队徽章（全部重绘）
│   └── src/
│       ├── pages/               # 首页/赛事/详情/日历/战队/LFT/档案/裁判台/认证
│       ├── components/fx/       # Aurora / Particles / Spotlight / Tilt / CountUp / GradientText
│       ├── features/tournament/ # 实时榜、报名面板、对局、海报、SSE hook
│       ├── features/calendar/   # 月视图、当日时间线、事件色标、ICS 导出
│       ├── features/admin/      # 赛程控制、录分、建赛
│       ├── features/team/       # 阵容/对话框/共享组件
│       ├── components/ui/       # shadcn 风格基础组件
│       ├── lib/                 # API 客户端、类型、格式化
│       └── store/               # 鉴权会话（Zustand + localStorage）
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

动效层为自研 ReactBits 风格组件：Aurora 极光、Particles 粒子、SpotlightCard 跟随高光、TiltCard 3D 倾斜、CountUp 数字滚动、GradientText 渐变标题，全部基于 motion。

![赛事详情](docs/screenshots/detail.png)

![作战日历](docs/screenshots/calendar.png)

## 许可

见 [LICENSE](LICENSE)。本项目为社区粉丝项目，与 EA / Respawn Entertainment 无隶属关系；Apex Legends 及相关素材版权归其权利人所有。


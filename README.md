<div align="center">

```
 █████╗ ██████╗ ███████╗██╗  ██╗██╗      ██╗ ██╗  ██╗██╗   ██╗███████╗███████╗
 ██╔══██╗██╔══██╗██╔════╝████╗ ██║      ███║ ╚██╗██╔╝██║   ██║██╔════╝██╔════╝
 ███████║██████╔╝█████╗  ██╔██╗██║ ████╗ ╚██║  ╚███╔╝ ██║   ██║███████╗███████╗
 ██╔══██║██╔═══╝ ██╔══╝  ██║╚████║ ████║  ██║  ██╔██╗ ██║   ██║╚════██║╚════██║
 ██║  ██║██║     ███████╗██║ ╚████║      ██║ ██╔╝ ██║╚██████╔╝███████║███████║
 ╚═╝  ╚═╝╚═╝     ╚══════╝╚═╝  ╚═══╝      ╚═╝ ╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚══════╝
          E V O C U P  ·  COMMUNITY OPS CONSOLE  ·  YEAR 6
```

![Version](https://img.shields.io/badge/VERSION-v34.0.13-ff4d2e?style=flat-square)
![Go](https://img.shields.io/badge/Go_1.25-backend-00ADD8?style=flat-square)
![React](https://img.shields.io/badge/React_19-frontend-61DAFB?style=flat-square)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-JSONB-4169E1?style=flat-square)
![License](https://img.shields.io/badge/License-AGPL--3.0-8b93a7?style=flat-square)

![Routes](https://img.shields.io/badge/routes-247-161b22?style=flat-square)
![Models](https://img.shields.io/badge/models-39-161b22?style=flat-square)
![Tests](https://img.shields.io/badge/test_files-88-2ea44f?style=flat-square)
![Permissions](https://img.shields.io/badge/permission_keys-34-161b22?style=flat-square)
![Admin](https://img.shields.io/badge/admin_pages-24-161b22?style=flat-square)
![Pages](https://img.shields.io/badge/public_pages-18-161b22?style=flat-square)
![I18N](https://img.shields.io/badge/i18n-8_languages-61DAFB?style=flat-square)
![Deploy](https://img.shields.io/badge/deploy-Updater-ff4d2e?style=flat-square)

**EVO CUP** 是面向《Apex 英雄》玩家社区的赛事运营平台：从社区办赛申请、报名审核、
20 队原子名额分配，到 ALGS 计分、SSE 实时跳分、三态落点板、EP 结算与商城履约，
由一套 Go + React 系统承载完整的赛季生命周期。

</div>

<p align="center"><img src="docs/screenshots/home.png" alt="指挥中心首页" width="920"></p>

> 素材拍摄：本地 docker 栈（web :48773 · api :48880）实拍，`frontend/shots/brand-capture.mjs`
> 一键重拍八镜——admin 镜用 `JWT_SECRET` 自签 owner token 注入 `apexnexus.auth`。

---

## ▍ 00 — INDEX 目录

| | | |
| --- | --- | --- |
| [01 · OVERVIEW](#01--overview-概览) 概览与生命线 | [02 · CAPABILITIES](#02--capabilities-能力矩阵) 能力矩阵 | [03 · ARCHITECTURE](#03--architecture-架构) 架构 |
| [04 · QUICK START](#04--quick-start-快速开始) 快速开始 | [05 · DEPLOYMENT](#05--deployment-部署与自更新) 部署与自更新 | [06 · REPOSITORY](#06--repository-仓库结构) 仓库结构 |
| [07 · QUALITY](#07--quality-质量保障) 质量保障 | [08 · DESIGN](#08--design-evo-设计语言) EVO 设计语言 | [09 · LEGACY](#09--legacy-归档资产) 归档资产 |
| [10 · DOCUMENTATION](#10--documentation-文档索引) 文档索引 | [11 · LICENSE](#11--license-许可) 许可 | |

---

## ▍ 01 — OVERVIEW 概览

社区赛最脏最累的活，交给系统。

平台服务三类角色：**选手**（组队、报名、查看赛程与积分、兑换商城）、
**赛管 / 裁判**（审核报名、圈定名单、录分落点、处置违规）、
**运营管理员**（办赛申请、赛事矩阵、权限矩阵、数据看板与站点分析）。

一条赛事的完整生命线：

```
 办赛申请 ─▶ 赛事创建 ─▶ 报名池 ─▶ 人工审核 ─▶ 圈定正选/候补
                                                      │
   作战日历 ◀── 状态机 ticker（30s）◀─────────────────┘
       │
       ▼
  报名截止（自动）──▶ 落点板启动 ──▶ T-0 锁定名单开赛 ─▶ 逐局录分
  （三态落点）        （ship/random/draft）               │
       │                                                ▼
       ▼                                     ALGS 计分引擎 + SSE 实时跳分
  房间码保险箱（CONFIRMED 解锁）                    │
       ┌───────────────────────────────────────────────┤
       ▼                                               ▼
  赛后复盘 / 判罚与申诉  ◀── 24h 归档缓冲            EP 结算 ─▶ 商城履约
```

赛事结束后进入 **24 小时归档缓冲**：列表默认沉底，期内任何编辑自动续期；
「已结束」快捷开关随时展开全量。

---

## ▍ 02 — CAPABILITIES 能力矩阵

### 2.1 赛事运营

| 能力 | 说明 |
| --- | --- |
| 社区办赛 | 主播 / 爱好者提交办赛申请，管理员审核后自动生成 draft 赛事 |
| 赛事战队管理 | 单页双 tab（报名审核 / 参赛名单），选择框跨页共享全局选中，落点自动跟随最近开赛的赛事；侧栏高亮按最长前缀命中 |
| 20 队原子名额 | Redis Lua 一次算完「查重 + 判容量 + 落位」，高并发抢位不超卖；第 21 队自动进候补 |
| 池化报名 | 新报名先进池子不占位，赛管事后圈定正选与候补；换人重交、替补顶上 |
| 报名审核状态机 | 通过 / 退回补充（说明必填）/ 驳回；退回后队长在「参与的赛事」一键**重新提交审核** |
| 免审体系 | 金属杯勋章免审、绿玩免审、人工复审三档；免审通过仍核当前资格 |
| 自动化赛前 | 开赛前自动截止报名，正选退赛时候补自动递补，T-0 锁定名单 |
| 房间码保险箱 | 自定义房间密码只对 `CONFIRMED` 队员可见，开赛前 5 分钟解锁 |
| 观战分流 | 观战申请自动通过，开赛解锁后同步房间号 |
| 归档缓冲 | 已结束赛事 24h 缓冲沉底（编辑自动续期），「已结束 / 待结算」视图豁免归档 |

### 2.2 落点系统（三态）

| 模式 | 行为 |
| --- | --- |
| **跳伞** `ship` | 自由跳伞——网站不出落点板，各队自己找点 |
| **随机跳点** `random` | 落点由**游戏内**随机，网站不抽签、不分点；报名截止只落进度记录，落点板出说明横幅、不出重新抽签 |
| **选点轮抽** `draft` | ALGS 蛇形 / ELO 顺位逐队选点，超时补选、开赛 fillRandom 收尾 |

落点板由 advisory lock 保护，状态机 ticker + 页面访问双驱动；
选点写 `landing_picks`，删报名连带清占位，补位队伍看到的是干净板面。

### 2.3 赛制与成绩

| 能力 | 说明 |
| --- | --- |
| ALGS 计分引擎 | 12/9/7/5/4/3/3/2/2/2/1×5/0×5 + 击杀分 + 四级同分顺位 + 赛点制夺冠冻结 |
| SSE 实时跳分 | 裁判录分后所有前端积分榜免刷新更新 |
| ELO 双轨 | EVO Evaluator 个人 ELO（v6.0 公式）+ 赛事 ELO 门槛（圈名单防炸鱼） |
| Overstat 导入 | 赛果批量导入，队级 MatchResult 聚合到人 |
| 赛后复盘 | 完赛官方赛事的逐队复盘页（post-review），从勋章管理一键进入 |
| 判罚与申诉 | 取消资格 / 移出报名 / 单局置零统一时间线，可撤销；申诉队列分诊 |
| 战绩海报 | 一键生成 1080×1350 竖版海报：排名、总分、击杀与二维码 |
| 选手认证 | 段位截图人工审核（通过 / 退回补充），认证态贯通报名资料 |

### 2.4 积分与经济

| 能力 | 说明 |
| --- | --- |
| EP 赛事通行证 | 按最终名次与出场比例结算 EP；来源、统计、删除、**账户与调整**四件套独立授权（`ep.manage`） |
| EP 商城 | 收藏、兑换、预约补货、订单与永久流水；结算与履约分开授权（`shop.manage`） |
| 权限矩阵 | 34 把钥匙 × 5 分组（备份 / 审计 / 社区治理 / 运营 / 站点）——角色默认矩阵 + 按人覆盖，admin 默认全持；env 白名单时代整套退役 |
| 勋章体系 | 社区勋章展柜、金属杯 / 绿玩免审资格的载体 |
| 赛事积分中心 | 赛季积分、战队排名与选手数据汇总，支持 URL 深链 |
| 战队与转会 | 队长邀请入队、转会市场、自由人挂牌（LFT）独立成页、雇佣兵临时补位 |

### 2.5 社区与内容

| 能力 | 说明 |
| --- | --- |
| 作战日历 | 赛事页月格日历：截止 / 开赛 / 每局时间一屏排布，右侧近期赛速览，登录可只看「我的赛事」，导出 `.ics` |
| 作战资讯 | 赛事预告、版本说明与社区规则，置顶与标签筛选 |
| 反馈中心 | Bug / 功能建议 / 体验问题，后台分诊与状态流转 |
| 站点分析 | PV/UV、会话、Top 页面与来源，独立看板 |
| 通知中心 | 报名 / 递补 / 判负 / 结算 / 到账站内通知，跨设备余额联动刷新 |

### 2.6 平台工程

| 能力 | 说明 |
| --- | --- |
| 自更新 Updater | 主机侧守护进程，UDS + HMAC-SHA256 签名协议，canary 两段式更新 + pg_dump 回滚点（见 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md)） |
| GHCR 发布线 | `vX.Y.Z` tag → CI 构建双镜像 → digest 校验 → 版本核对 |
| EVO 三平面 × 明暗双模式 | 深海军石墨 / 冷纸双底、结构蓝、0 圆角、0.571 斜切，偏好本地记忆 |
| 8 种语言 | 简体中文（默认）· English · 日本語 · 한국어 · Español · Português · Français · Deutsch |
| 安全与权限 | 安全响应头、IP 限流、1MB body 上限、ETag/304、角色权限矩阵与越权测试 |
| 性能 | Redis + 进程内 L1 双级缓存，热点读 p99 2–3ms；nginx gzip_static / immutable |
| SEO 与分享 | 每页 title/OG/canonical/JSON-LD、sitemap、Web Share + 复制链接 |

---

## ▍ 03 — ARCHITECTURE 架构

```
                    ┌─────────────────────────────────────────────┐
                    │              Nginx（:48773）                │
                    │   web 静态资源 · /api 反代 · gzip_static    │
                    └──────────┬──────────────────┬───────────────┘
                               │                  │
                    ┌──────────▼─────┐   ┌────────▼────────────────┐
                    │  Web SPA       │   │  API（Gin · :48880）    │
                    │  React 19      │   │  247 路由 / JWT / SSE   │
                    │  后台懒加载壳   │   │  状态机 ticker（30s）   │
                    └────────────────┘   └───┬────────┬────────┬───┘
                                             │        │        │
                              ┌──────────────▼┐  ┌────▼─────┐  ┌▼──────────────┐
                              │ PostgreSQL 16 │  │ Redis 7  │  │ Updater daemon│
                              │ 39 模型 JSONB │  │ Lua 名额 │  │ UDS · HMAC    │
                              └───────────────┘  └──────────┘  └───────────────┘
```

| 前端 | 后端 | 基础设施 |
| --- | --- | --- |
| React 19 · TypeScript · Vite 6 | Go 1.25 · Gin · GORM | PostgreSQL 16（JSONB · 39 模型） |
| TanStack Query · Zustand · RHF + Zod | JWT · bcrypt · SSE Hub | Redis 7（Lua 原子名额） |
| Tailwind CSS 4 · i18next · motion | 状态机 ticker · 计分纯函数 · 落点 advisory lock | Docker Compose · GHCR |

---

## ▍ 04 — QUICK START 快速开始

### 一键全栈（推荐）

```bash
cp .env.example .env
docker compose up -d --build
```

- Web：<http://localhost:48773>
- 管理后台：<http://localhost:48773/admin>
- API 健康检查：<http://localhost:48880/api/health>

首次启动且数据库为空时写入演示数据（`SEED_DEMO=true`，20 队 / 65 用户 / 管理员账号）。

### 本地开发

```bash
docker compose up -d postgres redis      # 48532 / 48379
cd backend && go run ./cmd/api           # :48880
cd frontend && npm install && npm run dev # :48773，/api 代理到 48880
```

### 演示账号

| 账号 | 密码 | 身份 |
| --- | --- | --- |
| `referee` | `apexnexus2026` | 管理员 / 裁判 |
| `ops` / `ops2` | `apexnexus2026` | 运营管理员 |
| `caster` | `apexnexus2026` | 主播 / 爱好者（可自己办赛） |
| `wraith_king` | `apexnexus2026` | Neon Wraiths 队长 |
| `catalyst_main` | `apexnexus2026` | Iron Protocol 队长 |
| `octane_rush` | `apexnexus2026` | Solstice Squad 队长 |

---

## ▍ 05 — DEPLOYMENT 部署与自更新

### 发布线

```
git tag vX.Y.Z && git push origin main vX.Y.Z
        │
        ▼
  GitHub Actions（release.yml）──▶ GHCR 双镜像 api + web
        │
        ▼
  管理后台 /admin/update ──▶ 检查更新 ──▶ 开始更新（canary 两段式）
```

### 主机 Updater

生产机的 `/usr/local/bin/apexnexus-updater` 是独立守护进程，经 Unix socket
（`/run/apexnexus-updater/updater.sock`）接收指令，消息体 HMAC-SHA256 签名：

1. 锁 job · 锚定 `last_good.env` 回滚点
2. 改写 `.env` 镜像指针（先于 pull）
3. `docker compose pull` + digest 校验（RepoDigests vs manifest）
4. `pg_dump -Fc` 数据库备份
5. canary 重建 api → 30 秒观察窗 → 重建 web
6. 健康轮询 + 版本核对（health.version == manifest.version）
7. 归档 job 审计记录至 `/var/lib/apexnexus-updater/history/`

任一环节失败自动回滚至 `last_good`。契约细节见 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md) 与 `tools/updater/`。

### 端口

| 服务 | 端口 | 覆盖变量 |
| --- | --- | --- |
| Web（Nginx） | **48773** | `WEB_PORT` |
| API | **48880** | `API_PORT` |
| PostgreSQL | **48532** | `POSTGRES_PORT` |
| Redis | **48379** | `REDIS_PORT` |

### 关键环境变量

| 分组 | 变量 | 说明 |
| --- | --- | --- |
| 核心 | `DATABASE_URL` · `REDIS_URL` · `JWT_SECRET` · `CORS_ORIGINS` | 连接与鉴权 |
| 安全 | `RATE_LIMIT_ENABLED` · `SIGNUP_DAILY_LIMIT` · `CAPTCHA_DEV_CODE` | 限流 / 注册防刷（dev 验证码答案，生产留空） |
| 经济 | — | EP / 商城管理权走权限矩阵（`ep.manage` / `shop.manage`，后台「权限」页发放，admin 默认持有）；env 白名单已退役 |
| 发布 | `API_IMAGE` · `WEB_IMAGE` · `PREV_API_IMAGE` · `PREV_WEB_IMAGE` · `GHCR_OWNER` | 镜像指针与回滚锚点 |
| Updater | `UPDATER_SOCKET` · `UPDATE_HMAC_SECRET` · `APP_VERSION` · `GIT_SHA` | socket 路径与签名密钥 |

完整清单见 [.env.example](.env.example)（29 项，逐项注释）。

---

## ▍ 06 — REPOSITORY 仓库结构

```text
ApexNexus/
├── backend/
│   ├── cmd/api/                 # 入口：配置、DB、Redis、路由、定时任务
│   └── internal/
│       ├── model/               # GORM 模型 39 个（users/teams/tournaments/ep/shop/...）
│       ├── scoring/             # ALGS 计分 / 顺位 / 赛点 + Evaluator（纯函数 + 单测）
│       ├── lobby/               # 名额分配器：Redis Lua + 内存降级
│       ├── service/             # 用例：鉴权/战队/LFT/赛事/审核/落点/EP/商城/复盘
│       ├── events/              # SSE Hub
│       ├── httpapi/             # Gin 路由 247 条、中间件、handlers
│       ├── database/            # 连接池与迁移
│       └── config/
├── frontend/
│   ├── public/assets/           # 品牌 Logo / 主视觉 / 赛事封面 / 战队徽章
│   ├── shots/                   # playwright 复验 harness（vite preview + 路由 mock）
│   └── src/
│       ├── admin/               # 后台壳、看板、赛事/用户/战队/EP/商城/权限/更新 24 页
│       ├── pages/               # 首页/赛事/日历/资讯/积分/战队/大厅/档案/认证 18 页
│       ├── features/            # landing/shop/calendar/medals/news/points... 20 组
│       ├── components/          # fx 动效、layout、notifications、ui 基础组件
│       ├── i18n/ + locales/     # 8 语言资源
│       └── store/               # 鉴权会话 + 偏好（Zustand）
├── tools/updater/               # 主机自更新守护进程（golden vector 测试）
├── deploy/                      # updater service/install 脚本与服务器打包
├── design/                      # EVO_DESIGN + ALGS_DESIGN 设计规范 + tokens + 素材谱系
├── legacy/chat-backup/          # 站内聊天移除前的完整备份 + changes.patch
├── docs/                        # 规格书 / API / 部署 / 截图
├── docker-compose.yml
└── Makefile
```

---

## ▍ 07 — QUALITY 质量保障

| 层 | 命令 | 说明 |
| --- | --- | --- |
| 后端单测 | `make test` | `go test ./...`：计分引擎、名额分配器、EP 集成、越权矩阵（88 个测试文件） |
| 前端构建 | `cd frontend && npm run build` | `tsc --noEmit` + vite build + gzip 预压缩 |
| 接口自检 | `npm run test:api` | 注册验证码 → 建赛 → 报名判罚 → 审计检索全链路，非 0 退出 |
| 冒烟 | `npm run test:e2e` | 本地 Edge/Chrome 无头冒烟 |
| 商城 E2E | `npm run test:shop` | 兑换 / 履约 / 退款链路 |
| 视觉复验 | `frontend/shots/verify*.mjs` | playwright 场景 harness：落点落位 / 侧栏高亮 / 归档缓冲 / 随机跳点横幅 |
| CI | `.github/workflows/` | `ci.yml` 单测+api-e2e · `release.yml` tag 发镜像 · `smoke.yml` |

注册防刷：图形验证码（`GET /api/auth/captcha`，一次性 5 分钟）+ IP 日配额
（`SIGNUP_DAILY_LIMIT`，默认 5）；验证码为服务端渲染 SVG，零第三方依赖，实现见
`backend/internal/captcha`。

---

## ▍ 08 — DESIGN EVO 设计语言

EVO 三平面：**深海军石墨**（暗）/ **冷纸**（亮）双底 + 结构蓝强调；
阿里巴巴普惠体 3.0 标题（本地 WOFF2 子集，见 [docs/FONTS.md](docs/FONTS.md)）、
等宽遥测标签；0 圆角、0.571 斜切（`clip-notch`）；1680px 容器 + 12 栏栅格，
重要区块全宽出血。

三套主题（evo / apex / ember）× 明暗双模式，右上角「外观与语言」切换，偏好本地持久化。
皮肤规范固化于 `design/EVO_DESIGN/`（README + `tokens.css` + `components.html`）。

<p>
  <img src="docs/screenshots/theme-evo.png" alt="EVO 暗色" width="320">
  <img src="docs/screenshots/theme-evo-light.png" alt="EVO 亮色" width="320">
</p>
<p>
  <img src="docs/screenshots/detail.png" alt="赛事详情" width="450">
  <img src="docs/screenshots/admin.png" alt="管理后台" width="450">
</p>

<details>
<summary><b>更多界面</b></summary>

<p>
  <img src="docs/screenshots/tournaments.png" alt="赛事矩阵" width="450">
  <img src="docs/screenshots/calendar.png" alt="作战日历" width="450">
</p>
<p>
  <img src="docs/screenshots/points.png" alt="积分中心" width="450">
  <img src="docs/screenshots/analytics.png" alt="站点分析" width="450">
</p>

</details>

---

## ▍ 09 — LEGACY 归档资产

### 站内聊天（PR#11 移除）

站内聊天与后台聊天治理整套下线，**只删代码不删表**：

| 资产 | 位置 |
| --- | --- |
| 移除前完整原样副本（23 文件） | `legacy/chat-backup/` |
| 全量变更补丁（9,775 行） | `legacy/chat-backup/changes.patch` |
| 还原清单与步骤 | `legacy/chat-backup/README.md` |
| 数据库六件套表结构 | 原样保留于迁移，历史消息零迁移回迁 |

还原时无需任何数据库迁移——接上代码，历史数据直接回来。

### 旧跳点板（波 P33 拔除）

波 P10 的独立跳点板（`/tournaments/:id/drop`）被波 P30 落点板并入赛事页后，
前端页面与后端服务整链失去入口。波 P33 拔除代码链（`drop.go` / `drop_handlers.go` /
`DropMap.tsx` / `features/drop/`），**只删代码不删表**——`drop_picks` 表与
`tournaments.drop_map` / `drop_mode` 列原样保留，历史选点数据零迁移可回查。

---

## ▍ 10 — DOCUMENTATION 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/PROJECT_SPEC.md](docs/PROJECT_SPEC.md) | 完整立项与技术规格 |
| [docs/API.md](docs/API.md) | API 契约 |
| [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md) | 自更新协议与运维手册 |
| [docs/DEPLOY.md](docs/DEPLOY.md) · [docs/CAPACITY.md](docs/CAPACITY.md) | 部署与容量 |
| [docs/SECURITY.md](docs/SECURITY.md) · [docs/PERMISSIONS.md](docs/PERMISSIONS.md) | 安全与权限矩阵 |
| [docs/EP-API.md](docs/EP-API.md) · [docs/SHOP-API.md](docs/SHOP-API.md) · [docs/EP商城.md](docs/EP商城.md) | EP 与商城契约 |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) · [docs/FONTS.md](docs/FONTS.md) | 性能与字体 |
| [docs/APEX_FORMATS.md](docs/APEX_FORMATS.md) | 赛制格式说明 |

---

## ▍ 11 — LICENSE 许可

**GNU Affero General Public License v3.0**，全文见 [LICENSE](LICENSE)；
版权归属与第三方素材谱系见 [NOTICE](NOTICE)；
EVO 皮肤素材的上游项目关系（Evo-Apex / Evo）见 [UPSTREAM.md](UPSTREAM.md)。

> 本项目为社区粉丝项目，与 EA / Respawn Entertainment 无隶属关系。
> Apex Legends、ALGS 及相关官方素材版权归其权利人所有；站内素材
> （algs.ea.com、EA CDN、GameMaps 公开地图缩略图、GitHub ApexLegendsImages
> 仓库）版权归各自权利人所有。
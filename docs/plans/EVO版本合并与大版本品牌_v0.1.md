# EVO 版本合并与大版本品牌 · v0.1

> 2026-12-15 · 维护者定了三件事：① 品牌图标全面换成 `apexnexus.png`；② 把「合并进来的 EVO 版本到底做了什么」写成文档；③ 准备把 `D:\ApexNexus-EVO` 的 EVO 逻辑合并进大版本 `D:\ApexNexus`，并撤回我们先前做的品牌尝试。本文是合并前的完整底账与执行方案。
> **归档（波 P33 文档审计 · 2026-12-23）**：工作快照按原样保留——计划写于落地前，
> 落地后的真实现状以 [PROJECT_SPEC.md](../PROJECT_SPEC.md) 与 [API.md](../API.md) 为准。
>

---

## 0. 一句话总结

两个仓库同源：**大版本**（`D:\ApexNexus`，YtMour/ApexNexus）是主开发线，走到了 v33 legal；**合并版**（`D:\ApexNexus-EVO`）是维护者拿接近 v33 的快照重新初始化出去的 EVO 分支，上游 PR #1（`ba25da5`）把 EVO CUP 的规则改动（战队不限人数、取消签到、雇佣兵合同、传奇记录等）合了进去；我们又在两边各做了一次品牌尝试。合并 = 把 `ba25da5` 相对分叉点的增量搬进大版本，品牌以**大版本的皮肤品牌注册表**（`f8916b1`）为准，EVO 仓库那边的赛事级品牌尝试（`07ff6e7`）撤回不带入。

---

## 1. 仓库拓扑

| | 大版本 | 合并版（EVO） |
|---|---|---|
| 路径 | `D:\ApexNexus` | `D:\ApexNexus-EVO` |
| remote | `YtMour/ApexNexus` | `YtMuxiao/ApexNexus-EVO`（PR #1 上游） |
| 历史 | 完整开发史，HEAD `f8916b1`（皮肤品牌）← `6b95056`（legal v33） | 重新初始化，仅 3 提交：`f9e3fa9` root 快照 → `ba25da5` PR #1 → `07ff6e7` 我们的尝试#1 |
| 分叉点 | `f9e3fa9` 的 tree 与大版本任何提交**不精确相等**（EVO root 自带改动），最接近 v33 头（差 197 文件）——EVO 作者从接近 v33 的状态拿的快照 | |
| compose | 两边 `docker-compose.yml` 都写死 `name: apexnexus` → **同项目同卷**，从哪个目录 `up` 哪个目录的代码接管栈；端口 WEB 48773 / API 48880 / PG 48532 / Redis 48379 | |
| 合并通道 | 大版本已 `git remote add evo D:\ApexNexus-EVO && git fetch evo`，`evo/main` 的全部对象（含 `f9e3fa9` 的 blob）都在大版本对象库里，**跨仓库 diff/apply 不需要再开第二台机器** | |

## 2. EVO 版本（PR #1，`f9e3fa9 → ba25da5`）做了哪些

187 文件，+7086 / −4829。提交信息原文就是功能清单，分类如下：

### 站点
- 站名改 EVO CUP；去掉 4 张 AI 插画（赛事封面、资讯默认封面、首页大图、页头背景）改纯色底
- 首页去掉几块说明和「从报名到冠军」流程；赛事统计改显示注册的战队 / 选手 / 已举办的比赛
- 地图名改中文；「三人小队」统一叫「战队」

### 战队
- 人数不限、不分主力替补；入队只走**队长邀请 + 选手同意**（入队申请整套删掉）
- 常用定位改一号位 / 二号位 / 三号位；只有未过审的战队显示红色标记

### 赛事
- **取消签到**；报名在开赛前 3 小时截止（建赛事时开赛时间必须 ≥ 3 小时 10 分后）
- 报名时选 3～4 人上场；裁判录分可记每人用的传奇（`match_legend_picks`）
- 赛事详情去掉信息行和分享按钮

### 雇佣兵
- 一名选手最多给 3 支战队当雇佣兵：队长邀请、选手同意，双方可解除，比赛结束前不能解除
- 每队上场最多 2 名雇佣兵，算进报名人数；同一场比赛不能给两支队上场

### 转会大厅
- 选手卡片显示 ELO 和参赛场数，不显示审核标记和 EA ID

### 数据库
- AutoMigrate 自动处理；新增迁移 `0016_positions_slots` / `0017_match_legend_picks` / `0018_no_subs` / `0019_mercenary_contracts`

### 代码增量（新增文件）
- 后端：`model/legends.go`、`service/maps.go`、`service/match_legends.go`、`service/mercenary_contract.go`、`service/site_stats.go`、`httpapi/site_stats_handlers.go` + 各自测试
- 前端资产：`public/assets/legends/*_Icon.svg`（约 30 个传奇 SVG 图标 + LICENSE.txt）
- 文档：`UPSTREAM.md`

### 资产清理（删除文件）——⚠️ 合并冲突重灾区
- `assets/brand/app-icon-512.png`（旧品牌图标）
- `assets/hero-arena.webp`（首页大图 / 默认分享图）
- `assets/covers/community-cup.webp` / `legends-lineup.webp` / `rookie-ladder.webp`
- `assets/legends/` 5 张旧 webp 图标（被 SVG 取代）

### 验证基线（EVO 仓库侧）
- go vet、go test ./... 通过；前端 typecheck、vite build 通过
- `scripts/api-e2e.mjs` 按新规则改过；**原版代码跑它本来就有 60 项失败**（聊天、自定义角色等接口代码里没有），改完后失败还是这 60 项，无新增；`api-smoke.mjs` 12/12 通过

## 3. 我们做过的两次品牌尝试

### 尝试 #1：赛事级品牌（EVO 仓库 `07ff6e7`，32 文件 +340/−125）——**已撤回**（EVO 仓库 `f08ee8f` revert，树回到 `ba25da5`；内容已移植进大版本 `af2ee7b`，原 `4673370`）
- 后端：`Tournament.Brand` 字段（`TBrand` 常量 + `normalizeTournamentBrand` + 管理端审计 + 迁移 `0020_tournament_brand`）+ seed 两场演示赛事 + calendar PRODID 改 ApexNexus
- 前端：`lib/brand.ts` BRANDS 注册表 + `Seo` 加 `brand` prop + 管理端赛事表单品牌下拉 + SharePoster/TournamentDetail/AppShell/WelcomeCurtain/index.html 共 16 文件扫品牌字面量
- 新图标 `public/assets/brand/apexnexus.png`（白蓝 A 锐角标 1024²）首发于此
- **撤回理由**：品牌挂在赛事上是第一版设计；维护者随后定案「品牌跟皮肤走」（尝试 #2），赛事级品牌被取代

### 尝试 #2：皮肤级品牌（大版本 `f8916b1` + 图标补全，6+6 文件）——**保留**
- `lib/brand.ts`：BRAND_APEXNEXUS / BRAND_EVO_CUP + `brandForSkin(skin)`——evo 皮肤出 EVO CUP，apex/ember 出 ApexNexus
- `seo.ts`：SITE 展开站点默认品牌；organizationNode / websiteNode / withSiteSuffix / buildSiteGraph 加 `brandId` 参数
- `Seo.tsx`：订阅偏好 store 的 skin，标题后缀 / description / og / JSON-LD 全按皮肤品牌出
- `AppShell`：BRAND_ICON + 侧栏 logo 换新图标（useSkinIcon 页签图标随皮肤机制生效）
- `index.html`：PNG 图标 / apple-touch-icon / JSON-LD logo 换 `apexnexus.png` 1024²
- 图标补全（同日）：Auth 登录页、NewsDetail JSON-LD、manifest PWA、AppShell 顶栏 + 页脚、AdminApp 后台侧栏——共 6 处 `app-icon-512.png` → `apexnexus.png`
- 大版本已有的皮肤品牌化保留：WelcomeCurtain BRANDING map、Home 首页 skin 条件 Seo、EvoFooter EVO CUP 字标、useSkinIcon

## 4. 合并方案（EVO 逻辑 → 大版本）

### 4.1 策略：增量 patch，不是整树覆盖

EVO root 重新初始化过、无共享历史，`git merge` 拿不到正确 base。用分叉点内容当 base：

```powershell
cd D:\ApexNexus
git checkout -b merge/evo-logic            # 合并分支
git diff f9e3fa9 ba25da5 --binary | git apply --3way --index
# --3way 用 f9e3fa9 的 blob（已在对象库）做逐文件三方合并，
# 大版本在分叉后改过的文件出冲突标记，人工裁决
```

**为什么不是 `git checkout evo/main -- .`**：那会把 EVO 版本的全部差异（含大版本分叉后 197 文件的进步）整体倒回来。

### 4.2 已知冲突热点（两边都动过的文件）

| 文件 | 裁决方向 |
|---|---|
| `frontend/index.html` | EVO 版站名 EVO CUP + 删 hero-arena 引用 vs 大版本 ApexNexus 壳 + 新图标 → **大版本为准**（静态壳 = ApexNexus，皮肤品牌运行时切换） |
| `frontend/src/components/Seo.tsx` / `lib/seo.ts` | EVO 版（尝试#1 之前无品牌，但 PR#1 改过）vs 大版本皮肤品牌版 → **大版本皮肤品牌版为准** |
| `frontend/src/components/layout/AppShell.tsx` | 双方大改（EVO 规则字面量「战队」+ 大版本皮肤品牌 + 图标）→ 逐块合，品牌/图标取大版本，规则字面量取 EVO |
| `frontend/src/pages/Home.tsx` | EVO 版首页瘦身（去流程块、统计改三项）+ 大版本皮肤品牌 Seo → 结构取 EVO，Seo 块取大版本 |
| `frontend/src/admin/pages/Tournaments.tsx` | EVO 版表单改动 vs 大版本品牌下拉（尝试#1 不在大版本，冲突小）→ EVO 为准 |
| `frontend/public/manifest.webmanifest` / `robots.txt` / `sitemap.xml` | 站名与图标 → 大版本为准 |
| `backend/internal/httpapi/router.go` / `model/models.go` / `service/*` | EVO 规则增量（签到取消、邀请制、雇佣兵合同、传奇记录）→ EVO 为准，大版本分叉后的改动保留 |

### 4.3 资产冲突（PR#1 的删除清单 vs 大版本引用）

| 被 EVO 删的资产 | 大版本引用 | 裁决 |
|---|---|---|
| `hero-arena.webp` | `SITE.defaultImage`（默认分享图 1536×1024）、index.html og/twitter | **保留**（apply 后从 `f9e3fa9` 单独 checkout 回来），否则分享图 404 |
| `app-icon-512.png` | 大版本已全部换成 `apexnexus.png`（尝试#2 + 图标补全） | 随 EVO 删，无引用 |
| `covers/*.webp` ×3 | seo.ts knownImagePrefixes 有 `/assets/covers/`、NewsDetail 可能引用 | 检查引用后决定：有引用则保留，无则随 EVO 删 |
| `legends/*Icon.webp` ×5 | 被 SVG 取代 | 随 EVO 删 |

### 4.4 品牌裁决（合并后的最终态）

- **皮肤级品牌**（大版本 `f8916b1` 体系）：evo 皮肤 → EVO CUP 档案；apex/ember → ApexNexus 档案。Seo / JSON-LD / og / 页签图标全部随皮肤
- **赛事级品牌**（尝试#1 `07ff6e7`）：**2026-12-15 维护者定案——不撤回**。合并 ba25da5 之后，把 07ff6e7 的赛事级品牌层**移植进大版本**（Tournament.Brand 字段 + BRANDS 注册表 + 管理端品牌下拉 + SharePoster/TournamentDetail 按赛事品牌出图），它就是对 apex/ember 两个主题的品牌修改层。最终大版本四层：EVO 规则（ba25da5）+ 皮肤级品牌（f8916b1）+ 赛事级品牌（07ff6e7 移植）+ 新图标
- **主题借鉴**：规则措辞「战队」、首页结构、中文地图名等，apex/ember 主题可直接借鉴或跟随 EVO 主题
- 图标：`apexnexus.png` 全站统一（favicon PNG / apple-touch / JSON-LD logo / 顶栏 / 侧栏 / 登录页 / 后台 / manifest）

### 4.5 数据库

- EVO 新增迁移 `0016～0019`：AutoMigrate 自动跑（`db.go` 的迁移清单要随 patch 进来）
- 大版本线上库（`apexnexus-postgres`，3 天卷）已有 owner + 演示赛事；0016～0019 是加列/加表，无破坏
- 尝试#1 的 `0020_tournament_brand` **不进大版本**（随尝试#1 撤回；线上库 tournament 表已有 brand 列，多余列无害，留着）

### 4.6 执行顺序

1. `git checkout -b merge/evo-logic`（基于 `3759c28`）
2. `git diff f9e3fa9 ba25da5 --binary | git apply --3way --index`
3. 逐冲突裁决（按 4.2 / 4.3 表）
4. `hero-arena.webp` 从 `f9e3fa9` checkout 回来（维护者看图后定去留）
5. **移植 07ff6e7 赛事级品牌层**：`git diff ba25da5 07ff6e7 --binary | git apply --3way --index`（Tournament.Brand / BRANDS / 管理端下拉 / SharePoster；与 f8916b1 皮肤级品牌共存，冲突处品牌可见值取 f8916b1 体系）
6. `go vet && go test ./...`（后端）+ `npm run typecheck && npm run build`（前端）
7. `scripts/api-smoke.mjs` 12/12；api-e2e 对照基线（EVO 版自带 60 项已知失败，无新增即可）
8. `docker compose up -d --build` 部署 + 浏览器逐页：首页 / 战队（邀请制）/ 赛事详情（无签到）/ 雇佣兵 / 转会大厅 / 后台
9. 皮肤切换回归：apex / ember / evo 三皮肤 × 品牌档案 × 页签图标 × 赛事级品牌
10. commit + push + CG 落档

## 5. 待议问题（2026-12-15 维护者表态）

1. **撤回范围**（已定）：合并进大版本的是 **ba25da5**（EVO 版本逻辑）。**07ff6e7 不撤**——它是合并后在大版本里重贴的赛事级品牌层，即对其他两个主题（apex/ember）的修改。f8916b1 皮肤级品牌保留。有些地方 apex/ember 直接借鉴或跟随 EVO 主题。
2. **hero-arena.webp**（待看图定）：三名传奇 + 奖杯 + 红色舞台 + 底部三块空 ALGS 队名牌，1536×1024。被 EVO 版删除（首页改纯色底），大版本引用 8 处（默认分享图 / 静态壳 og / 首页与战队详情兜底封面）。建议保留。
3. **静态壳站名后果**（已解释，待表态）：无 JS 爬虫与社交分享卡片只看静态壳 → 一律 ApexNexus；Googlebot 跑 JS 但无 localStorage → 默认 apex 皮肤 → ApexNexus，**evo 子域名靠 Host 检测例外出 EVO CUP**；带 JS 浏览器切 evo 皮肤 → 运行时 Seo 出 EVO CUP。要爬虫/分享卡片也分品牌：evo 子域名（免费）或 SSR/按 Host 双壳（贵）。
4. **「三人小队」→「战队」措辞**（倾向已定）：跟随 EVO（规则是 EVO 定的，apex/ember 借鉴）。

## 6. 执行结果（2026-12-15，合并提交 `af2ee7b`，原 `4673370`）

### 6.1 执行记录（对应 4.6 十步）

- 分支 `merge/evo-logic`（基于 `1060c0f`）；两段 patch 均 `git diff --binary --output` + `git apply --3way --index`：
  - `.evo-merge.patch`（`f9e3fa9→ba25da5`，3.4MB）：187 文件 = 175 clean + 12 冲突（18 hunk）
  - `.brand.patch`（`ba25da5→07ff6e7`，925KB）：9 文件冲突
- 冲突裁决按 4.2 表执行：品牌壳 / 图标 / SEO（index.html · AppShell · Auth · NewsDetail · seo.ts · Seo.tsx · WelcomeCurtain · Settings）→ 大版本皮肤系统；规则措辞 / 结构（README · router · admin_todo · team_apply · Dashboard · TeamDetail · Home FLOW 区）→ EVO；Home.tsx 双收（ApexEditorial 骨架 ours + SiteStats theirs）
- `hero-arena.webp` 从 `f9e3fa9` checkout 恢复（PR#1 删过；维护者看图后定保留）
- Seo.tsx 合流形态：`brand` prop（赛事级）优先，未挂按 `brandForSkin(skin)` 回落；brand.ts = 皮肤注册表 + `BrandContext`/`useBrand`/`DEFAULT_BRAND_ID`

### 6.2 漂移捞回（大版本有、EVO 不知道的功能）

| 文件 | 捞回内容 |
| --- | --- |
| `router.go` | `me/tournament-applications`（社区办赛申请；路由守卫测试逼出来的） |
| `tournament_application.go` | `checkinLead`/`checkinCutoff` → `registrationCloseTime` + `roomCodeLead`（EVO 新语义） |
| `Home.tsx` | GradientText / SpotlightCard / newsCover / MODULES / STEPS / POSITIONS / LEGEND_ICONS / withFallback / POSITION_ICONS（EVO 删了定义，保留区块还在用） |
| `shared.tsx` / `format.ts` | `RankTag`（ChatPanel 依赖）/ `POSITION_ICONS` |
| `admin.go` | `SetUserSuspended` 等早已随漂移搬进 `admin_staff.go`——审计确认非丢失 |

### 6.3 验证

- `go vet` 0 · `go test ./...` 全绿 · `tsc --noEmit` 0 · `vite build` 3.87s + 87 gz
- API 冒烟：health / tournaments / teams / **site-stats** / hall / public/settings 全 200
- DB：match_legend_picks · mercenary_contracts · team_applications 三新表 + `brand` 列 + `sub` 列已删 + registrations.roster jsonb 含 userId/mercenary（0016 是 users.preferred_roles 数据清理，非新列）
- 容器 Home chunk grep 到 site-stats 与 EVO CUP；`push origin main`（1060c0f..af2ee7b，trailer 重写后 tip `7059c7c`）
- CG：`mem_1797326306584_e0736b`（verified）

### 6.4 完成度审计（187 文件逐个对 EVO 版比对）

- **EVO 有 / 我们缺 = 0**；我们新增 = 1（hero-arena.webp）
- 内容差异 47 文件，全部为：品牌壳 / 皮肤系统 / 漂移功能 / 注释重构——超集或等价，无误删（抽查 admin.go · admin_bulk.go · types.ts · zh-CN.json · backup.go 确认）
- 其余 ~130 文件 0 行差异 = CRLF/LF 换行差（提交时已归一化）

### 6.5 EVO 仓库撤回

- `07ff6e7` → `git revert` → **`f08ee8f`**（trailer 重写后；原 `f82e64a`），树与 `ba25da5` 逐字节一致；push origin（ba25da5..f08ee8f）
- EVO 仓库 = 纯 EVO 版本；赛事级品牌层只活在大版本里

### 6.6 Co-Authored-By trailer 重写（2026-12-15 补）

- 发现 6 个品牌/合并提交（`f8916b1→0368715`）缺 `Co-Authored-By: 沐星 <92254553+YtMour@users.noreply.github.com>`；EVO 仓库 `07ff6e7`/`f82e64a` 同缺
- 重写：大版本 `git rebase 6b95056 --trailer`（六连 `34ec2c4→7059c7c`，树不变，force push）；EVO 仓库 cherry-pick + `commit --amend --trailer` 手工链（`8643f92`/`f08ee8f`，filter-branch 的 sh 环境吃参数 + 非交互 rebase 吞提交，两条弯路）
- 防复发：两仓库 `.git/hooks/prepare-commit-msg` 自动补 trailer（merge/amend 除外，已有则不重复）
- `ba25da5`（AugustHuang，自带 Claude Opus 5.5 trailer）与 `f9e3fa9` 不动

### 6.7 遗留可选项

1. nginx 双壳 `index-evo.html` + `map $host`（§5 方案；evo 子域名 Host 检测已覆盖 JS 场景）
2. 删 `merge/evo-logic` 分支 + `git remote remove evo`
3. ApexCompete 静态文案里的「签到开启/截止」「3 主力 + 1 替补」行随新规则更新（区别文档 §6 恢复锚点范畴）
4. api-e2e 对照 60 项已知失败基线

### 6.8 补合并：ba25da5 被冲突解决吞掉的 Home 两节（2026-12-15 晚，提交 `8cbea55`）

Papa 截图发现 evo 皮肤首页仍有「05 / LEGEND LINEUP 五大定位」区块——EVO 仓库 `ba25da5` 删过它。复查：

- **根因**：合并时 Home.tsx 是 12 个冲突文件之一，ba25da5 的两处删除 hunk（`05 · LEGENDS` 全幅区块 + `06 · MODULES` 作战模块）被冲突解决以 ours 压回；EVO Home（779 行）flat 变体只剩 01 HERO → 02 LIVE OPS → 03 TOURNAMENT MATRIX → 04 BATTLE CALENDAR → CTA。
- **全量审计**（EVO→main 逐文件 EVO-only 行扫描）：其余 EVO-only 行全部判定为「ours 赢」或注释——`lib/seo.ts`/`components/Seo.tsx`/`main.tsx`/`store/preferences.ts` 的 EVO-only 是品牌系统重写前的旧单皮肤版；`index.css` 的 EVO-only 是注释（`.hero-dark .text-ember` AA 规则 main 已是多选择器超集）；`WelcomeCurtain`/`AppShell` EVO-only=0（main 超集）；locales 与 Tournaments 的 EVO-only 是重写前旧文案。
- **删除**：Home.tsx flat 变体 115 行（两节）+ 孤儿 `positionsGrid` 常量 + `POSITION_ICONS` import；`lib/format.ts` 的 `POSITION_ICONS` 导出同删（EVO 版无此导出）。2170→2050 行。
- **保留**：Apex 编辑变体（apex 皮肤首页）的 `06 WHAT IS` 右侧 legends-lineup.webp 视觉卡 + `07 SYSTEM` 内五大定位 Grid——EVO 仓库 Home 没有 Apex 变体，这两处属大版本侧设计，不在 ba25da5 删除范围。
- **验证**：容器 `Home-DcQVFqx0.js` grep `05 / LEGEND LINEUP`=0、`一支完整小队`=0、`SYSTEM MODULES`=0、`LEGEND LINEUP · 5 ROLES`=1（Apex 视觉卡残留即设计）；tsc 0；`d5d754c..8cbea55` push。

---

*关联：`frontend/src/lib/brand.ts` · `frontend/src/lib/seo.ts` · `frontend/src/components/Seo.tsx` · 大版本 `f8916b1` · 合并提交 `af2ee7b`（原 `4673370`）· EVO 仓库 `f08ee8f`(revert)/`8643f92`(brand)/`ba25da5`/`f9e3fa9` · CG `mem_1797324537828_9010c5`（尝试#1）· `mem_1797324825841_5e571b`（尝试#2）· `mem_1797326306584_e0736b`（合并执行）*
# ApexNexus API 契约（v1）

后端地址：`http://localhost:48880`（冷门高位端口，避免冲突）
统一响应：成功 `{ "data": ... }`；失败 `{ "error": { "code": "...", "message": "..." } }`
鉴权：`Authorization: Bearer <jwt>`

## 0. 健康检查

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | `{status, time}` |

## 1. 账号

| 方法 | 路径 | 鉴权 | 请求体 |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | - | `{username, email, password}` → `{token, user}` |
| POST | `/api/auth/login` | - | `{login, password}`（login 可填用户名或邮箱）→ `{token, user}` |
| GET | `/api/auth/me` | 需 | `user` |
| PATCH | `/api/me` | 需 | `{eaId?, steamId?, preferredRoles?, rankTier?, rankRp?, rankScreenshotUrl?, avatarUrl?, bio?}` |

`user` 字段：`id, username, email, role(player|admin), eaId, steamId, preferredRoles[], rankTier, rankRp, rankScreenshotUrl, avatarUrl, bio, createdAt, updatedAt`

`preferredRoles` 取值：`assault`(突击) `skirmisher`(游击) `recon`(侦察) `controller`(控制) `support`(支援)

## 2. 战队

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/teams` | 需 | `{name, tag, logoUrl?, description?}` → TeamView |
| GET | `/api/me/teams` | 需 | `{items: TeamView[]}`（含自己的邀请码） |
| GET | `/api/teams/:id` | 可选 | TeamView（非队员看不到 inviteCode） |
| GET | `/api/invite-codes/:code` | - | 按邀请码预览战队 |
| POST | `/api/teams/join` | 需 | `{code}` → TeamView |
| PATCH | `/api/teams/:id/members/:userId` | 需（队长） | `{role: captain|member|sub}` |
| DELETE | `/api/teams/:id/members/:userId` | 需（队长或本人） | 204 |

TeamView：`{id, name, tag, logoUrl, description, captainId, inviteCode?, memberCount, members: [{userId, username, eaId, avatarUrl, rankTier, rankRp, preferredRoles[], role, joinedAt}], createdAt}`

规则：每队最多 3 主力 + 1 替补；满 3 主力才能报名赛事。

## 3. 自由人 LFT

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/lft?role=&tier=` | - | `{items: LFTView[]}` |
| GET | `/api/me/lft` | 需 | LFTView 或 `null` |
| PUT | `/api/me/lft` | 需 | `{note, preferredRoles[], rankTier}` |
| DELETE | `/api/me/lft` | 需 | 204 |
| POST | `/api/lft/invites` | 需（队长） | `{teamId, userId}` → InviteView |
| GET | `/api/me/invites` | 需 | `{items: InviteView[]}` |
| POST | `/api/invites/:id/accept` | 需 | → TeamView |
| POST | `/api/invites/:id/decline` | 需 | 204 |

## 4. 赛事

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/tournaments?status=&division=` | - | `{items: TournamentView[]}` |
| GET | `/api/tournaments/:id` | 可选 | `{tournament, registrations}` |
| GET | `/api/tournaments/:id/registrations` | - | `{items: RegistrationView[]}` |
| GET | `/api/tournaments/:id/standings` | - | StandingsView |
| GET | `/api/tournaments/:id/matches` | - | `{items: MatchView[]}` |
| GET | `/api/tournaments/:id/stream` | - | **SSE**：`event: standings` / `event: tournament` / `event: registration` / `event: match`，`data:` 为对应 JSON |
| POST | `/api/tournaments/:id/register` | 需（队长） | `{teamId}` → RegistrationView |
| POST | `/api/tournaments/:id/withdraw` | 需（队长） | 204，自动递补候补 |
| POST | `/api/tournaments/:id/checkin` | 需（队长） | → RegistrationView |
| GET | `/api/tournaments/:id/room-code` | 需 | `{roomCode}`，仅 CONFIRMED+已签到队员可见 |

组别 `division`：`elite`（精英）/ `challenger`（挑战者，默认）/ `rookie`（新人）。列表接口的 `division` 传 `all` 或留空表示不筛，传其它值返回 400。

TournamentView：`{id, slug, title, description, coverUrl, startsAt, checkinOpensAt, checkinClosesAt, maxTeams, format(points|match_point), division(elite|challenger|rookie), matchPointThreshold, killsCapPerMatch, totalMatches, status(draft|registering|checkin|ongoing|finished|cancelled), confirmedCount, waitlistCount, registeredCount, roundsPlayed, champion?, roomCodeUnlocked, myRegistration?, createdAt}`

RegistrationView：`{id, status(pending|confirmed|waitlist|disqualified), waitlistPos, isCheckedIn, createdAt, team{id,name,tag,logoUrl}, teamSize, totalPoints, rank}`

StandingsView：`{tournamentId, status, format, roundsPlayed, matchPointThreshold, totalMatches, frozen, updatedAt, champion?, rows[]}`

Row：`{rank, teamId, name, tag, logoUrl, totalPoints, totalKills, rounds, bestMatchPoints, bestMatchKills, lastPlacement, matchPointEligible, champion, matches[{matchNumber, mapName, placement, kills, points}]}`

## 4.5 赛程日历

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/calendar?from=2026-12-01&to=2026-12-31` | 可选 | `CalendarView`，窗口内赛事节点与“我的计划” |
| GET | `/api/calendar.ics?from=&to=` | 可选 | `text/calendar` 文件，可直接导入系统日历 |

`CalendarView`：`{from, to, items: CalendarEvent[], counts: Record<type, number>}`

`CalendarEvent`：
`{id, type(checkin_open|checkin_close|start|match|my_checkin), title, subtitle, startsAt, endsAt?, allDay, tournamentId, tournamentSlug, tournamentTitle, status, format, coverUrl, myStatus?, teamName?, matchNumber?, mapName?, roomCodeReady}`

- 未登录也可读取公共赛程；登录后额外附带本人报名状态与签到提醒（`my_checkin`）。
- 窗口默认当前月 ~ 两个月后；最大跨度 120 天。

## 4.6 资讯

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/news?limit=&tag=` | - | `{items: NewsView[], total}`，只返回已发布 |
| GET | `/api/news/:slug` | - | NewsView，只返回已发布；草稿与不存在都按 404 处理 |

`NewsView`：`{id, slug, title, summary, body, coverUrl, tags[], pinned, status(draft|published), authorId, authorName, publishedAt, createdAt, updatedAt}`

- `limit` 默认 10、上限 50；`total` 是过滤后的全量条数，不受 `limit` 影响。
- `tag` 命中 tags 数组里任意一个标签即返回（大小写与空格按原样匹配）。
- 排序：`pinned` 为 true 的在前，其次 `publishedAt` 倒序。
- `authorName` 取自 `users.username`。

## 4.7 积分中心

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/points/overview?division=all` | - | 概览 + 两个 Top5 |
| GET | `/api/points/standings?division=&limit=50` | - | 战队榜 |
| GET | `/api/points/players?division=&limit=50` | - | 选手榜 |

`division`：`all`（默认，不筛组别）/ `elite` / `challenger` / `rookie`；其它值返回 400。`limit` 默认 50、上限 200。

`PointsOverview`：`{division, tournaments, teams, players, matches, kills, topTeams: [{teamId, name, tag, logoUrl, points, wins}], topPlayers: [{userId, username, teamName, kills, matches, bestPlacement}]}`

`PointsStandings`：`{division, rows: [{rank, teamId, name, tag, logoUrl, points, tournaments, wins, kills, bestRank, lastEventAt}]}`

`PointsPlayers`：`{division, rows: [{rank, userId, username, teamId, teamName, tag, logoUrl, kills, matches, points, wins, bestPlacement}]}`

计算口径：

- 只统计组别内状态非 `draft` / `cancelled` 的赛事；每场赛事的成绩完全由既有 `ComputeStandings`（`scoring.Compute`）算出后再跨赛事累加，不新增任何计分规则。
- **队伍**：`points` / `kills` 是组别内各场赛事的求和；`tournaments` = 该队**至少打过一局**的赛事数；`wins` = 在这些赛事里最终名次第 1 的次数；`bestRank` = 历史最佳名次；`lastEventAt` = 最近一场有成绩赛事的开赛时间。
- **选手**：现有数据模型只有队伍级战绩，因此选手数据按“所在战队”归属——`kills` / `matches` / `points` / `wins` / `bestPlacement` 全部等于该选手所在战队的对应累计值，`matches` 即战队打完的总局数（局数之和），同队成员的这几项完全相同。选手若同时属于多支战队，取累计积分更高的那一支。
- 排序：战队榜按 `points` 降序 → `wins` 降序 → `kills` 降序 → 队名升序；选手榜按 `kills` 降序 → `points` 降序 → `username` 升序。
- 组别内没有数据时返回空数组（`{"rows": []}`），不报错。


## 4.6 组队大厅

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/hall?type=&role=&rank=&q=&limit=30` | 可选 | `{items: HallPostView[]}` |
| GET | `/api/hall/:id` | 可选 | `{post, comments}` |
| POST | `/api/hall` | 需 | `{type, title, body, rankTier, positions[], region, contact, mediaUrl, coverUrl, slots}` |
| POST | `/api/hall/:id/like` | 需 | 点赞/取消，返回 `{liked, likes}` |
| POST | `/api/hall/:id/comments` | 需 | `{body}` |
| DELETE | `/api/hall/:id` | 需 | 作者或管理员 |

`HallPostView`：`{id, type(recruit|lfg|clip), title, body, authorId, authorName, authorAvatar, teamId, teamName, teamTag, rankTier, positions[], region, contact, mediaUrl, coverUrl, slots, status, likes, commentCount, liked, createdAt}`

## 4.7 跳点作战板

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/tournaments/:id/drop-board` | 可选 | `DropBoard`；首次访问时随机生成 20 队选点顺序 |
| POST | `/api/tournaments/:id/drop-pick` | 需（队长） | `{poi}`；仅当前顺位队伍可选，POI 不可重复 |
| POST | `/api/admin/tournaments/:id/drop-reset` | 管理员 | `{map?}` 清空选点并重抽顺序 |

`DropBoard`：`{tournamentId, map, mapName, phase(picking|complete), currentOrder, currentTeamId, myTeamId, canPick, teams:[{order, teamId, name, tag, logoUrl, poi, pickedAt}]}`

## 4.8 反馈中心

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/feedback` | 可选 | `{type(bug|feature|other), title, body, contact?, page}` |
| GET | `/api/admin/feedback?status=&limit=100` | 管理员 | `{items: Feedback[]}` |
| PATCH | `/api/admin/feedback/:id` | 管理员 | `{status(new|triaged|resolved)}` |

## 4.9 站点分析

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/analytics/track` | 可选 | `{path, referrer?, sessionId?}`，前端 PV 上报 |
| GET | `/api/admin/analytics?days=14` | 管理员 | PV/会话/访客、每日趋势、Top 页面与来源 |

`AnalyticsSummary`：`{days, totals:{pageviews,sessions,visitors,registrations,users,hallPosts,feedback}, daily:[{date,pageviews,sessions}], topPages:[{path,views}], topReferrers:[{referrer,views}]}`

## 4.10 社区办赛申请

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/tournament-applications` | 登录 | 提交办赛申请 |
| GET | `/api/me/tournament-applications` | 登录 | 我的申请与审核备注 |
| GET | `/api/admin/tournament-applications?status=` | 管理员 | 待审 / 已通过 / 已拒绝 |
| PATCH | `/api/admin/tournament-applications/:id` | 管理员 | `{status, reviewNote}`；通过时自动创建 draft 赛事 |

## 4.11 观战申请

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/tournaments/:id/spectate` | 登录 | 申请观战；自动通过，每场上限 100；参赛队伍成员拒绝 |
| GET | `/api/tournaments/:id/spectate` | 登录 | `{status,spectatorCount,roomCodeUnlocked,roomCode,roomCodeMessage}` |
| DELETE | `/api/tournaments/:id/spectate` | 登录 | 撤回观战 |
| GET | `/api/admin/tournaments/:id/spectators` | 管理员 | 观战名单与人数 |

房间码只对 approved 观战者、且 `roomCodeUnlocked` 后返回；非 approved 一律不泄露。
## 5. 管理员

所有 `/api/admin/*` 都需要 `Authorization: Bearer <jwt>` 且角色为 `admin`（未登录 401，非管理员 403）。

| 方法 | 路径 | 请求体 |
| --- | --- | --- |
| POST | `/api/admin/tournaments` | `{title, description?, coverUrl?, startsAt(ISO), maxTeams?, format?, division?, matchPointThreshold?, killsCapPerMatch?, totalMatches?, customPoints?[20], roomCode?}` |
| PATCH | `/api/admin/tournaments/:id` | `{status?, division?, roomCode?, totalMatches?, matchPointThreshold?}` |
| POST | `/api/admin/tournaments/:id/matches` | `{mapName}` → MatchView |
| POST | `/api/admin/matches/:id/results` | `{results: [{teamId, placement(1-20), kills}]}` → StandingsView |
| DELETE | `/api/admin/matches/:id` | 204 |

`division` 取值 `elite|challenger|rookie`，省略时创建赛事按 `challenger`、PATCH 传空串回落到 `challenger`。

### 5.1 后台联动

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/stats` | 数据看板 |
| GET | `/api/admin/tournaments` | 全量赛事（含 draft / cancelled），供后台列表使用 |
| GET | `/api/admin/users?q=&limit=100` | `{items: User[]}`，`q` 匹配用户名/邮箱/EA ID |
| PATCH | `/api/admin/users/:id` | `{role: player\|admin}` → User；**不能把自己降级**（返回 400） |
| GET | `/api/admin/teams?q=&limit=100` | `{items: TeamView[]}`，含成员与邀请码 |
| GET | `/api/admin/registrations?tournamentId=` | `{items: AdminRegistrationView[]}` |

`AdminStats`：`{users, teams, tournaments, registrations, news, ongoing, waitlist, recentRegistrations: [{teamName, tournamentTitle, status, createdAt}], statusBreakdown: [{status, count}]}`

`AdminRegistrationView` = `RegistrationView` 的全部字段 + `{tournamentId, tournamentTitle}`。

- `recentRegistrations` 取最近 8 条报名；`statusBreakdown` 按报名状态分组计数。
- `GET /api/admin/registrations` 省略 `tournamentId` 时返回最近 10 场赛事的报名，传了则走与赛事报名详情同一套逻辑（赛事不存在返回 404）。
- 列表类接口 `limit` 默认 100、上限 200。

### 5.2 资讯管理

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/news` | `{items: NewsView[], total}`，含草稿 |
| POST | `/api/admin/news` | `{title, summary?, body, coverUrl?, tags?[], pinned?, status?, slug?, publishedAt?}` → NewsView（201） |
| PATCH | `/api/admin/news/:id` | 局部更新，字段同上 |
| DELETE | `/api/admin/news/:id` | 204 |

- `title` 必填 4-80 字符；`body` 必填；`status` 取值 `draft|published`，默认 `draft`。
- `slug` 省略时按标题自动生成并保证唯一（标题无 ASCII 时回落为 `news`，冲突自动加后缀）。
- `status` 切到 `published` 且 `publishedAt` 为空时，服务端自动写入当前时间。
- `tags` 会去空格、去重并排序，最多 8 个、单个最长 24 字符。

## 6. 计分规则（ALGS）

名次分：12 / 9 / 7 / 5 / 4 / 3 / 3 / 2 / 2 / 2 / 1 / 1 / 1 / 1 / 1 / 0 … 0（第 16-20 名 0 分）
击杀分：1 击杀 = 1 分（可设单局击杀上限）
同分顺位：总分 → 单局最高分 → 单局最高击杀 → 最近一局排名 → 队名
赛点制：某队在本局**开始前**已达门槛且本局吃鸡即夺冠，积分榜冻结。

## 7. 演示账号

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `referee` | `apexnexus2026` | 管理员（裁判） |
| `wraith_king` | `apexnexus2026` | 玩家（Neon Wraiths 队长） |
| `catalyst_main` | `apexnexus2026` | 玩家（Iron Protocol 队长） |

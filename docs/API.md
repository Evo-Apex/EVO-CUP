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
| GET | `/api/auth/captcha` | - | `{id, image(data:image/svg+xml;base64,...), width, height, expiresIn}`；一次性、5 分钟有效 |
| POST | `/api/auth/register` | - | `{username, email, password, captchaId, captchaCode}` → `{token, user}`；验证码答错/过期 400，同 IP 日配额超限 429 |
| POST | `/api/auth/login` | - | `{login, password}`（login 可填用户名或邮箱）→ `{token, user}` |
| GET | `/api/auth/me` | 需 | `user` |
| PATCH | `/api/me` | 需 | `{eaId?, steamId?, preferredRoles?, rankTier?, rankScreenshotUrl?, avatarUrl?, bio?}`；段位为 8 档枚举，RP 已移除 |
| POST | `/api/uploads?kind=avatar|team-logo|news-cover` | 需 | multipart `file`（JPEG/PNG，≤2MB）→ `{url,width,height,bytes}` |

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
| PATCH | `/api/teams/:id` | 需（队长） | `{name?, tag?, logoUrl?, description?}` → TeamView |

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
| GET | `/api/tournaments/:id/drop-board?mode=` | 可选 | `DropBoard`；`mode` 只在「还没有任何选点」时生效并落库 |
| POST | `/api/tournaments/:id/drop-board/pick` | 需（当前顺位队长） | `{poi}`；POI 不区分大小写去重，提交后不可撤销 |
| POST | `/api/admin/tournaments/:id/drop-board/reset` | staff | `{map?, mode?}` 清空选点与顺位，按（可能换过的）模式重排 |
| POST | `/api/organizer/tournaments/:id/drop-board/reset` | 主办人 / staff | 同上，但只能重置自己名下的赛事 |

`DropBoard`：`{tournamentId, map, mapName, mode(random|algs|weak), modeName, phase(picking|complete), currentOrder, currentTeamId, myTeamId, canPick, teams:[{order, teamId, name, tag, logoUrl, poi, pickedAt}]}`

三种选点模式的生成规则（`service.drop.go:orderDropSeeds`）：

- `random`：开赛前随机打乱，顺序一旦落库就不再变；
- `algs`：上一局名次升序（没打上一局的按当前排名），贴近 ALGS 常规赛种子顺位；
- `weak`：当前总积分升序，弱者先选。

`mode` 只在 `drop_picks` 为空时可切换；一旦有人选点，后端忽略查询参数，避免换参数洗掉别人的顺序。

## 4.12 选手卡片

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/players/:id` | 可选 | `PlayerProfile`：公开资料 + 本命传奇 + 队伍历史 + 统计 + 最近战绩 |

`PlayerProfile`：`{userId, username, avatarUrl, eaId, rankTier, rankRp, bio, favoriteLegends, preferredRoles, createdAt, team, teamHistory[{teamId,name,tag,logoUrl,role,joinedAt,current}], stats{kills,matches,points,wins,bestPlacement,rank}, recentMatches[{key,tournamentId,tournamentTitle,matchNumber,mapName,placement,kills,points,playedAt}]}`

只暴露公开字段：邮箱、Steam ID、密码哈希、段位截图都不出网。战绩按「当前所在战队的比赛结果」归属到个人。

## 4.13 组织者工作台（主播 / 爱好者）

`organizer` 角色（以及 staff）可以管理自己申请下来的赛事：审核通过时后台自动建 draft 赛事并把 `created_by` 指向申请人，因此这里只能看到/修改自己名下的场次。

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/organizer/tournaments` | 登录（organizer/staff） | `{items: TournamentView[]}`，只含自己创建的赛事 |
| PATCH | `/api/organizer/tournaments/:id` | 主办人 / staff | 可改 `title/description/coverUrl/startsAt/maxTeams/totalMatches/roomCode/dropMap/dropMode`；`status/division/matchPointThreshold/killsCapPerMatch` 传了直接 403 |
| POST | `/api/organizer/tournaments/:id/drop-board/reset` | 主办人 / staff | 重置自己赛事的跳点板 |

越权判定在 `service.AuthorizeTournamentManage`：staff 放行全部，organizer 只放行 `CreatedBy == 自己` 的赛事，其它角色一律 403。


## 4.8 反馈中心

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/feedback` | 可选 | `{type(bug|feature|cheat|other), title, body, contact?, page, target?}` |
| GET | `/api/admin/feedback?status=&limit=100` | 管理员 | `{items: Feedback[]}`（每条含 `adminNote`） |
| PATCH | `/api/admin/feedback/:id` | feedback.manage | `{status?(new|triaged|resolved), adminNote?(≤500)}`；至少给一个，备注有值才通知提交人 |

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
## 4.14 站内聊天

三个频道：`global`（世界）/ `team`（战队，仅队员可写）/ `tournament`（赛事，报名/观战/主办方可写）。

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/chat/messages?room=&roomId=&before=&limit=50` | 登录 | `{items:[{id,roomType,roomId,userId,body,createdAt,user}], nextBefore?}` |
| POST | `/api/chat/messages` | 登录 | `{room, roomId?, body}` → 201 `{message}`；命中屏蔽词 400 `chat_blocked`；禁言 403；频率/重复 429 |
| DELETE | `/api/chat/messages/:id` | 作者 / staff | 204（软删除，广播 `chat.deleted`） |
| GET | `/api/chat/state?room=&roomId=` | 登录 | `{muted, mutedUntil, canSend}` |
| GET | `/api/chat/stream?room=&roomId=` | 登录 | SSE：`ready` / `chat.message` / `chat.deleted`，心跳 25s |
| GET | `/api/chat/presence?room=&roomId=` | 登录 | `{online}`（当前 SSE 连接数） |
| GET | `/api/chat/unread?room=&roomId=&since=` | 登录 | `{count}`（since 之后、他人发的未删消息） |
| POST | `/api/chat/messages/:id/report` | 登录 | `{reason: abuse\|politics\|sexual\|spam\|other, note?}` → 201；不能举报自己、重复举报 409 |

净化规则见 [CHAT.md](CHAT.md)：归一化（全角/零宽/分隔符/leet/重复字）后按「政治 > 色情 > 辱骂 > 广告」优先级匹配词表，命中即拦截并写 `chat_moderation_events`（只存片段与分类）。

## 5. 管理员

所有 `/api/admin/*` 都需要 `Authorization: Bearer <jwt>`，且角色为 `admin` 或 `maintainer`（未登录 401，其它角色 403）。两种身份的分界线：

- `maintainer`（管理维护员）：赛事、资讯、报名、用户资料维护；
- `admin`（超级管理员）：额外拥有**改用户角色**与**删用户**两项能力，其它写操作与维护员相同。

| 方法 | 路径 | 请求体 |
| --- | --- | --- |
| POST | `/api/admin/tournaments` | `{title, description?, coverUrl?, startsAt(ISO), maxTeams?, format?, division?, matchPointThreshold?, killsCapPerMatch?, totalMatches?, customPoints?[20], roomCode?}` |
| PATCH | `/api/admin/tournaments/:id` | `{status?, division?, roomCode?, totalMatches?, matchPointThreshold?, dropMap?, dropMode?, title?, description?, startsAt?, maxTeams?, format?, killsCapPerMatch?}` |
| POST | `/api/admin/tournaments/:id/clone` | `{title, startsAt?}` → 201 新 draft 赛事（复制模式/组别/局数/跳点等，不复制报名与成绩） |
| DELETE | `/api/admin/tournaments/:id` | 204；只有 `draft / registering` 可硬删，其余 409（避免成绩断档，请改用取消） |
| GET | `/api/admin/tournaments/:id/matches/:matchId/results.csv` | text/csv，表头 `teamId,teamName,placement,kills`；无结果时导出录入模板 |
| POST | `/api/admin/tournaments/:id/matches/:matchId/results/import` | `{csv}` → StandingsView；整局替换，任一行非法 400 带行号 |
| POST | `/api/admin/matches/:matchId/results/:teamId/zero` | 判负置零（删除该队该局成绩）→ StandingsView |
| POST | `/api/admin/tournaments/:id/matches` | `{mapName}` → MatchView |
| POST | `/api/admin/matches/:id/results` | `{results: [{teamId, placement(1-20), kills}]}` → StandingsView |
| DELETE | `/api/admin/matches/:id` | 204 |

**段位枚举**：`rookie(菜鸟) / bronze(青铜) / silver(白银) / gold(黄金) / platinum(铂金) / diamond(钻石) / master(大师) / predator(猎杀)`，空串表示未填写；RP 已从接口与数据库中移除。

**赛事来源与模式**：`kind` = `official(官方) | community(社区)`；`mode` = `battle_royale(大逃杀，默认 20 队) | casual(娱乐，默认 4 队) | arena(竞技场，固定 2 队 3v3)`；`teamSize` 默认 3。列表接口支持 `?kind=` 与 `?mode=` 过滤。

`division` 取值 `elite|challenger|rookie`，省略时创建赛事按 `challenger`、PATCH 传空串回落到 `challenger`。改 `dropMode` 会清空已有选点顺位（下次打开跳点板按新模式重排）。

### 5.1 后台联动

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/stats` | 数据看板 |
| GET | `/api/admin/tournaments` | 全量赛事（含 draft / cancelled），供后台列表使用 |
| GET | `/api/admin/users?q=&limit=100` | `{items: AdminUserView[]}`，`q` 匹配用户名/邮箱/EA ID |
| PATCH | `/api/admin/users/:id` | `{username?, email?, eaId?, rankTier?, role?}` → AdminUserView；字段全部可选（rankTier 为 8 档枚举，RP 已移除）。改 `role` 仅超管可做，且不能改自己、不能把最后一名超管降级 |
| DELETE | `/api/admin/users/:id` | 204；仅超管。不能删自己、不能删最后一名超管；是某队队长且队里还有别人时 409 |
| GET | `/api/admin/teams?q=&limit=100` | `{items: TeamView[]}`，含成员与邀请码 |
| GET | `/api/admin/registrations?tournamentId=` | `{items: AdminRegistrationView[]}` |
| POST | `/api/admin/registrations/:id/actions` | `{action: disqualify\|withdraw\|restore, note?}` → AdminRegistrationView；取消资格/移出会释放名额并递补，恢复按容量转正或进候补 |
| POST | `/api/admin/registrations/actions` | `{ids:[], action, note?}` → `{items, failed}`；批量动作，单条失败不中断整批 |
| GET | `/api/admin/audit/filtered?actor=&action=&targetType=&from=&to=&limit=&offset=` | `{items,total,limit,offset}`；action 支持逗号多选与 `news.*` 前缀 |
| GET | `/api/admin/todos` | `{pendingApplications, todayTournaments, uncheckedTeams, matchesWithoutResults, tournaments}` |
| GET | `/api/admin/chat/messages?roomType=&q=&limit=&offset=` | `{items,total}`，含已删除（标记 deleted） |
| DELETE | `/api/admin/chat/messages/:id` | 204 后台撤回 |
| GET | `/api/admin/chat/mutes` | 禁言名单 |
| POST | `/api/admin/chat/mutes` | `{userId, minutes(1-10080), reason}` |
| DELETE | `/api/admin/chat/mutes/:userId` | 解除禁言 |
| GET | `/api/admin/chat/moderation-events?limit=` | 拦截记录（分类 + 60 字片段 + 命中词） |
| GET | `/api/admin/chat/blocklist` | 动态词库 |
| POST | `/api/admin/chat/blocklist` | `{word, category}` → 201 |
| DELETE | `/api/admin/chat/blocklist/:id` | 204 |
| GET | `/api/admin/chat/word-suggestions?limit=20` | `{items:[{word,count}]}` |
| GET | `/api/admin/chat/reports?status=&limit=&offset=` | 举报列表：`{id,messageId,roomType,roomId,messageSnippet,messageDeleted,messageAuthorName,reporterName,reason,reasonLabel,note,status,handledAt,createdAt}` + `total` |
| POST | `/api/admin/chat/reports/:id/actions` | `{action: dismiss\|delete_message\|mute_user, minutes?}` → 200 |
| GET | `/api/admin/penalties?type=&tournamentId=&limit=&offset=` | 判罚总账（取消资格/移出/置零/禁言） |
| POST | `/api/admin/penalties/:id/revoke` | 撤销判罚（留痕，不删除） |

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

## 5.2 注册防刷（v12）

| 机制 | 规则 | 失败表现 |
| --- | --- | --- |
| 图形验证码 | `GET /api/auth/captcha` 签发 5 位数字，一次性、5 分钟过期、最多答错 5 次 | 缺失/错误 → 400「验证码错误或已过期」 |
| 每 IP 日配额 | 默认 5 个/天（`SIGNUP_DAILY_LIMIT`，<=0 关闭） | 429「同一网络今天注册的账号已达上限」 |
| 接口限流 | 验证码 30/min，注册 5/min（按 IP + 路由） | 429 + `Retry-After` |
| 唯一性 | 用户名 / 邮箱大小写不敏感唯一 | 409 |

验证码实现见 `backend/internal/captcha`（SVG 由服务端渲染、无第三方依赖）。
本地联调可设 `CAPTCHA_DEV_CODE`：仍需先拿到有效 id，只是答案接受该固定值，方便端到端脚本；生产必须留空。

## 6. 计分规则（ALGS）

名次分：12 / 9 / 7 / 5 / 4 / 3 / 3 / 2 / 2 / 2 / 1 / 1 / 1 / 1 / 1 / 0 … 0（第 16-20 名 0 分）
击杀分：1 击杀 = 1 分（可设单局击杀上限）
同分顺位：总分 → 单局最高分 → 单局最高击杀 → 最近一局排名 → 队名
赛点制：某队在本局**开始前**已达门槛且本局吃鸡即夺冠，积分榜冻结。

## 7. 演示账号

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `referee` | `apexnexus2026` | 超级管理员（裁判） |
| `ops` / `ops2` | `apexnexus2026` | 管理维护员（能维护赛事/内容/用户资料，不能改角色、不能删用户） |
| `caster` | `apexnexus2026` | 主播 / 爱好者（organizer，可提交办赛申请并管理自己名下的赛事） |
| `wraith_king` | `apexnexus2026` | 玩家（Neon Wraiths 队长） |
| `catalyst_main` | `apexnexus2026` | 玩家（Iron Protocol 队长） |

角色优先级：`admin` > `maintainer` > `organizer` > `captain` > `player`。`captain` 是身份标记，队伍实权仍由 `teams.captain_id` 决定。

---

## v22 新增接口（审核 / 申请制 / 转会 / 雇佣兵）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/me/verify` | 登录 | 提交选手审核 `{note?}`；必填昵称/QQ/EA ID/段位/两张截图 |
| GET | `/api/admin/player-verifications?status=&limit=&offset=` | staff | 选手审核队列（pending 优先） |
| PATCH | `/api/admin/player-verifications/:id` | staff | `{status: approved\|rejected, note?}` 或 `{action: "request_info", note}`（保持 pending、必填备注、通知本人） |
| POST | `/api/teams/:id/applications` | 登录 | 申请入队 `{message?}` |
| GET | `/api/teams/:id/applications` | 队长 | 待审申请列表 |
| PATCH | `/api/teams/:id/applications/:appId` | 队长 | `{action: approve\|reject, note?}` |
| GET | `/api/me/team-applications` | 登录 | 我的入队申请 |
| GET | `/api/admin/team-applications?status=&limit=` | staff | 全量入队申请 |
| POST | `/api/admin/teams` | staff | 代建战队（指定 captainId，初始 approved） |
| PATCH | `/api/admin/teams/:id` | staff | 改资料/审核状态/审核备注 |
| DELETE | `/api/admin/teams/:id` | staff | 删队（级联清关联数据） |
| GET | `/api/transfers?limit=` | 公开 | 转会大厅（最近成功转会） |
| GET | `/api/transfers/pool?q=&limit=` | 登录 | 接受转会的选手池 |
| POST | `/api/transfers/offers` | 队长 | `{userId, message?}` 发起转会邀请 |
| GET | `/api/me/transfers` | 登录 | 我的转会收件箱 |
| POST | `/api/transfers/offers/:id/accept` | 登录 | 接受转会（事务换队 + 写记录） |
| POST | `/api/transfers/offers/:id/decline` | 登录 | 拒绝转会 |
| GET | `/api/admin/transfers?limit=` | staff | 后台转会流水 |

赛事创建/更新：`teamSize` 不再作为可配项（固定 3 人）；`division` 支持自定义（`all` 仅用于列表筛选）；`mercenaryEnabled` 控制雇佣兵。
反馈：`type=cheat` 时 `target` 必填。

---

## v23 新增接口（直播资料 / 雇佣兵 / 转会冷却 / 分析扩展 / 后台批量）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| PATCH | `/api/me` | 登录 | 新增 `livePlatform`（douyin/bilibili/douyu/空）与 `liveUrl`（http(s)，≤512） |
| GET | `/api/tournaments/divisions` | 公开 | 库里出现过的组别汇总 `{items:[{division,label,count}]}` |
| GET | `/api/teams/:id/mercenary-loans` | 队长 | 本队雇佣兵租借记录 |
| GET | `/api/me/mercenary-loans` | 登录 | 我的雇佣兵租借 |
| GET | `/api/admin/mercenary-loans` | staff | 后台租借流水 |
| POST | `/api/admin/bulk-delete` | staff | `{resource: users\|teams\|tournaments, ids[]}`（≤100）→ `{results,deleted,failed}` |
| POST | `/api/admin/users` | 维护员+ | 后台代建用户（默认 approved，建 admin 需超管） |

- 转会冷却：同一用户 30 天内最多 2 次成功转会，第 3 次 409。
- 雇佣兵生命周期：报名/签到成功后为「非本队成员的雇佣兵」建租借；赛事 finished/cancelled 时自动释放并通知；租借不写成员表、不占主力名额。
- 聊天词库：空表启动时写入 20 个默认敏感词（外挂/代练/炸鱼等）。
- 分析：track 采集脱敏 IP、地区码、设备、来源 host、UA；后台 report 增加 `regions/devices/referrers/ips`。

## v24 新增

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/tournaments/:id/mercenaries` | 公开 | 本场雇佣兵租借名单（在借优先、按队伍分组）；赛事不存在 404 |
| POST | `/api/admin/bulk-delete` | staff | `resource` 扩到 `registrations` / `news` / `feedback`（报名仅 draft/registering 且无成绩可硬删） |
| GET | `/api/admin/analytics?days=` | staff | 新增 `funnel{pageviews,sessions,registrations,rate}` 与 `regionPages[{region,path,count}]` |

- 快速冒烟：`cd frontend && API_BASE=http://127.0.0.1:48880/api npm run test:smoke`（只读 12 项，发布后先跑它）。

## v25 新增

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/teams/:id/leave` | 登录 | 队员退出战队（204；队长需先转让 409） |
| POST | `/api/teams/:id/dissolve` | 队长 | `{confirmName}` 注销战队（204；有任何未结束报名 409；会清成员/申请/邀请/跳点/租借/转会） |
| POST | `/api/admin/bulk-revoke` | staff | `{resource:"penalties", ids[]}` → `{results,revoked,failed}`（≤100） |
| GET | `/api/admin/audit/summary?days=&limit=` | staff | `{actors,actions,targets,total}` |
| GET | `/api/admin/audit/export.csv?days=` | staff | CSV 附件（超 2 万行带 `X-Audit-Export-Truncated: 1`） |
| GET | `/api/admin/feedback/:id` | staff | 反馈详情（含提交人 username/email） |
| GET | `/api/admin/backup` | staff | 裸 JSON 备份（九表；users 不含密码哈希） |
| POST | `/api/admin/restore` | 超管 | `{mode:"merge", data}` → `{inserted,skipped,note}`；单事务、只补缺失 |
| GET | `/api/admin/analytics?days=` | staff | 新增 `retention:{d1,d7}` 与 `regionRetention[{region,d1,d7,visitors}]` |

- 恢复请求体上限单独放宽到 20MB（其它 JSON 仍 1MB）。
- 备份/恢复不包含审计日志、判罚、通知与聊天/大厅/埋点：这些是事实流水，重放会搞乱「谁撤了什么」。
- 「我的办赛申请」入口已从赛事页移除（接口保留）。

## v26 新增（申诉 / ELO / 备份筛选）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/penalties/:id/appeals` | 登录 | `{reason,evidenceUrl?}` 申诉判罚；本人或该队队长，同一判罚重复申诉 409 |
| GET | `/api/me/appeals` | 登录 | 我的申诉 |
| GET | `/api/admin/appeals?status=&limit=&offset=` | staff | 申诉队列 |
| PATCH | `/api/admin/appeals/:id` | staff | `{action: approve\|reject, note?}`；通过会撤销原判罚 |
| POST | `/api/admin/bulk-approve` | staff | `{resource:"appeals", ids[]}` → `{results,approved,failed}` |
| GET | `/api/tournaments/:id/elo-standings` | 公开 | ELO 榜（仅 elo 模式，否则 400） |
| GET/POST | `/api/admin/backup` | staff | 可带 `tables`（逗号分隔、白名单十四张表）；旧的 `tournamentId` / `from` / `to` 保留兼容；裁剪时顶层平铺表数组 |
| POST | `/api/admin/restore` | 超管 | `dryRun:true` 只报差异（differences），否则 merge |
| POST/PATCH | `/api/admin/tournaments` | staff | 新增 `scoringMode`（algs/elo） |

- 审计 summary/CSV 用现查用户名（actorUsername），用户已删才回落 ID 前 8 位。
- ELO 本轮是「名次分」零和结算（P=0.5 中性，λ=0）；选手级八列数据接入后按 λ=0.42 启用表现分。
- 备份不含审计/判罚/通知/聊天/大厅/埋点与 elo 历史；恢复 merge 只补缺失、恢复用户生成随机密码。

## v27 新增（权限 / 站点设置）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/me/permissions` | 登录 | 当前角色生效权限键（player 返回空数组） |
| GET | `/api/admin/permissions` | staff | `{roles, permissions:[{key,label,group}], matrix}` |
| PATCH | `/api/admin/permissions` | permissions.manage | `{role, permission, allowed}`，改一格立即生效（30s 内缓存失效） |
| GET | `/api/public/settings` | 公开 | `{evoDomains, evoLock}`（无任何密钥，no-store） |
| GET | `/api/admin/settings` | staff | 同上 |
| PATCH | `/api/admin/settings` | settings.manage | `{evoDomains?:[], evoLock?:bool}`；域名支持 `*.suffix`，最多 50 |

- 默认矩阵：admin 全开；maintainer 无 backup.* / audit.export / settings / permissions；organizer 仅赛事+分析；captain/player 无。
- 权限键：backup.read/restore、audit.read/export、feedback.manage、appeals.manage、users/teams/tournaments/news/chat.manage、analytics.read、settings.manage、permissions.manage。
- 后端闸门：备份导出/恢复、审计查看/导出、反馈详情、批量操作按权限 403「没有该操作权限」。
- EVO 域名：后台可配（不再只能靠 evo.* 前缀），lock=false 时用户可切回其它皮肤；lock=true 时 EVO 域名下不可切。

## v28 新增（主题权限 / 玩家判罚 / 自动备份）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/me/penalties` | 登录 | 本人（或本人任队长的战队）判罚 + 最新申诉状态（none/pending/approved/rejected） |
| GET | `/api/admin/settings` | `theme.manage` | `{evoDomains,evoLock,backupDaily,backupKeep}` |
| PATCH | `/api/admin/settings` | 按字段 | EVO 字段要 `theme.manage`；备份字段要 `settings.manage`；`backupKeep` 1-30 |
| GET/POST | `/api/public/settings` | 公开 | 只回 `{evoDomains,evoLock}`，不暴露备份设置 |

- 权限新增 `theme.manage`（默认仅超管）：域名/主题与皮肤锁定由它控制，可单独授予合作伙伴/主播，不必给整站管理员；
- 后台菜单按 `/api/me/permissions` 显隐：没有对应权限的入口不出现；设置页 staff 可进，缺权限时只读并给出原因；
- 自动备份：开启后每小时检查，今天未备份才写 `uploads/backup/YYYY-MM-DD.json`（原子 rename），保留 N 天，写系统审计 `backup.auto`；
- 「我的判罚」在个人中心展示，可对未撤销、未申诉的判罚提交申诉。

## v29 新增（改密 / 自定义角色 / 全站备份 / ELO 归位）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| PATCH | `/api/me/password` | 登录 | `{currentPassword,newPassword}`；校验当前密码、≥8 位、不能与旧密码相同 |
| PATCH | `/api/admin/users/:id/password` | users.password | 后台重置任意用户密码，写审计与通知 |
| GET/POST | `/api/admin/roles` | staff / roles.manage | 角色列表（内置 + 自建）/ 新建 `{key,label,base,description}` |
| PATCH/DELETE | `/api/admin/roles/:key` | roles.manage | 改/删自建角色（内置不可删；仍有用户 409） |
| GET | `/api/admin/roles` | staff | 权限页角色列为动态角色对象 |

- 权限细分：applications.review、registrations.manage、users.password、tournaments.create/update/delete、teams.members、news.publish、chat.delete、feedback.read、appeals.read/review、roles.manage 等；旧键作别名整族展开（旧覆盖不失效）。
- 全站备份：14 张表、users 含 passwordHash（version 2）；恢复原样写回密码，恢复后可直接登录；旧 v1 备份回落随机密码。
- ELO 归位：录分即结算，不再作为赛事计分模式；选手卡片与积分选手榜显示 ELO；积分中心忽略 division 合并统计。
- 自建角色：base ∈ 五级内置，key 2-32 小写字母数字下划线；backend admin 准入走 AdminAccess（base=admin/maintainer 可进后台）。

## v30 新增

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/players/:id/elo-history?limit=20` | 最近 ELO 走势（默认 20、上限 50，升序，含 tournamentTitle） |

- 选手卡片显示 132×40 走势；上升 ember、下降 muted；无数据/请求失败不显示。
- 后台代建用户支持自建角色：key 形状校验 → 落库前查角色存在。

## v31 新增（审核要求补充 / 反馈备注 / 按表备份）

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| PATCH | `/api/admin/player-verifications/:id` | staff | 新增 `{action:"request_info", note}`：保持 pending、写 `verifyNote`（必填 ≤300）、通知本人（`player_verify_request`）；已通过/已驳回 409 |
| PATCH | `/api/admin/feedback/:id` | feedback.manage | `{status?, adminNote?}`（至少一个）；`adminNote` ≤500、写库、有值才通知提交人（`feedback_note`） |
| GET | `/api/admin/feedback/:id` | feedback.manage | 详情回包新增 `adminNote` |
| GET | `/api/admin/backup?tables=teams,users` | backup.read | 只导选中表（逗号分隔、白名单十四张表；空=全站；未选中的表回 `[]`，恢复时跳过）；`tournamentId` / `from` / `to` 保留兼容，前端不再用 |

- 审核「要求补充」不动 `verifiedAt` / `verifiedBy`（那不是审核结论），条目留在待审队列；选手重新提交（`POST /api/me/verify`）会清空 `verifyNote`，`GET /api/auth/me` 一直能读到它，个人资料页据此提示要补什么。
- 玩家自填的 `note` 不再落库：`verifyNote` 现在是「赛事组 → 选手」的单向通道，玩家写进同一列会覆盖审核员刚提的要求。
- 反馈列表直接回 `model.Feedback`（含 `adminNote`）、详情 `AdminFeedbackView` 也带 `adminNote`：列表与详情各序列化一次，两处都没 `omitempty`（空备注输出 `""`，与「没留过」一致）。
- 按表备份的恢复 merge 兼容部分文件：文件里出现哪几张表就恢复哪几张，缺的表跳过、`inserted/skipped` 里保持 0；只导报名/成员却没带父表时整份 409 并提示改用完整备份（父表缺失不做逐条重试）。
- 备份仍默认全站（十四张表），`tables` 只缩小范围、不放大权限：下载仍要 `backup.read`、恢复仍要 `backup.restore`。

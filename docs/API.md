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
| GET | `/api/tournaments?status=` | - | `{items: TournamentView[]}` |
| GET | `/api/tournaments/:id` | 可选 | `{tournament, registrations}` |
| GET | `/api/tournaments/:id/registrations` | - | `{items: RegistrationView[]}` |
| GET | `/api/tournaments/:id/standings` | - | StandingsView |
| GET | `/api/tournaments/:id/matches` | - | `{items: MatchView[]}` |
| GET | `/api/tournaments/:id/stream` | - | **SSE**：`event: standings` / `event: tournament` / `event: registration` / `event: match`，`data:` 为对应 JSON |
| POST | `/api/tournaments/:id/register` | 需（队长） | `{teamId}` → RegistrationView |
| POST | `/api/tournaments/:id/withdraw` | 需（队长） | 204，自动递补候补 |
| POST | `/api/tournaments/:id/checkin` | 需（队长） | → RegistrationView |
| GET | `/api/tournaments/:id/room-code` | 需 | `{roomCode}`，仅 CONFIRMED+已签到队员可见 |

TournamentView：`{id, slug, title, description, coverUrl, startsAt, checkinOpensAt, checkinClosesAt, maxTeams, format(points|match_point), matchPointThreshold, killsCapPerMatch, totalMatches, status(draft|registering|checkin|ongoing|finished|cancelled), confirmedCount, waitlistCount, registeredCount, roundsPlayed, champion?, roomCodeUnlocked, myRegistration?, createdAt}`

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

## 5. 管理员

| 方法 | 路径 | 请求体 |
| --- | --- | --- |
| POST | `/api/admin/tournaments` | `{title, description?, coverUrl?, startsAt(ISO), maxTeams?, format?, matchPointThreshold?, killsCapPerMatch?, totalMatches?, customPoints?[20], roomCode?}` |
| PATCH | `/api/admin/tournaments/:id` | `{status?, roomCode?, totalMatches?, matchPointThreshold?}` |
| POST | `/api/admin/tournaments/:id/matches` | `{mapName}` → MatchView |
| POST | `/api/admin/matches/:id/results` | `{results: [{teamId, placement(1-20), kills}]}` → StandingsView |
| DELETE | `/api/admin/matches/:id` | 204 |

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

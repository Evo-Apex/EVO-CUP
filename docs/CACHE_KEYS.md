# CACHE_KEYS — 缓存键形审计台账

> 波 P59 全量审计：读侧键构造 × 失效侧删除键逐命名空间对账。
> 审计背景：P58 套件首跑抓到 `nlist` 键形错配（读侧 `nlist:<uid>:<limit>`，
> 失效侧删 `nlist:<uid>`——列表缓存从未真正失效，全靠 5s TTL 兜底）。
> 本表是审计结论 + 后续改动的对账基准。**加新命名空间时同步更新本表。**

## 两种失效机制

| 机制 | 原理 | 键形要求 |
|---|---|---|
| **版本 Bump** | 读侧键含 `Version(ns)`，Bump 后旧版本键自然不可达 | 无——键形随便带后缀，版本一变全失效 |
| **精确删 / 前缀删** | Delete 精确键 / DeletePrefix 前缀 SCAN+DEL | 失效键必须是读侧键的**精确前缀**（前缀删要带尾冒号防越界） |

版本 Bump 系天然免疫键形错配；**错配只可能出在精确删/前缀删系**。

## 台账（10 个键族）

| 命名空间 | 读侧键 | 失效方式 | 判定 |
|---|---|---|---|
| `tlist` 赛事列表 | `tlist:<ver>:<status>:<scope>:<limit>:<offset>` | Bump(tlist) | ✅ 版本系 |
| `tdetail` 赛事详情 | `tdetail:<tid>` | Delete 精确 | ✅ |
| `tstand` 积分榜 | `tstand:<tid>` | Delete 精确 | ✅ |
| `points` 积分榜 | `points:<ver>:<name>` | Bump(points) | ✅ 版本系 |
| `site_stats` 首页统计 | `site_stats:<ver>` | Bump（赛事/战队变更顺带） | ✅ 版本系 |
| `teams` 战队列表 | `teams:<ver>:<limit>` | Bump(teams) | ✅ 版本系 |
| `tdetail2` 战队详情 | `tdetail2:<tid>:<viewer>` | DeletePrefix `tdetail2:<tid>:` | ✅ P42 修（viewer 尾段） |
| `nlist` 通知列表 | `nlist:<uid>:<limit>` | DeletePrefix `nlist:<uid>:` | ✅ **P58 修**（原删 `nlist:<uid>` 错配） |
| `nunread` 未读数 | `nunread:<uid>` | Delete 精确 | ✅ |
| （local 兜底） | 同上 | dropPrefix / delete | ✅ P58 同步修 |

## 写路径覆盖

- `nlist`/`nunread`：Notify（:82）/ MarkNotificationRead（:161）/ MarkAllNotificationsRead（:181）三处都调 `InvalidateNotifications` ✅
- `tdetail`/`tstand`：`InvalidateTournaments(tid)`（赛事写路径）
- `tdetail2`：`InvalidateTeams(tid)`（战队写路径）

## 回归保护

- `cache_key_test.go` `TestNotificationCacheKeyShape`：同包构造 local-only Cache，
  钉死三件事——失效删掉带 limit 后缀的列表键、删掉未读键、不误伤兄弟用户。
  P58 同款错配再犯即红。
- api-e2e 9.9 段：档1→档2→档3 连续读通知列表，「先读后写再读」顺序
  是缓存失效类 bug 的唯一现形路径（冒烟/旅程都是事件后首读，抓不到）。

## 历史

- **P58（v35.12.8）**：修 `nlist` 键形错配。排查链：curl 单跑通 → 套件顺序复现通 → 差异只剩「粉丝读过一次列表」→ 读侧/失效侧键形对不上。
- **P42**：修 `tdetail2` viewer 尾段——详情键加 viewerID 后精确 Delete 删不掉，改前缀删。与 P58 同族：键加尾段、失效侧没跟上。
- **P35**：缓存层诞生。`nlist` 错配与 `tdetail2` 错配都是那时种下。
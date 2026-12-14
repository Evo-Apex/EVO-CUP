# Apex 赛制与段位参考（v14 设计依据）

> 这份文档把「外部赛事规则」与「本产品参数」放在一起，避免以后改人数/段位时靠记忆。
> 外部信息采集时间：2026-12-11。链接均为公开来源，规则以 EA / ALGS 官方最新公告为准。

## 1. 大逃杀（Battle Royale）

| 项目 | 官方口径 | 本产品实现 |
| --- | --- | --- |
| 队伍数 | 20 支小队 | `mode=battle_royale` → `maxTeams` 默认 20（可 2–20 覆盖） |
| 每队人数 | 3 人（Trios），满编 60 人 | `teamSize=3`（固定） |
| 计分 | 名次分 + 击杀分；ALGS 赛事多为「赛点制」（先到阈值再吃鸡） | `format=match_point` + `matchPointThreshold`（默认 50）或 `points` |
| 局数 | 系列赛常为 6 局（视赛程） | `totalMatches` 默认 6（1–20） |
| 跳点 | 队伍按种子/抽签顺序选点 | `dropMode` 在创建赛事时设定：`random` / `algs` / `weak` |

来源：
- [ALGS Year 5 Official Rules (PDF)](https://assets.ctfassets.net/yiybmxu7wtzi/Li2yDzi59Mbo9ucfCIkvN/04a1c5c5e8930f187250e4a5ce5b9294/ALGS_Year_5_Official_Rules_v2_Clean.pdf)
- [Apex Legends Modes: Squad Sizes, Lobby Sizes（SenseOS）](https://senseos.gg/guides/apex-legends/modes-and-lobby-sizes) — Trios：3 人 / 20 队 / 60 人

## 2. 竞技场（Arenas，3v3）

| 项目 | 官方口径 | 本产品实现 |
| --- | --- | --- |
| 队伍数 | 2 支（3v3） | `mode=arena` → `maxTeams=2`（不允许超过 2） |
| 每队人数 | 3 人 | `teamSize=3` |
| 胜负 | 回合制，先拿足够回合；平局进入 Tiebreaker / Sudden Death | 目前用「局」为单位录名次（1/2），后续可加回合制扩展 |
| 计分 | 以回合胜负为主 | 先用现有名次分表（第 1 名 12 分、第 2 名 9 分），后续可切「回合分」 |

来源：
- [Introducing Arenas（EA）](https://forums.ea.com/blog/apex-legends-game-info-hub-en/introducing-arenas/9463564)
- [Arenas Mode — Apex Legends Guide（IGN）](https://www.ign.com/wikis/apex-legends/Arenas_Mode)

## 3. 娱乐模式（Casual）

官方没有统一的「4 队」娱乐赛制，这是本产品的社区玩法：

| 项目 | 本产品口径 |
| --- | --- |
| 队伍数 | 4 支（`mode=casual`，`maxTeams` 默认 4，最多 4） |
| 每队人数 | 3 人 |
| 典型玩法 | 混战、娱乐局、主播水友赛；跳点常用 `random` |
| 计分 | 默认积分制；也可以只记名次不记击杀 |

## 4. 段位（8 档）

| 枚举值 | 中文 | 说明 |
| --- | --- | --- |
| `rookie` | 菜鸟 | 新手 |
| `bronze` | 青铜 | 入门 |
| `silver` | 白银 | 基础运营 |
| `gold` | 黄金 | 有固定队 |
| `platinum` | 铂金 | 熟悉转点 |
| `diamond` | 钻石 | 有赛事经验 |
| `master` | 大师 | 高分段 |
| `predator` | 猎杀 | 各平台前 750 名 |

来源：
- [How Apex Legends Ranked works（EA Help）](https://help.ea.com/en/articles/apex-legends/ranked) — 段位分 IV–I 小段、RP 机制
- [Apex Legends Ranks in Order（Gametree）](https://gametree.me/blog/apex-ranked-system) — 8 个段位：Rookie → Apex Predator

> 备注：EA 在 2026 赛季路线图里提到用 Iron 取代 Rookie、并在铂金与钻石之间加入 Emerald。
> 本产品暂按用户确认的 8 档落地；真要跟进时，只需在 `model.RankTier` 加两个枚举值 +
> 前端 `lib/ranks.ts` 加两行，数据库列是字符串，不需要迁移。

## 5. 产品映射：赛事类型

| 维度 | 取值 | 谁可以设置 | 落到哪 |
| --- | --- | --- | --- |
| 来源 `kind` | `official` 官方 / `community` 社区 | staff 建赛默认 official；用户申请通过后自动 community | 列表筛选、详情徽章、后台审核 |
| 模式 `mode` | `battle_royale` / `casual` / `arena` | 建赛/编辑弹窗选择；社区申请里也要选 | 默认队伍数、每队人数、计分口径 |
| 跳点模式 `dropMode` | `random` / `algs` / `weak` | **仅主办方在建赛/编辑时设定**（跳点页只读） | 生成选点顺位 |

### 5.1 跳点模式为什么不让战队在页面上切

- 顺位是「赛前约定」的一部分，允许任何访问者切换等于让比赛规则可被观众改写；
- 后端虽然只在「还没有任何选点」时采纳 mode，但首个打开页面的人仍可能是路人；
- 现在统一为：主办方建赛时设定 → 跳点页只展示当前模式与规则说明 → 队伍只能按顺位选点。

## 6. 后续可扩展

- **回合制竞技场**：`arena` 增加 `roundsPerMatch`、`suddenDeath` 字段，计分改回合胜负；
- **6v6 混战 / Mixtape**：新增 `mode=mixtape`，`teamSize=6`、`maxTeams=2`；
- **赛点制细则**：`matchPointThreshold` 已具备，可增加「达到阈值后必须吃鸡」的判定与 UI 提示；
- **段位小段**：如果需要「钻石 II」这种粒度，加 `rankDivision` 字段即可，枚举不用改。

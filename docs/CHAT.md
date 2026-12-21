# 站内聊天系统（v15）

> 目标：让玩家在站内就能约训练、找队友、聊赛事，而不用跳去 QQ / 微信刷广告。
> 前提：**辱骂、政治敏感、色情、广告引流一律拦截**，不能让聊天区变成第二个没人管的群。

## 1. 频道设计

| 频道 | `roomType` | 谁能读 | 谁能写 |
| --- | --- | --- | --- |
| 世界频道 | `global` | 登录用户 | 登录用户（受禁言/频率限制） |
| 战队频道 | `team` | 登录用户可读 | 仅该战队成员 |
| 赛事频道 | `tournament` | 登录用户可读 | 已报名队伍成员 / 观战者 / 主办人 / staff |

`RoomID` 是 uuid 列：世界频道用固定全零 UUID（`model.GlobalRoomID`），
不能传空串 —— Postgres 会把空串当非法 uuid 直接报错（历史踩过这个坑）。

## 2. 发送链路（按顺序，任何一步失败都整条拒绝）

1. **登录**：401。
2. **房间校验**：`ResolveRoom` 决定该用户能不能在这个房间说话（团队/赛事权限），403 或 404。
3. **内容长度**：去空白后 1–200 字符。
4. **禁言**：`chat_mutes` 里未过期的记录 → 403「你已被禁言至 …」。
5. **频率**：服务层每人 10 条/分钟（内存滑动窗口）+ 路由层 10 条/分钟/IP。
6. **重复刷屏**：同一用户 60 秒内相同归一化文本第 3 次起 → 429。
7. **内容净化**：`internal/moderation.Check`：
   - 命中 → 写 `chat_moderation_events`（只存 60 字片段 + 分类）→ 400 `chat_blocked`；
   - 返回文案只说分类（「内容包含辱骂，已被拦截」），**不回显命中的词**，避免变成免费词库。
8. **落库 + 广播**：写入 `chat_messages`，通过 `events.Hub` 以 `chat:<roomType>:<roomID>` 为键推送
   `chat.message`；删除推 `chat.deleted`。

## 3. 净化规则（`backend/internal/moderation`）

- **归一化**：全角→半角、小写、去零宽字符、去掉汉字之间的空格与常见分隔符、连续重复字折叠、leetspeak 映射（0→o、1→i、3→e、4→a、5→s、7→t…）。
  这样 `傻 逼`、`傻.逼`、`傻傻逼逼`、`ＳＢ`、`f u c k` 都会命中。
- **分类与优先级**：`political > sexual > insult > spam`，命中即拦，一次只报最高优先级分类。
- **词表口径**：
  - 辱骂：常见中文脏话及其变体、拼音缩写（sb / nmsl / cnm）、英文脏话（整词匹配，避免 `shift` 命中 `shit`）；
  - 政治敏感：只收明确的政治口号、领导人姓名/职务组合、分裂/颠覆类表述；**不收**「政治」「政府」「国家」这类正常词；
  - 色情：明确涉黄词；
  - 广告：加微信/QQ + 号码、代练/卖号/刷分、短链接堆叠。
- **误伤控制**（有单测钉死）：`猎杀`（段位）、`我杀了 5 个`、`大师赛`、`政治正确`、`shift 键` 都不拦。

> 词表是「宁缺毋滥 + 可维护」的取舍：漏拦一条比误杀一个正常玩家代价小，
> 所以只收高置信度词，剩下的靠后台拦截记录人工复盘补词。

## 3.5 动态词库（运营补词，不用发版）

静态词表在 `internal/moderation/words.go`，运营补的词进 `chat_blocklists` 表：

- 发送时先跑静态词表，未命中再对「归一化文本」跑动态词（`moderation.MatchWords`），语义完全一致；
- 动态词有 60 秒进程内缓存：多实例下最坏 60 秒生效延迟，换来每条消息不查库；
- 后台「词库」tab 可以增删，右侧「候选词」来自拦截记录里命中的高频词（`chat_moderation_events.matched`），点一下就能加入；
- 词长 2–24 字，分类只允许 insult/political/sexual/spam；删除动态词不会影响静态基线。

## 4. 后台治理（`/admin/chat`）

| 能力 | 接口 | 说明 |
| --- | --- | --- |
| 消息检索 | `GET /api/admin/chat/messages?roomType=&q=&limit=&offset=` | 含已删除（标记 deleted），可按频道与关键词过滤 |
| 删除消息 | `DELETE /api/admin/chat/messages/:id` | 软删除，保留 `deleted_at / deleted_by` 便于追责 |
| 禁言 / 解除 | `POST /api/admin/chat/mutes`、`DELETE /api/admin/chat/mutes/:userId` | 1–10080 分钟，续期覆盖；原因写入记录 |
| 拦截记录 | `GET /api/admin/chat/moderation-events` | 分类 + 60 字片段 + 命中词，用于补词表 |
| 动态词库 | `GET/POST/DELETE /api/admin/chat/blocklist` | 运营补词，60 秒生效 |
| 候选词 | `GET /api/admin/chat/word-suggestions` | 按命中频次倒序，一键加入词库 |

所有后台写操作都会走 `AuthorizeTournamentAdmin` 并写审计（`chat.mute` / `chat.delete`）。

## 5. 已知取舍 / 下一步

- 词表是静态的，命中记录只做人工复盘；下一步可以按「拦截记录 Top 词」自动生成候选词表。
- 私聊（DM）没做：需要好友关系与更细的权限，先用战队频道替代。
- 图片/表情没做：聊天只发纯文本，避免再开一条上传与内容审核链路。
- 消息保留：当前不自动清理；量大之后按 90 天滚动删除（或冷表归档）。
- 多实例：`events.Hub` 是进程内广播，多实例部署时聊天需要换 Redis Pub/Sub（与赛事 SSE 同一个改造点）。

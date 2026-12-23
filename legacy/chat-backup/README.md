# 站内聊天 & 后台聊天治理 —— 独立备份

PR#11（`fix/remove-chat`，head `c09c18e`「社区：移除站内聊天和后台聊天治理」，
服务端合并为 `0bd044b`）把站内聊天整套摘掉了。爸爸决定**留底**：
这个文件夹是移除前的完整原样副本 + 全量变更补丁，随时可以整套还原。

- 基线树：`a034d13`（merge: PR#10 金属杯）
- 移除提交：`c09c18e`（37 files，+55 / −9247）
- 备份抽取：`legacy/chat-backup/` ← `git show a034d13:<path>` 原样导出

## 目录结构（= 原始仓库路径）

```
legacy/chat-backup/
├── backend/internal/httpapi/chat_handlers.go        # 8 条 /api/chat/* 路由的 handler
├── backend/internal/moderation/moderation.go        # 聊天内容审核（屏蔽词过滤）
├── backend/internal/moderation/moderation_test.go
├── backend/internal/moderation/words.go             # 屏蔽词库
├── backend/internal/service/chat.go                 # 消息/撤回/SSE stream/presence/未读
├── backend/internal/service/chat_blocklist.go       # 用户级屏蔽名单
├── backend/internal/service/chat_blocklist_test.go
├── backend/internal/service/chat_lexicon_seed.go    # 屏蔽词种子
├── backend/internal/service/chat_lexicon_seed_test.go
├── backend/internal/service/chat_mention_test.go    # @提及
├── backend/internal/service/chat_report.go          # 消息举报
├── backend/internal/service/chat_report_test.go
├── backend/internal/service/chat_test.go
├── docs/CHAT.md                                     # 聊天系统设计文档
├── frontend/src/admin/pages/Chat.tsx                # 后台「聊天治理」页
├── frontend/src/features/chat/ChatPanel.tsx         # 前台聊天面板
├── frontend/src/features/chat/useChat.ts            # 聊天 hook（SSE/收发）
├── frontend/src/features/chat/useUnread.ts          # 未读角标
├── frontend/src/pages/Chat.tsx                      # 前台 /chat 页面
└── changes.patch                                    # PR#11 全量 diff（37 文件）
```

## 数据库：没删，数据还在

PR#11 **只删代码不删表**——`Migrate` 里聊天六件套（消息 / 禁言 / 审核事件 /
屏蔽词库 / 举报）的表结构注释都原样保留（见 changes.patch 中
`backend/internal/database/db.go` 的改动），历史消息外键清理逻辑也在。
还原时**不需要任何迁移**，接上代码历史数据直接回来。

## 被改动（非删除）的接线文件——还原时按此清单回填

`changes.patch` 里有全部逐行 diff，涉及：

| 文件 | 被移除的聊天逻辑 |
|---|---|
| `backend/internal/httpapi/router.go` | `chats := &chatHandler{...}` + 8 条 `/api/chat/*` 路由 + 后台聊天治理路由 |
| `backend/internal/service/permission.go` | `PermChatDelete`（chat.delete）/ `PermChatManage`（chat.manage 旧版别名）两个权限键、目录项、别名映射、maintainer 默认集 |
| `backend/internal/service/admin.go` | 管理员视角的聊天相关动作 |
| `backend/internal/httpapi/team_handlers.go` | 队伍接口里的聊天联动 |
| `backend/internal/httpapi/admin_penalty_handlers.go` | 判罚页的聊天处罚项 |
| `backend/internal/service/notification.go` | 聊天通知联动 |
| `backend/internal/service/permission_test.go` | 两个权限键的测试断言 |
| `backend/internal/database/db.go` | 仅注释改写（表保留） |
| `frontend/src/App.tsx` | `ChatPage` lazy import + `<Route path="chat">` |
| `frontend/src/admin/AdminApp.tsx` | `Chat` import + 导航「聊天治理」条目 + `/admin/chat` 路由 + 判罚记录 nav 的 chat.delete 权限键 |
| `frontend/src/admin/pages/Appeals.tsx` / `Penalties.tsx` / `Users.tsx` | 页面内聊天举报/禁言/未读入口 |
| `frontend/scripts/api-e2e.mjs` | 聊天接口端到端用例 |
| `docs/ADMIN_ROADMAP.md` / `docs/API.md` / `docs/announcement-newcomer-guide.md` | 文档中的聊天章节 |

## 还原步骤

1. **文件归位**（19 个删除文件，路径一一对应）：

   ```bash
   cd legacy/chat-backup
   for f in $(find backend frontend docs -type f); do
     mkdir -p "../../$(dirname "$f")"
     cp "$f" "../../$f"
   done
   ```

   或者直接从 git 历史取（`a034d13` 在改写链之前，永远有效）：

   ```bash
   git checkout a034d13 -- \
     backend/internal/httpapi/chat_handlers.go \
     backend/internal/moderation \
     'backend/internal/service/chat*.go' \
     docs/CHAT.md \
     frontend/src/admin/pages/Chat.tsx \
     frontend/src/features/chat \
     frontend/src/pages/Chat.tsx
   ```

2. **接线回填**：按上表对照 `changes.patch` 手工回补（19 个文件，
   也可 `git apply -R` 只挑接线文件的块——注意 PR#12/#13 已合入，
   `AdminApp.tsx`、`router.go` 等三方位置有变化，建议手工按语义回填）。
3. **数据库**：零操作，表和历史数据都在。
4. **验证**：

   ```bash
   cd backend && go build ./... && go test ./internal/service/ -run Chat
   cd ../frontend && npx tsc --noEmit
   ```

## 备注

- PR#13（商城）合并时其分支还带着旧基线的 `/admin/chat` 路由行，
  合并解冲突时已按「聊天已移除」口径裁掉；本备份不受影响。
- 权限键口径：`chat.delete`（撤回任意消息）+ `chat.manage`（旧版粗键，
  别名映射到 chat.delete）。还原后若后台权限矩阵要展示，两键都要回
  `permission.go` 的目录与 maintainer 集。
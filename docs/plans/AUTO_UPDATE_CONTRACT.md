# ApexNexus 自动更新 · 组件间契约（v1 冻结）

> 状态：**FROZEN**。五个组件（CI / Compose / 后端 / Updater / 前端）各自独立施工，
> 一切跨组件约定以本文件为准。改契约 = 改本文件 + 通知所有维护方。
> 设计背景与评审记录见本文末尾「决策记录」。

## 0. 架构总览

```
 GitHub (v* tag)
   └─ release.yml ──build──▶ ghcr.io/ytmour/apexnexus-api:vX.Y.Z  (+sha-, +latest)
        │                   ghcr.io/ytmour/apexnexus-web:vX.Y.Z
        └──────────────────▶ release.json (Release Asset)
                                     │ ①check（Updater 持 GH 只读凭据拉取）
 服务器宿主 ┌────────────────────────▼─────────────────────┐
 │  apexnexus-updater (systemd, 独立用户, 不碰 docker.sock)  │
 │   · Unix Socket: /run/apexnexus-updater/updater.sock      │
 │   · 状态目录:   /var/lib/apexnexus-updater/                │
 │   · 配置:       /etc/apexnexus-updater/config.env          │
 └───────▲───────────────────────────────────────────────────┘
         │ ②socket JSON-lines（HMAC 签名）  ※compose 只挂 socket 文件进 api 容器
   apexnexus-api 容器 ──③HTTP──▶ 管理员浏览器
         GET/POST /api/admin/update/{check,apply,status}
```

核心不变量：

1. **api 容器内没有 docker.sock、没有源码、没有 GH token。** 只有 Updater 有。
2. **`.env` 是唯一的镜像指针真值。** 回滚 = 恢复 `.env` 里的四个镜像变量。
3. **tag 是给人看的，digest 是真值。** pull 之后必须比对 digest。
4. **apply 是异步 job。** api 在 Updater recreate 自己之前就把 job_id 交回浏览器。

## 1. 版本号与构建注入

### 1.1 版本来源

- 版本号 = git tag `vX.Y.Z`（semver，`github.ref_name` 去掉 `v` 后写入）。
- CI 注入两个 build-arg：`APP_VERSION`（如 `1.4.0`，dev 构建为 `dev`）、`GIT_SHA`（短哈希 7 位）。

### 1.2 backend/Dockerfile 注入方式

```dockerfile
ARG APP_VERSION=dev
ARG GIT_SHA=unknown
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w \
      -X main.appVersion=${APP_VERSION} -X main.gitSHA=${GIT_SHA}" \
      -o /out/apexnexus-api ./cmd/api
ENV APP_VERSION=${APP_VERSION} GIT_SHA=${GIT_SHA}
```

### 1.3 后端读取优先级

`config.Load()` 新增 `Version` / `GitSHA` 字段：**ldflags 变量 > 环境变量 APP_VERSION / GIT_SHA > "dev" / "unknown"**。
（main.go 里 ldflags 变量非空时覆盖 env 读到的值，再塞进 Config。）

### 1.4 `/api/health` 响应扩展（Updater 回滚判定依赖 version 字段）

```json
{"data": {"status": "ok", "time": "...", "version": "1.4.0", "git_sha": "a1b2c3d"}}
```

## 2. release.json Schema（发布清单）

发布位置（双写，manifest job 负责）：

- **主**：GitHub Release Asset，URL 形如
  `https://github.com/<owner>/<repo>/releases/download/<tag>/release.json`
- **备**：orphan 分支 `manifest` 根目录固定覆盖写：
  `https://raw.githubusercontent.com/<owner>/<repo>/manifest/release.json`

`RELEASE_MANIFEST_URL` 默认指向主位置（Updater 配置项，可切备用）。

```jsonc
{
  "schema": 1,
  "version": "1.4.0",                  // 不含 v 前缀
  "tag": "v1.4.0",
  "commit": "a1b2c3d4e5f6...",          // 完整 40 位
  "commit_short": "a1b2c3d",
  "published_at": "2026-12-22T08:00:00Z",
  "api_image": "ghcr.io/ytmour/apexnexus-api",
  "web_image": "ghcr.io/ytmour/apexnexus-web",
  "api_tag": "1.4.0",                  // 与 image 拼成完整引用；.env 里存 tag 形式
  "web_tag": "1.4.0",
  "api_digest": "sha256:...",          // buildx outputs 直接采集
  "web_digest": "sha256:...",
  "requires_db_migrate": true,          // 见 2.1
  "migrations_added": ["0036_xxx.sql"], // 两个 tag 之间 backend/migrations/ 新增的 .sql
  "changelog": "## What's changed\n- ..."
}
```

### 2.1 requires_db_migrate 判定（CI 算，服务器不猜）

```bash
PREV=$(git describe --tags --abbrev=0 "${TAG}^" 2>/dev/null || true)
if [ -n "$PREV" ]; then
  ADDED=$(git diff --name-only "$PREV" "$TAG" -- backend/migrations | grep '\.sql$' || true)
fi
# ADDED 非空 → requires_db_migrate=true，同时写入 migrations_added 数组
```

## 3. Compose 改造（docker-compose.yml）

api / web 去掉 `build:`，改镜像变量；其余（healthcheck、restart、卷、depends_on、uploads-init）**原样保留**。

```yaml
  api:
    image: ${API_IMAGE:-ghcr.io/${GHCR_OWNER:-ytmour}/apexnexus-api:${API_TAG:-latest}}
    # ... environment 追加：
    #   APP_VERSION: ${APP_VERSION:-dev}
    #   GIT_SHA: ${GIT_SHA:-unknown}
    #   UPDATER_SOCKET: ${UPDATER_SOCKET:-/run/apexnexus-updater.sock}
    #   UPDATE_HMAC_SECRET: ${UPDATE_HMAC_SECRET:-}
    # 追加 group_add（对齐宿主 socket 的组，容器内进程 uid 10001 才能 connect）：
    #   group_add: ["${UPDATER_GID:-999}"]
    volumes:
      - apexnexus-uploads:/app/uploads
      # 只挂 socket 文件，不挂 docker.sock —— DoD 红线
      - ${UPDATER_SOCK_HOST:-/run/apexnexus-updater/updater.sock}:/run/apexnexus-updater.sock

  web:
    image: ${WEB_IMAGE:-ghcr.io/${GHCR_OWNER:-ytmour}/apexnexus-web:${WEB_TAG:-latest}}
    # ports / depends_on 不变
```

本地无 Updater 开发时 socket 不存在 → docker 会建同名目录/文件失败？不会：`UPDATER_SOCK_HOST` 指向不存在路径时 compose 创建**目录**挂载，api 里表现为一个空目录，后端检测 `SOCKET` 路径是 socket 才用，否则 check 接口返回 503 `updater_unavailable`。**开发模式另用 `docker compose -f docker-compose.dev.yml`（build 段 override），不改主文件。**

### 3.1 frontend/nginx.conf 缓存头（CI agent 顺手加）

```nginx
location = /index.html          { add_header Cache-Control "no-cache"; }
location /assets/               { add_header Cache-Control "public, max-age=31536000, immutable"; }
```

## 4. 服务器 .env 新增变量（全部只存服务器本地）

```dotenv
# ---- 镜像指针（Updater 写，人工也可改）----
API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.3.0
WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.3.0
PREV_API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.2.0   # 仅回滚参考，Updater 维护
PREV_WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.2.0
GHCR_OWNER=ytmour

# ---- Updater 对接 ----
UPDATER_SOCKET=/run/apexnexus-updater.sock           # 容器内路径（固定）
UPDATER_SOCK_HOST=/run/apexnexus-updater/updater.sock # 宿主路径
UPDATER_GID=999                                      # 宿主 updater 组 gid
UPDATE_HMAC_SECRET=<openssl rand -hex 32>
RELEASE_MANIFEST_URL=https://github.com/<owner>/<repo>/releases/latest/download/release.json
APP_VERSION=1.3.0        # 仅供展示；真值以容器内二进制为准
GIT_SHA=a1b2c3d
```

敏感项原则：`POSTGRES_PASSWORD / JWT_SECRET / BOOTSTRAP_ADMIN_* / UPDATE_HMAC_SECRET`
只存在于服务器 `.env` 与 `/etc/apexnexus-updater/config.env`，**永不入库**（`.gitignore` 已挡 `.env`）。

## 5. Updater Socket 协议（JSON-lines over UDS）

### 5.1 传输

- Unix domain socket，**一行一条 JSON，LF 结尾**，单条上限 64 KB，读完一行即回一行。
- 请求→响应严格 1:1（同一连接串行）。

### 5.2 签名

```text
sig = hex(HMAC_SHA256(secret, op + "\n" + (job_id || "-") + "\n" + ts + "\n" + nonce))
```

- `ts`：Unix 毫秒；容差 ±60s。
- `nonce`：16 字节 hex；Updater 维护 LRU（1024 条）防重放。
- secret 为空（未配置）→ Updater 拒绝所有签名请求（**fail-closed**），只信本机 CLI。

### 5.3 操作

```jsonc
// ① 查更新（Updater 拉 manifest，5 分钟缓存；对比 .env 当前 tag 与远端 version）
{"op":"check","ts":1734854400000,"nonce":"...","sig":"..."}
// → {"ok":true,"op":"check","data":{
//      "current_version":"1.3.0","current_commit":"...",
//      "latest_version":"1.4.0","has_update":true,
//      "changelog":"...","requires_db_migrate":true,"migrations_added":["0036_x.sql"],
//      "published_at":"...","target_api_image":"ghcr.io/.../apexnexus-api:1.4.0",
//      "target_web_image":"ghcr.io/.../apexnexus-web:1.4.0",
//      "manifest_cached_at":"..."}}

// ② 触发更新（异步；校验 confirm_migration；落盘 job 后立即返回，不等执行）
{"op":"apply","confirm_migration":true,"ts":...,"nonce":"...","sig":"..."}
// → {"ok":true,"op":"apply","job_id":"20261222-080000-a1b2c3d"}
// 拒绝码：E_BUSY(已有 job) / E_CONFIRM_REQUIRED(requires_db_migrate 但 confirm_migration≠true)
//         / E_VERSION_MISMATCH(可选：请求带 target_version 与缓存 manifest 不符) / E_BADSIG

// ③ 查状态（幂等，随时可查；job_id 缺省 = 最近一个 job）
{"op":"status","job_id":"20261222-080000-a1b2c3d","ts":...,"nonce":"...","sig":"..."}
// → {"ok":true,"op":"status","data":{
//      "job_id":"...","state":"waiting_healthy","failure_class":null,
//      "started_at":"...","updated_at":"...","deadline_at":"...",
//      "target":{"api_image":"...:1.4.0","web_image":"...:1.4.0","version":"1.4.0"},
//      "previous":{"api_image":"...:1.3.0","web_image":"...:1.3.0","version":"1.3.0"},
//      "logs":[{"ts":"...","level":"info","msg":"docker compose pull api web 完成"}]}}

// ④ 手动回滚（扩展位：回到 last_good.env 并重建）
{"op":"rollback","ts":...,"nonce":"...","sig":"..."}
// → {"ok":true,"op":"rollback","job_id":"..."}
```

统一错误信封：`{"ok":false,"op":"...","error":{"code":"E_BUSY","message":"..."}}`

### 5.4 状态机（state 字段取值）

```
queued → pulling → digest_verifying → dumping → recreating
       → waiting_healthy → version_checking → healthy            ✅ 终态
任意执行态 --失败--> rolling_back → healthy(附 rolled_back=true)   ✅ 终态
rolling_back 也失败 → failed                                      ✅ 终态
```

`failure_class` 六选一：`manifest_error` / `pull_failed` / `digest_mismatch` /
`health_timeout` / `version_mismatch` / `compose_error`。

日志脱敏规则：只记操作语义与镜像引用，**不 dump .env 全文、不记 secret、digest 截前 19 位**。

## 6. Updater 进程规格（tools/updater，独立 Go module，零第三方依赖）

### 6.1 文件布局（服务器）

```
/etc/apexnexus-updater/config.env          # 配置（root:updater 0640）
/var/lib/apexnexus-updater/
  ├── state.json                           # 当前/最近 job 状态（tmp+rename 原子写）
  ├── last_good.env                        # 回滚锚点：API_IMAGE/WEB_IMAGE 两行
  ├── history/                             # 每个完成 job 一份 state 快照
  ├── dumps/                               # pg_dump 快照（升级前，保留 3 份）
  └── lock/                                # mkdir 式 job 锁
/run/apexnexus-updater/updater.sock        # root:updater 0660
```

### 6.2 config.env

```dotenv
COMPOSE_DIR=/opt/apexnexus
COMPOSE_FILE=docker-compose.yml
COMPOSE_BIN=docker
SOCKET_PATH=/run/apexnexus-updater/updater.sock
STATE_DIR=/var/lib/apexnexus-updater
RELEASE_MANIFEST_URL=https://github.com/<owner>/<repo>/releases/latest/download/release.json
UPDATE_HMAC_SECRET=<与 .env 一致>
GHCR_USER=ytmour
GHCR_TOKEN=<packages:read PAT，私有库拉镜像 + 私有库拉 manifest 用>
API_HEALTH_URL=http://127.0.0.1:48880/api/health
HEALTH_TIMEOUT=120s
DUMP_KEEP=3
```

### 6.3 apply 执行流水线（伪码）

```text
1  flock(lock)                                   → E_BUSY
2  读 .env → last_good.env 写入当前两行            （先锚点后动手）
3  state=queued，立即回 job_id                     ← socket 响应在这里发出
--- 以下异步 goroutine ---
4  state=pulling    docker compose pull api web（GHCR_TOKEN 走 docker login 或 credential helper）
5  state=digest_verifying
   docker image inspect 取 RepoDigests，与 manifest digest 比对 → digest_mismatch
6  state=dumping    docker compose exec -T postgres pg_dump -U apex -d apexnexus -Fc > dumps/<job>.dump
   （失败只 warn 不中断，failure_class 不置位）
7  state=recreating 改写 .env 两行（tmp+rename）→ docker compose up -d --no-deps api web
8  state=waiting_healthy 轮询 API_HEALTH_URL 至 deadline（HEALTH_TIMEOUT）→ health_timeout
9  state=version_checking GET health 的 version == manifest.version → version_mismatch
10 state=healthy    旧 job 快照入 history/，锁释放
失败分支：4-9 任一步失败 → rolling_back：恢复 last_good.env → up -d --no-deps api web
   → 再走 8-10 → healthy 且 rolled_back=true；再失败 → failed
```

### 6.4 systemd unit（deploy/apexnexus-updater.service）

```ini
[Unit]
Description=ApexNexus host updater
After=network-online.target docker.service
Wants=docker.service

[Service]
User=updater
Group=updater
SupplementaryGroups=docker
EnvironmentFile=/etc/apexnexus-updater/config.env
ExecStart=/usr/local/bin/apexnexus-updater -config /etc/apexnexus-updater/config.env
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=/var/lib/apexnexus-updater /run/apexnexus-updater

[Install]
WantedBy=multi-user.target
```

> `docker` 组进 SupplementaryGroups 是为了 compose 子进程；updater 自身只认 config.env，
> 不给它任何 docker.sock 之外的特权。install.sh 负责建用户/组/目录/`docker login ghcr.io`。

## 7. 后端接口规格（backend/internal/httpapi/update_handlers.go + internal/updateclient）

全部挂在现有 `admin` 组（authRequired + adminOnly），响应走 `respondOK` 信封 `{"data":...}`。

### 7.1 `GET /api/admin/update/check`

- updateclient 连 `UPDATER_SOCKET` 发 `op=check`；socket 不存在/非 socket → 503
  `{"code":"updater_unavailable"}`；E_BADSIG → 500 `updater_auth`（配置错了要吼出来）。
- 成功透传 Updater data：

```json
{"data":{"current_version":"1.3.0","latest_version":"1.4.0","has_update":true,
 "changelog":"...","requires_db_migrate":true,"migrations_added":["0036_x.sql"],
 "published_at":"...","target_api_image":"...","target_web_image":"..."}}
```

### 7.2 `POST /api/admin/update/apply`

- Body：`{"target_version":"1.4.0","confirm_migration":false}`。
  - `target_version` 缺省 = 最近一次 check 缓存的 latest（handler 内存缓存 5 分钟即可）；
  - `requires_db_migrate=true` 且 `confirm_migration≠true` → 409 `{"code":"confirm_required","data":{"migrations_added":[...]}}`（**后端也要挡一层**，不依赖 Updater）。
- 转发 `op=apply` → 202 `{"data":{"job_id":"...","state":"queued"}}`；E_BUSY → 409 `job_running`。

### 7.3 `GET /api/admin/update/status?job_id=`

- 透传 Updater status data。job_id 缺省取最近 job。

### 7.4 updateclient（internal/updateclient/client.go）

- 纯 stdlib：`net` + `unix` 连接用 `golang.org/x/net`？——**不引入**：用
  `github.com/gin-gonic/gin` 已有的依赖树里找，没有就 `net.Dial("unix", path)`（Go 原生支持）。
  ✅ `net.Dial("unix", ...)` 就是 stdlib，零新增依赖。
- 接口：`Check(ctx) (CheckResult, error)` / `Apply(ctx, targetVersion string, confirm bool) (jobID string, err error)` / `Status(ctx, jobID string) (JobState, error)`；错误类型带 `Code` 字段映射 E_*。
- 签名逻辑与 Updater 侧同 5.2（抽到两个包各自一份小函数 + 契约注释互指，避免共享包耦合）。

## 8. 前端规格（frontend/src/admin/pages/Update.tsx）

- 路由 `/admin/update`，AdminApp nav 项「版本更新」，icon `Rocket`（lucide），
  `allow: ["admin"]`，perm 沿用 admin 组门槛（v1 不新增 perm 字符串）。
- 照抄 Backup.tsx 的 AdminKit 风格（PageHeader/Panel/PanelHead/Badge/Button/toast）。
- 交互状态机：
  1. 进入页面 `useQuery(["admin-update-check"])` 拉 check（staleTime 60s）；
     显示 current/latest/changelog/migrations_added/requires_db_migrate。
  2. 「检查更新」按钮手动刷新；`has_update=false` → 显示已是最新。
  3. 「开始更新」→ requires_db_migrate 时弹确认框列出 migrations_added
     （二次确认输入 `UPDATE`，照 RESTORE_PHRASE 模式）→ POST apply → 拿 job_id。
  4. 拿到 job_id 后 `useQuery(["admin-update-status",job_id])` 每 2s 轮询；
     **网络错误 / 502 / 404 一律视为"仍在进行"**（web 与 api 容器正在被换），
     连续失败超过 180s 才显示 failed + 「重试查询」。
  5. `state=healthy` → sonner toast「更新完成」+ 页面顶部横幅提示刷新；
     `rolled_back=true` → 红色横幅显示 failure_class 与日志尾部；
     `failed` → 红色横幅 + 完整日志。
  6. 日志面板：折叠展示 state.logs（时间 + level + msg），auto-scroll。
- API 客户端用 `@/lib/api` 的 `api` 对象与 `qk`，类型加进 `lib/types.ts`。

## 9. CI release.yml 规格（.github/workflows/release.yml）

- 触发：`on: push: tags: ["v*"]` + `workflow_dispatch`（input: tag，手动补发）。
- `permissions: contents: write, packages: write`；`concurrency: release-<tag>` 不取消。
- Job 结构（三个 job）：
  - `api` / `web` 并行：docker/setup-buildx + docker/metadata-action +
    **docker/build-push-action**，`cache-from/to: type=gha`，
    tags：`<ver>`、`sha-<short>`、`latest`（仅默认分支 tag 时）；
    `outputs: digest` / `imageid` 直接采集；
    build-args：`APP_VERSION=${{ steps.meta 去 v }}`、`GIT_SHA=${{ github.sha 短 }}`；
    context 分别 `./backend`、`./frontend`。
  - `manifest`（needs: api, web）：汇总 outputs 写 release.json（2.1 算迁移标志），
    `gh release create $TAG release.json`（Release 不存在则先 create draft→publish），
    并推 `manifest` orphan 分支覆盖 release.json。
- 镜像名全程 `${{ github.repository_owner }}` / 仓库名推导，**不硬编码**：
  `ghcr.io/${{ github.repository_owner }}/apexnexus-api`（owner 小写化 `${OWNER,,}`）。

## 10. 组件写入边界（施工分工，防互踩）

| Agent | 写入范围 | 交付 |
|---|---|---|
| ci-compose | `.github/workflows/release.yml`、`docker-compose.yml`、`docker-compose.dev.yml`、`.env.example`、`frontend/nginx.conf` | CI + compose 切换 |
| backend | `backend/**`（main.go、config、router.go、update_handlers.go、internal/updateclient/**） | 三接口 + 版本注入 + health 扩展 |
| updater | `tools/updater/**`（独立 go.mod，纯 stdlib）+ `deploy/`（unit、install.sh） | Updater 守护进程 |
| frontend | `frontend/src/**`（Update.tsx、AdminApp.tsx、api.ts、types.ts） | 管理后台页面 |
| docs | `docs/**`（AUTO_UPDATE.md、DEPLOY.md 增补） | 设计文档 + 运维手册 |

契约文件本身只许 lead 改。

## 11. DoD 验收清单

- [ ] 推 `v*` tag → GHCR 出 api/web 双镜像（三套 tag）+ Release Asset release.json + manifest 分支
- [ ] 服务器无源码：`docker login ghcr.io`（packages:read PAT）→ `docker compose pull api web && docker compose up -d --no-deps api web` 全通
- [ ] `/api/health` 带 version；`/api/admin/update/{check,apply,status}` 状态机走通
- [ ] api 容器内 `ls /var/run/docker.sock` 不存在；只有 updater.sock
- [ ] 坏 tag 演练：apply → pulling 失败或 health_timeout → 自动 rolling_back → last_good 版本 healthy，uploads 卷 10001 无损
- [ ] 断网演练：pull 失败路径同样回滚
- [ ] 组织迁移：只改 `.env` 的镜像前缀 + 重跑 `docker login`，代码零改动

## 12. 决策记录（为什么不是别的方案）

1. **socket 只挂文件不挂 docker.sock**：DoD 红线；权限面从「整台宿主」缩到「三个语义 op」。
2. **check 也走 Updater**：GH token 全系统只存一处（config.env），api 容器零 secret；
   私有仓库 / ghproxy / 组织迁移都只动 Updater 配置。
3. **apply 异步 + 前端容忍 502 窗口**：解开「响应者即被杀进程」悖论。
4. **digest 强校验 + version 复核**：tag 可变、缓存 tag 可能拉到旧镜像，两道都堵。
5. **迁移纪律**：migrations 只加不改不删（加列/加表/加索引）；破坏性迁移走两段式发版；
   Updater 升级前 pg_dump 兜底。
6. **Updater 纯 stdlib 独立 module**：交叉编译一个二进制丢服务器就完事，不进 api 镜像构建上下文。

## 13. 后续演进（v2 候选，不动 v1 契约）

- status 改 SSE 推送（Updater → api 反向连接，前端 EventSource），干掉轮询。
- digest pinning：`.env` 直接存 `@sha256:` 引用，Updater 只负责换。
- canary：先 `up -d api` 观察 30s 再动 web。
- 清单签名：release.json 附 minisign 签名，Updater 验签（防 Release Asset 被改）。
- 多服务器：Updater 注册到 api，后台集中下发。

## 14. 修订记录 · P30b

> **追加式修订层**：§0-§13 是 P30 冻结正文（v1 五路施工的依据），**一字不动**；
> P30b 扩展波追加的约定全落在本节。读法：本节与正文冲突时以本节为准，正文留着当
> 施工依据与历史记录，靠 §14.3 的规则不再回改。
>
> 三件事：**canary 灰度**（14.1.1）、**digest 审计留痕**（14.1.2）、**`update.manage` 权限键**（14.1.3）。
> 落地状态对照 §13 见 14.2。

### 14.1 修订清单

#### 14.1.1 canary 灰度（tools/updater）

一次 apply 不再「api web 一把 recreate」，而是 **api 先行、web 跟进，中间夹一段观察窗**：

```text
④ pulling / ⑤ digest_verifying / ⑥ dumping            ← 三步不变：两个镜像都已 pull 完、校验完、库也 dump 了
⑦ recreating  改写 .env 两行（tmp+rename）
   ├─ CANARY=false（v1 旧行为）：up -d --no-deps api web   → ⑧ 一次到位
   └─ CANARY=true（默认）：
        ⑦a up -d --no-deps api                       只重建 api
        ⑦b waiting_healthy + version_checking        健康轮询 + version 复核（都打在 api 上，同 §6.3 第 8-9 步）
        ⑦c phase_detail=canary_stable                观察窗 CANARY_STABLE（默认 30s），窗内每 5s 复查 api health
        ⑦d up -d --no-deps web                       web 再 recreate
        ⑦e WEB_HEALTH_URL 探针                       30s 内必须有 HTTP 响应（状态码不挑，nginx 起来就返回东西）
         ⑦f 写 pinned-* 审计注释行（14.1.2）
⑧⑨⑩ 归档 history/ → healthy（§6.3 的 ⑧⑨ 只在回滚分支再走一遍）
```

**配置项**（`config.env`，三者都有默认值，不写也能跑；进程环境可覆盖，同 `loadConfig` 的既有规则）：

| 键 | 默认 | 语义 | 备注 |
| --- | --- | --- | --- |
| `CANARY` | `true` | 灰度总开关；`false` 退回 §6.3 第 7 步一次到位 | 宽容解析：非 `false` 一律当 true（与 `HEALTH_TIMEOUT` 的宽容风格一致），代价是 `CANARY=no` 这种手滑不会报错、只是没关掉 |
| `CANARY_STABLE` | `30s` | api 换完到动 web 之间的观察窗长度 | 走 `parseDurationLoose`，`30s` / `45` / `1m` 都收；`0` = 几乎不观察 |
| `WEB_HEALTH_URL` | `http://127.0.0.1:48773/` | web 存活探针（宿主映射端口，`WEB_PORT` 改过要跟着改） | 只判「30s 内有无 HTTP 响应」，不判状态码、不判内容 |

**状态机影响：`state` 枚举一个不加**（仍是 §5.4 那串），分段靠新字段 `phase_detail` 区分。
取值：`api_recreate` / `api_healthy` / `canary_stable` / `web_recreate` / `pinned`；
`CANARY=false` 时全程空字符串（旧 job 快照同理，向后兼容）。

state ↔ phase_detail 对应关系（P30b 口径。**不变量**是「state 集合不增、分段只看 phase_detail」，
实现若要换具体对应关系不算违约，回来改这张表即可）：

| 段 | state | phase_detail |
| --- | --- | --- |
| ⑦ 写 .env + `up -d --no-deps api` | `recreating` | `api_recreate` |
| ⑦b 轮询 api health | `waiting_healthy` | `api_healthy` |
| ⑦b version 复核 | `version_checking` | `api_healthy` |
| ⑦c 观察窗 | `waiting_healthy` | `canary_stable` |
| ⑦d web recreate + ⑦e 探针 | `recreating` | `web_recreate` |
| ⑧ 写 pinned 审计行（⑦f） | `version_checking` | `pinned` |
| 终态 | `healthy` | 空 |

**失败与回滚：灰度不灰回滚。** ⑦a-⑦e 任一步失败——观察窗内 api 挂了 → `health_timeout`、
version 对不上 → `version_mismatch`、compose 非零退出 → `compose_error`、web 探针不出声 →
`web_unhealthy`——都进 §6.3 的 `rolling_back`：恢复 `last_good.env` 后
`up -d --no-deps api web` **一把回**，不再走灰度，之后照 §6.3 第 8-10 步重新轮询健康。
也就是说**失败路径的形状与 v1 完全一致，canary 只改成功路径**；回滚不会停在
「老 api + 新 web」这种半吊子状态。

`state.json` / status data 新增三个字段：

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `phase_detail` | string | 见上；空 = 未分段（`CANARY=false`，或 P30b 之前的历史快照） |
| `applied_api_digest` | string | 本次真正生效的 api 镜像 digest（⑤ 步 `docker image inspect` 采到的那个，与 manifest 校验同源） |
| `applied_web_digest` | string | 同上，web |

`failure_class` **六类 → 七类**，更新后的完整表（§5.4 那句「六选一」以本表为准）：

| failure_class | 触发点 | 说明 |
| --- | --- | --- |
| `manifest_error` | ① check / ③ apply 读清单 | 清单拉不到、解析失败或 version 缺失 |
| `pull_failed` | ④ pulling | `docker login ghcr.io` 或 `compose pull` 非零退出 |
| `digest_mismatch` | ⑤ digest_verifying | `RepoDigests` 与 manifest 的 `api_digest` / `web_digest` 不一致 |
| `health_timeout` | ⑧ waiting_healthy（灰度期打 api，观察窗复查同） | 轮询满 `HEALTH_TIMEOUT` 仍不 ok |
| `version_mismatch` | ⑨ version_checking | health 的 `version` ≠ `manifest.version` |
| `compose_error` | ⑦ recreating / rolling_back | 写 `.env` 或 `compose up` 非零退出 |
| `web_unhealthy` **（P30b 新增）** | ⑦e web 探针 | web recreate 后 30s 内 `WEB_HEALTH_URL` 没有任何 HTTP 响应；**只在 `CANARY=true` 时可能出现** |

#### 14.1.2 digest 审计留痕（tools/updater）

healthy 之前（⑦e 探针通过、归档之前）在 compose `.env` 的**镜像行下方**补两行注释：

```dotenv
API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.4.0
WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.4.0
# pinned-api-digest=sha256:1234567890abcdef...
# pinned-web-digest=sha256:9876543210fedcba...
```

幂等维护：每次写 `.env` 先把已有的 `# pinned-*-digest=` 行摘掉，再按本次 digest 追加，
所以 `.env` 里**永远只有这两行**、不会越滚越长；人工删掉也算合法操作，下次 apply 自己长回来。

**性质说明（重要，别把它当配置读）**：这两行是**审计留痕，不是真值**——

1. compose 不解析注释，`docker compose config` 也看不见它；
2. Updater 不读它做校验——校验对象仍是 §6.3 第 5 步 `digest_verifying` 与 manifest 的比对；
3. 所以它**不能把镜像钉死**：真要钉死得让 `.env` 存 `@sha256:` 引用（§13 的 pinning 候选，v2 才做）。

它唯一回答的问题是「现在跑的这两个 digest，当时是谁拉进来的、跟清单对不对得上」。
`applied_api_digest` / `applied_web_digest` 是同一份信息的结构化版本：**注释给人看，字段给
`status` 接口与排障脚本看**，两处不一致时以字段为准（字段是内存真值，注释只是投影）。

#### 14.1.3 `update.manage` 权限键

- 权限目录新增一键：`update.manage`，中文名**「版本更新」**，与 `backup.read` 同组（系统组）。
- 默认值：**超管恒持有**；其余角色跟随 `backup.read` 的默认值——「能下载整库备份」与
  「能换整站镜像」是同一个爆炸半径口径，所以默认带 `backup.read` 的角色默认就有这把键。
- **路由级 enforce**：`/api/admin/update/{check,apply,status}` 三接口全部挂 `update.manage`
  闸门，不再是纯 `adminOnly`。check 也拦：「有没有新版本、当前跑哪个版本」本身就是信息泄露面。
- 前端 nav「版本更新」项挂 `update.manage`：无权限角色左侧看不到入口，手输 `/admin/update`
  由路由级 gate 弹回（与 nav_permission_keys 共用一张事实源表）。
- §8 那条「perm 沿用 admin 组门槛（v1 不新增 perm 字符串）」「nav 刻意不挂 perm」
  **由此作废**（正文不改字，以本小节为准）。

### 14.2 §13 演进清单的落地状态

| §13 候选 | 状态 | 落点 |
| --- | --- | --- |
| canary：先 `up -d api` 观察 30s 再动 web | ✅ P30b | 14.1.1——`CANARY` / `CANARY_STABLE` / `WEB_HEALTH_URL` 三键，回滚不灰度，`web_unhealthy` 第七类 |
| digest pinning：`.env` 存 `@sha256:` | ◐ P30b **半落地** | 14.1.2——**留痕非强校验**：`pinned-*` 注释行 + `applied_*_digest` 字段先落地；引用形态仍是 tag，强校验留给 v2 |
| `update.manage` 权限键 | ✅ P30b | 14.1.3——三接口路由级 enforce + nav 挂载 |
| status 改 SSE 推送 | ❌ v2 | 仍是前端 2s 轮询 + 180s 容错窗（§8 交互 4） |
| 清单签名（minisign） | ❌ v2 | `release.json` 仍是明文，完整性只靠 Release Asset 本身 |
| 多服务器集中下发 | ❌ v2 | 仍是单机 Updater + 单 socket |

第三行不来自 §13——`update.manage` 是 P30b 顺手补的权限收敛，列进来是因为它推翻的正是
§8 的一条决定，属于契约级修订，得在修订记录里留名。

### 14.3 契约文件自身的修订规则

**追加 §N，正文 §0-§13 冻结不改字**：下一轮扩展只往文件末尾加一节「修订记录 · P<波次>」，
修订段与正文冲突时以修订段为准；只有 v2 契约大改（重写编号）才动正文。
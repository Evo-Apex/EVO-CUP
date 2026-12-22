# ApexNexus Updater

宿主机 Updater 守护进程：监听 Unix Socket，收后端 `updateclient` 的 JSON-lines 请求，
跑「pull → digest 校验 → pg_dump → recreate → 健康轮询 → 版本复核」升级流水线，
失败自动回滚到 `last_good.env`。

`CANARY=true`（缺省）时 recreate 拆成 **api 先走 → 观察窗 → web 再走**两段，
详见下文「canary 模式」。

**独立 Go module，纯 stdlib 零第三方依赖**（契约 §6 / §12.6）——交叉编译一个二进制丢服务器就完事，
不进 api 镜像构建上下文。

契约文件：`docs/plans/AUTO_UPDATE_CONTRACT.md`（冻结）。本目录文件与后端
`backend/internal/updateclient/client.go` 的签名/信封是两份互指实现，改一边必改另一边。

## 文件

| 文件 | 职责 |
|---|---|
| `main.go` | 入口：`-config` / `-version` 旗标、config.env 解析、signal 优雅退出 |
| `config.go` | `Config` 结构 + `StatePaths` 目录布局 |
| `protocol.go` | 请求/响应信封、`CanonicalString`、HMAC 验签、nonce LRU（1024） |
| `socket.go` | UDS listener、每连接 goroutine、64KB 读写上限、op 分发 |
| `manifest.go` | release.json 拉取（15s 超时 + basic auth）、5 分钟缓存、`VersionLess` |
| `state.go` | state.json 原子写、last_good.env、history、日志脱敏 |
| `updater.go` | 核心 `Runner`：check / apply 流水线（含 canary 两段式）/ status / 手动回滚、compose 封装 |
| `env_test.go` | `.env` 改写 + digest pin 注释的单测（`renderEnvFile` 纯函数） |
| `updater_test.go` | `VersionLess` / `parseCanaryFlag` / failure_class 清单 / phase 常量 / canary 时序骨架单测 |

## canary 模式（P30b · 契约 §14.1.1）

一次更新不再「api + web 一起 recreate」，而是 **api 先走 → 观察窗 → web 再走**。

### 为什么这么切

api 是**全链路健康判定的载体**：docker healthcheck 打它、`/api/health` 的 version 复核打它、
业务流量也走它。web 只是 nginx 静态壳，起不起得来跟数据面无关。于是把风险最高的那一跳
单独隔离开（编号照契约 §14.1.1 的 ⑦a-⑦f）：

```
④ pulling → ⑤ digest_verifying → ⑥ dumping        两镜像一起 pull + 校验 + pg_dump，三步不变
⑦ recreating  改写 .env 两行（pin 先剥不写：新版还没跑起来，别提前盖章）
   ├─ CANARY=false：up -d --no-deps api web   → ⑧ 一次到位（P30 旧行为，代码路径保留）
   └─ CANARY=true（缺省）：
        ⑦a up -d --no-deps api                 只动 api，web 压着旧容器
        ⑦b waiting_healthy + version_checking  健康轮询 + version 复核（都打在 api 上）
        ⑦c 观察窗 CANARY_STABLE                 每 5s 复查 api 健康，窗内挂掉即灰度失败
        ⑦d up -d --no-deps web                  api 稳了才动 web
        ⑦e WEB_HEALTH_URL 探针                  30s 内任何 HTTP 响应即通过（状态码不挑）
        ⑦f 写 pinned-* 审计注释行（见下节）
⑧⑨⑩ 归档 history/ → healthy（phase_detail 清空）
```

**失败半径**：⑦a/⑦b 失败（`compose_error` / `health_timeout` / `version_mismatch`）时 web
还没被碰过，回滚只是把 api 一个容器换回去——用户看到的仍是「旧 web + 旧 api」的旧世界。
⑦c 观察窗抓的是更阴的那种：api 起来了、健康检查也过了，但上线后偶发 500 / OOM 重启。
⑦d/⑦e 失败（`web_unhealthy`）时 api 已在新版跑稳，回滚会连 api 一起回旧版（回滚不分段，见下）。

### 配置项（config.env）

| 键 | 缺省 | 说明 |
|---|---|---|
| `CANARY` | `true` | 灰度总开关。**宽容解析：只有 `false` 能关掉它，其余一律当 true**（契约 §14.1.1 口径）。代价写在代码注释里：`CANARY=no` 手滑不报错、只是没关掉——「以为关了其实没关」只多等 30s，「以为开了其实关了」是静默少一层保护，两者风险不对称 |
| `CANARY_STABLE` | `30s` | 观察窗时长，走 `parseDurationLoose`（`30s` / `2m` / 裸秒数都收；`0` = 几乎不观察）。窗内每 5s 复查一次 api 健康。窗长自己算，不复用健康轮询的 `HEALTH_TIMEOUT` deadline——后者是「多久该起来」，前者是「起来之后再看多久」 |
| `WEB_HEALTH_URL` | `http://127.0.0.1:48773/` | web 段探针。不从 `.env` 的 `WEB_PORT` 推导（太绕），直接配；**部署改了 `WEB_PORT` 这里要跟着改**，否则每次发版都 `web_unhealthy` 回滚 |

老机器（config.env 已存在）**不用手工加这三行**：`install.sh` 刻意不覆盖已有 config.env，
而 Go 侧这三项都有内置缺省，行为等价于模板里写的那三行。

### 两段日志怎么看

`state` 枚举**一个不加**（前端映射表不用改）：第二次 recreate 复用 `recreating` /
`waiting_healthy` / `version_checking`，靠 `phase_detail` 这个游标区分当下在哪一段
（契约 §14.1.1 冻结五个取值；`CANARY=false` 与 P30b 之前的历史快照全程为空串）：

| `phase_detail` | 含义 | 此刻 state |
|---|---|---|
| `api_recreate` | 写 `.env` + `up -d --no-deps api`（web 还压着） | `recreating` |
| `api_healthy` | api 健康轮询与 version 复核 | `waiting_healthy` / `version_checking` |
| `canary_stable` | 观察窗：api 已在新版，每 5s 复查 | `waiting_healthy` |
| `web_recreate` | web recreate + web 探针 | `recreating` |
| `pinned` | ⑦f 写 `# pinned-*-digest=` 注释行 | `version_checking` |
| （空） | 终态 / `CANARY=false` 全程 / P30b 之前的旧快照 | `healthy` / `failed` |

日志锚点句（`journalctl -u apexnexus-updater` 或 status 的 logs 里 grep）：

```
改写 .env 镜像指针 → …:1.4.0 / …:1.4.0
canary api：docker compose up -d --no-deps api（web 暂不动）
canary api：轮询 http://127.0.0.1:48880/api/health
canary api 复核通过（1.4.0），准备进入观察窗
canary 观察窗 30s：api 已在新版稳定运行（每 5s 复查一次健康，窗内挂掉即灰度失败）
canary 观察窗 30s 通过：api 已在新版稳定运行，放行 web     ← 灰度成功的分界线
canary web：docker compose up -d --no-deps web
canary web 探针 http://127.0.0.1:48773/，最长 30s（nginx 起来必有 HTTP 响应，状态码不挑）
canary web 探针有响应，web 段通过
写 .env 的 pinned-*-digest 审计注释行
```

一行命令看游标（前端还没读这个字段时最有用）：

```bash
grep -E '"(state|phase_detail|failure_class|rolled_back)"' /var/lib/apexnexus-updater/state.json
```

灰度失败时能看到 `web_unhealthy → 回滚（…）` 或 `health_timeout → 回滚（canary api …）`
这样的 error 行，紧跟 `恢复 last_good.env 并重建（回滚不分段：api web 一把 up -d --no-deps）`。

### 回滚统一不分段

无论灰度死在哪一段，`rolling_back` 都是：读 `last_good.env` → 写回 `.env` 两行 →
**`up -d --no-deps api web` 一把回** → 再轮询 api 健康。回滚时不求灰度（求了等于让回滚
也变两段、再担一次风险），失败路径的形状与 v1 完全一致——**canary 只改成功路径**。
于是回滚不会停在「老 api + 新 web」这种半吊子状态。

`phase_detail` 在 `rolling_back` 期间**保留原值**（读 history 时能看出死在 `canary_stable`
还是 `web_recreate`），到终态（`healthy` / `failed`）才清空。

## digest 审计留痕（P30b · 契约 §14.1.2）

- `digest_verifying` 通过后，两个校验通过的 digest 记进 job 状态：`state.json` 的
  `applied_api_digest` / `applied_web_digest`，`status` 响应同步带出。
  日志仍只截 19 位（`sha256:` + 12 hex，人读够用），全量只落 state——
  tag 会被重新推，digest 才是不可变引用。
- ⑦f 步（web 探针通过之后、归档之前）在 compose `.env` 的镜像行下方补两行注释：

  ```dotenv
  API_IMAGE=ghcr.io/ytmour/apexnexus-api:1.4.0
  WEB_IMAGE=ghcr.io/ytmour/apexnexus-web:1.4.0
  # pinned-api-digest=sha256:ccc3…
  # pinned-web-digest=sha256:ddd4…
  ```

  为什么放在 ⑦f 而不是跟 ⑦ 的镜像行一起写：⑦ 那一刻新版还没跑起来，
  pin 上去等于给没验过的镜像盖章。⑦ 步 digest 传空 → 只剥旧 pin；⑦f 带 digest → 写新 pin。
  **pin 写失败只 warn 不中断**：镜像已经在新版上健康跑了，丢的只是一行给人看的注释。
- 幂等：每次写 `.env` 先剥旧 pin 行再写新行，连点 N 次更新也只有这两行；
  人工删掉也算合法操作，下次 apply 自己长回来。
  写成注释而不是键，是因为 compose 不解析注释、`docker compose config` 也看不见它，
  而人打开 `.env` 一眼就能看到这两个 tag 钉在哪个 digest 上。
- pin 与镜像行**共用同一个 `writeEnvImages`（内核是纯函数 `renderEnvFile`）**：
  两次调用、一份实现，不会出现「.env 已是新镜像、pin 还是上一版」却没人发现的
  结构性偏差——compose 不看注释、只有人看，出事时你信了那条注释就去 pull 错的 digest。
  单测 `TestRenderEnvFileTwoStepMatchesOneStep` 钉住「两步 == 一次写好」。
- **它是留痕不是真值**：Updater 不读它做校验（校验对象仍是 ⑤ 步与 manifest 的比对），
  也钉不死镜像（真要钉死得让 `.env` 存 `@sha256:` 引用，契约 §13 的 v2 候选）。
  注释给人看，`applied_*_digest` 字段给 `status` 接口与排障脚本看，两处不一致以字段为准。
- **回滚时 pin 被剥掉**：`.env` 指回旧 tag，而「旧 tag 对应哪个 digest」得翻 history
  才知道，留一条说不清出处的注释比没有更误导人。下次更新成功再写回来。
- 脱敏不打架：`maskSecretsInOutput` 只按 `KEY=` 前缀匹配五个敏感键，pin 行以 `#` 开头
  命中不了，且 `pinned-*-digest` 本来就不在名单里（digest 是公开内容哈希，不是凭据）。
- `history/<job_id>.json` 天然携带（就是 `JobState` 的序列化），无需额外代码。

## 构建

Linux amd64（服务器）：
（服务器）：

```bash
cd tools/updater
GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o apexnexus-updater .
```

带版本号（CI 的 release.yml 同款）：

```bash
GOOS=linux GOARCH=amd64 go build -trimpath \
  -ldflags="-s -w -X main.buildVersion=1.4.0 -X main.gitSHA=$(git rev-parse --short=7 HEAD)" \
  -o apexnexus-updater .
```

本地开发机直接 `go build -o apexnexus-updater .`（Windows 产物只能验证 build/vet，运行时要 Linux）。

## 安装

```bash
# 把 apexnexus-updater 二进制 + deploy/install.sh + deploy/apexnexus-updater.service 放同一目录
sudo bash deploy/install.sh --compose-dir /opt/apexnexus --ghcr-user ytmour --login
```

`install.sh` 干的事：建 `updater` 用户/组 → 建 `/etc` `/var/lib` `/run` 三目录 →
装二进制 → 写 `config.env`（已存在不覆盖）→ chmod/chown → 可选 `docker login ghcr.io` →
`systemctl daemon-reload && enable --now`。

参数：`--bin`（二进制路径）、`--compose-dir`、`--manifest-url`、`--secret`、
`--ghcr-user`、`--ghcr-token`、`--login`。`--help` 看全。

## 手动 CLI 测试（nc -U）

Updater 没有 HTTP 口，socket 协议是「一行 JSON 请求 → 一行 JSON 响应」。
本机 root 直连即可测（`nc -U` = Unix domain socket 模式）。

### ① 无签名通道（secret 为空，或 root 本机 CLI）

```bash
printf '{"op":"check"}\n' | sudo nc -U /run/apexnexus-updater/updater.sock
# → {"ok":true,"op":"check","data":{...}}
```

### ② 带签名通道（模拟后端 updateclient）

签名串：`op + "\n" + (job_id||"-") + "\n" + ts + "\n" + nonce`，HMAC_SHA256 hex。
`ts` 是 Unix **毫秒**，`nonce` 是 16 字节 hex。

**openssl 一行式**（算 HMAC）：

```bash
SECRET=$(grep '^UPDATE_HMAC_SECRET=' /etc/apexnexus-updater/config.env | cut -d= -f2-)
OP=check
TS=$(date +%s%3N)                         # Unix 毫秒
NONCE=$(head -c16 /dev/urandom | od -An -tx1 | tr -d ' \n')
SIG=$(printf '%s\n-\n%s\n%s' "$OP" "$TS" "$NONCE" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')
printf '{"op":"%s","ts":%s,"nonce":"%s","sig":"%s"}\n' "$OP" "$TS" "$NONCE" "$SIG" \
  | sudo nc -U /run/apexnexus-updater/updater.sock
```

> `printf '%s\n-\n%s\n%s'` 里的 `-` 就是 job_id 缺省占位（契约 §5.2 的 `job_id||"-"`）。
> `status` 带 job_id 时把 `-` 换成真实 job_id。

**python 一行式**（更可读）：

```bash
python3 - <<'PY' | sudo nc -U /run/apexnexus-updater/updater.sock
import hmac, hashlib, json, time, os, re
secret = ""
for line in open("/etc/apexnexus-updater/config.env"):
    if line.startswith("UPDATE_HMAC_SECRET="):
        secret = line.split("=", 1)[1].strip()
op = "check"
job_id = ""                                   # status 时填 job_id
ts = int(time.time() * 1000)
nonce = os.urandom(16).hex()
canon = "\n".join([op, job_id or "-", str(ts), nonce])
sig = hmac.new(secret.encode(), canon.encode(), hashlib.sha256).hexdigest()
print(json.dumps({"op": op, "job_id": job_id, "ts": ts, "nonce": nonce, "sig": sig}))
PY
```

### ③ 其它 op

```bash
# status（缺省 job_id = 最近一个 job）
printf '{"op":"status"}\n' | sudo nc -U /run/apexnexus-updater/updater.sock

# apply（confirm_migration 仅 requires_db_migrate 时需要）
printf '{"op":"apply","confirm_migration":true}\n' | sudo nc -U /run/apexnexus-updater/updater.sock

# 手动回滚
printf '{"op":"rollback"}\n' | sudo nc -U /run/apexnexus-updater/updater.sock
```

> 签名通道下 `ts` 容差 ±60s、nonce 防重放：同一 nonce 连发两次第二次会被拒（LRU）。
> 重测时换 nonce 即可。

## 自验证（开发机）

```bash
cd tools/updater
go build ./... && go vet ./... && go test ./... && gofmt -l . && go run . -version
# → 15 passed + apexnexus-updater dev (unknown)
```

五项过即绿（`gofmt -l .` 输出为空）。单测只覆盖纯函数：`.env` 改写 + digest pin 幂等
与两步写入等价性、`VersionLess` 方向性、`parseCanaryFlag`、failure_class 七类清单、
phase 常量与契约表一致、canary 观察窗时序骨架。运行时行为（真 compose、真 UDS、
真灰度两段）需要 Linux 环境，照下面的验收单跑。

### 服务器验收单（canary）

1. `CANARY=true` 触发一次更新，跟踪日志：
   `journalctl -u apexnexus-updater -f | grep -E 'canary|回滚'`，
   应看到「canary api …」→「观察窗 … 通过 … 放行 web」→「canary web …」三段；
2. 期间 `printf '{"op":"status"}\n' | sudo nc -U /run/apexnexus-updater/updater.sock`
   的 `phase_detail` 应随进度在 `api_recreate` → `api_healthy` → `canary_stable` →
   `web_recreate` → `pinned` 之间推进，终态回到空串；`applied_api_digest` 有值；
3. 观察 `grep -A2 '^WEB_IMAGE=' /opt/apexnexus/.env`，pin 两行成块紧跟镜像行且永远只有两行；
4. 人为制造灰度失败（把 `WEB_HEALTH_URL` 指到一个没监听的端口）：
   应得到 `failure_class=web_unhealthy`、`rolled_back=true`，
   且回滚后 `.env` 回到旧 tag、pin 注释被剥掉；
5. `CANARY=false` 复跑一次：日志只有一段 `up -d --no-deps api web`，全程 `phase_detail`
   为空（⑦f 的 pin 行照写——审计留痕不依赖灰度开关）；
6. `CANARY_STABLE=0` + 重启 updater 复跑：观察窗几乎立即通过（验配置真的读进去了）。

## 运行时目录（服务器）

```
/etc/apexnexus-updater/config.env          # 配置 root:updater 0640
/var/lib/apexnexus-updater/
  state.json                               # 当前/最近 job（tmp+rename 原子写）
  last_good.env                            # 回滚锚点 API_IMAGE/WEB_IMAGE 两行
  history/<job_id>.json                    # 每个完成 job 一份快照
  dumps/<job_id>.dump                      # pg_dump 快照（保留 DUMP_KEEP 份）
  lock/                                    # mkdir 式 job 锁
/run/apexnexus-updater/updater.sock        # root:updater 0660
```
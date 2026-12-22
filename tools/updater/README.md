# ApexNexus Updater

宿主机 Updater 守护进程：监听 Unix Socket，收后端 `updateclient` 的 JSON-lines 请求，
跑「pull → digest 校验 → pg_dump → recreate → 健康轮询 → 版本复核」升级流水线，
失败自动回滚到 `last_good.env`。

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
| `updater.go` | 核心 `Runner`：check / apply 流水线 / status / 手动回滚、compose 封装 |

## 构建

Linux amd64（服务器）：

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
go build ./... && go vet ./... && go run . -version
# → apexnexus-updater dev (unknown)
```

三项过即绿。运行时测试需要 Linux 的 UDS 环境（服务器或 WSL）。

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
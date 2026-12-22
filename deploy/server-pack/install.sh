#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# ApexNexus Updater 安装脚本（root 执行）
#
# 前置条件：
#   1. 服务器已 docker compose 部署 ApexNexus（/opt/apexnexus 下有 docker-compose.yml 与 .env）；
#   2. docker 已装好且 docker compose 子命令可用（或装了 docker-compose 二进制，
#      安装后用 COMPOSE_BIN=docker-compose 覆盖即可）；
#   3. 本脚本与 apexnexus-updater 二进制在同一目录（或 -b 指定二进制路径）；
#   4. 私有 GHCR 仓库时准备一枚 packages:read PAT，用 --login 参数或事后手工
#      `docker login ghcr.io` 都行（--login 会写进 updater 用户的 docker 配置）。
#
# 用法：
#   sudo ./install.sh [--bin /path/to/apexnexus-updater] \
#                     [--compose-dir /opt/apexnexus] \
#                     [--manifest-url URL] \
#                     [--secret HEX] \
#                     [--ghcr-user USER] [--ghcr-token TOKEN] \
#                     [--login]
#
#   --bin           二进制路径（默认同目录 ./apexnexus-updater）
#   --compose-dir   compose 项目根（默认 /opt/apexnexus）
#   --manifest-url  RELEASE_MANIFEST_URL（默认 gh release latest 位置，按 GHCR_USER 推导）
#   --secret        UPDATE_HMAC_SECRET（默认从 compose .env 里读同名键；都没有则生成）
#   --ghcr-user/-token  写进 config.env（私有库拉镜像 + 拉 manifest 用）
#   --login         额外执行 docker login ghcr.io（交互输 token，或读 GHCR_TOKEN）
#
# 干什么：
#   建 updater 用户/组 → 建三个目录 → 装二进制 → 写 config.env（已存在不覆盖）→
#   chmod/chown → 可选 docker login → daemon-reload + enable --now → 打印验证命令。
#
# P30b 注意：已存在 config.env 的机器**不会被自动补上 CANARY / CANARY_STABLE /
# WEB_HEALTH_URL 三行**（脚本刻意不覆盖已有配置）。Updater 侧这三项都有内置缺省
# （CANARY=true / 30s / http://127.0.0.1:48773/），所以老配置不加也能跑灰度；
# 要改观察窗或 web 探针地址就手工 append 进 config.env 再 restart。
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── 常量：目录布局照契约 §6.1，与 systemd unit / Go 侧默认值三处对齐 ──
ETC_DIR=/etc/apexnexus-updater
VAR_DIR=/var/lib/apexnexus-updater
RUN_DIR=/run/apexnexus-updater
BIN_DEST=/usr/local/bin/apexnexus-updater
SERVICE_NAME=apexnexus-updater
UPDATER_USER=updater
UPDATER_GROUP=updater

# ── 参数默认值 ──
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_SRC="${SCRIPT_DIR}/apexnexus-updater"
COMPOSE_DIR=/opt/apexnexus
MANIFEST_URL=""
SECRET=""
GHCR_USER=""
GHCR_TOKEN=""
DO_LOGIN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --bin)          BIN_SRC="$2"; shift 2 ;;
    --compose-dir)  COMPOSE_DIR="$2"; shift 2 ;;
    --manifest-url) MANIFEST_URL="$2"; shift 2 ;;
    --secret)       SECRET="$2"; shift 2 ;;
    --ghcr-user)    GHCR_USER="$2"; shift 2 ;;
    --ghcr-token)   GHCR_TOKEN="$2"; shift 2 ;;
    --login)        DO_LOGIN=1; shift ;;
    # 2,35 与文件头注释块同步（头部加长时这里要跟着改，否则 --help 会截半截）
    -h|--help)      sed -n '2,35p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数: $1（--help 看用法）" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "需要 root：sudo $0" >&2; exit 1; }
[ -f "$BIN_SRC" ] || { echo "找不到二进制 $BIN_SRC（用 --bin 指定）" >&2; exit 1; }

# ── 1. 用户与组 ──
# 独立 updater 用户而不复用 root：即使二进制被投毒，写权限面也只有三个目录。
if ! getent group "$UPDATER_GROUP" >/dev/null; then
  groupadd "$UPDATER_GROUP"
  echo "+ 创建组 $UPDATER_GROUP"
fi
if ! id -u "$UPDATER_USER" >/dev/null 2>&1; then
  useradd -r -g "$UPDATER_GROUP" -s /usr/sbin/nologin -d "$VAR_DIR" "$UPDATER_USER"
  echo "+ 创建用户 $UPDATER_USER"
fi
UPDATER_GID="$(id -g "$UPDATER_GROUP")"

# ── 2. 目录 ──
mkdir -p "$ETC_DIR" "$VAR_DIR"/{history,dumps} "$RUN_DIR"
# /run 下的 socket 运行时目录：重启即失，所以 socket 文件由 updater 自己重建。
chown -R "$UPDATER_USER:$UPDATER_GROUP" "$VAR_DIR"
chmod 755 "$RUN_DIR"

# ── 3. 二进制 ──
install -m 0755 -o root -g root "$BIN_SRC" "$BIN_DEST"

# ── 4. config.env（已存在不覆盖：升级重跑脚本不能抹掉服务器上的 secret） ──
CONFIG="${ETC_DIR}/config.env"
if [ -f "$CONFIG" ]; then
  echo "= config.env 已存在，跳过写入（要改就手动编辑）"
else
  # secret 三级来源：命令行 --secret > compose .env 的 UPDATE_HMAC_SECRET > 现生成。
  # 第三级生成后必须人工同步进 compose .env（api 容器要用同一枚签 apply 请求）。
  COMPOSE_ENV="${COMPOSE_DIR}/.env"
  if [ -z "$SECRET" ] && [ -f "$COMPOSE_ENV" ]; then
    SECRET="$(grep -E '^UPDATE_HMAC_SECRET=' "$COMPOSE_ENV" | tail -1 | cut -d= -f2- || true)"
  fi
  SECRET_GENERATED=0
  if [ -z "$SECRET" ]; then
    SECRET="$(openssl rand -hex 32)"
    SECRET_GENERATED=1
  fi
  if [ -z "$MANIFEST_URL" ]; then
    # 默认指向 GitHub Release Asset 固定 latest 位置；owner 从 --ghcr-user 推。
    OWNER="${GHCR_USER:-ytmour}"
    MANIFEST_URL="https://github.com/${OWNER}/ApexNexus/releases/latest/download/release.json"
  fi

  cat > "$CONFIG" <<EOF
# ApexNexus Updater 配置（契约 §6.2）。KEY=VALUE，systemd EnvironmentFile 与
# updater 进程各自读一遍，进程环境优先。改完 systemctl restart apexnexus-updater。
COMPOSE_DIR=${COMPOSE_DIR}
COMPOSE_FILE=docker-compose.yml
COMPOSE_BIN=docker
SOCKET_PATH=${RUN_DIR}/updater.sock
STATE_DIR=${VAR_DIR}
RELEASE_MANIFEST_URL=${MANIFEST_URL}
UPDATE_HMAC_SECRET=${SECRET}
GHCR_USER=${GHCR_USER}
GHCR_TOKEN=${GHCR_TOKEN}
API_HEALTH_URL=http://127.0.0.1:48880/api/health
WEB_HEALTH_URL=http://127.0.0.1:48773/
HEALTH_TIMEOUT=120s
DUMP_KEEP=3
# canary 灰度发布（P30b）：一次更新拆成「api 先走 → 观察窗 → web 再走」。
# api 是全链路健康判定的载体，它灰度失败时 web 还没被碰，回滚半径只有 api 一个容器。
# 改 false 退回 P30 的一把 recreate（up -d --no-deps api web）。
CANARY=true
# 观察窗时长：api 换新并判健康后，窗内每 5s 复查一次健康，挂了即灰度失败回滚。
# 支持 30s / 2m 这种写法，也支持裸秒数。
CANARY_STABLE=30s
EOF
  chmod 0640 "$CONFIG"
  chown root:"$UPDATER_GROUP" "$CONFIG"
  echo "+ 写入 $CONFIG"
  if [ "$SECRET_GENERATED" -eq 1 ]; then
    echo "!! config.env 里的 UPDATE_HMAC_SECRET 是本次生成的 ——"
    echo "!! 必须同步追加到 ${COMPOSE_ENV}（同名键），否则 api 签的请求全被拒。"
  fi
fi

# 把 UPDATER_GID 回写进 compose .env（没有这行时），api 容器的 group_add 要对齐它。
# COMPOSE_ENV 在这里无条件定义：上面写 config.env 的分支里也有一份，但重跑时
# config.env 已存在走跳过分支，那份定义不会执行——set -u 下这里就是 unbound
# （v34.0.0 铺设实锤：重跑死在这，后面装 unit + login 两节全没跑）。
COMPOSE_ENV="${COMPOSE_DIR}/.env"
# 键存在但值不同也要纠偏：useradd -r 从 998 往上挑 gid，不同机器不一样
# （v34.0.0 铺设日实锤：env-append 预填 999、服务器真实 1003，「已存在跳过」
# 让 api 容器揣着错钥匙开了半天门——dial permission denied）。
if [ -f "$COMPOSE_ENV" ]; then
  CUR_GID="$(grep -E '^UPDATER_GID=' "$COMPOSE_ENV" | tail -1 | cut -d= -f2- || true)"
  if [ -z "$CUR_GID" ]; then
    echo "UPDATER_GID=${UPDATER_GID}" >> "$COMPOSE_ENV"
    echo "+ compose .env 追加 UPDATER_GID=${UPDATER_GID}"
  elif [ "$CUR_GID" != "$UPDATER_GID" ]; then
    sed -i "s|^UPDATER_GID=.*|UPDATER_GID=${UPDATER_GID}|" "$COMPOSE_ENV"
    echo "+ compose .env UPDATER_GID 纠偏 ${CUR_GID} → ${UPDATER_GID}（改了要 force-recreate api）"
  fi
fi

# ── 5. systemd unit ──
UNIT_SRC="${SCRIPT_DIR}/${SERVICE_NAME}.service"
if [ ! -f "$UNIT_SRC" ]; then
  echo "找不到 unit 文件 $UNIT_SRC（应与本脚本同目录）" >&2
  exit 1
fi
install -m 0644 "$UNIT_SRC" "/etc/systemd/system/${SERVICE_NAME}.service"

# ── 6. 可选 docker login ghcr.io ──
# 登给「updater 用户」：compose 子进程继承 updater 的 HOME 找不到 /root/.docker。
# 所以给 updater 建 HOME 目录，login 用 sudo -u updater 跑，配置落在那份 HOME 里。
if [ "$DO_LOGIN" -eq 1 ]; then
  UPDATER_HOME="$VAR_DIR"
  mkdir -p "$UPDATER_HOME/.docker"
  chown "$UPDATER_USER:$UPDATER_GROUP" "$UPDATER_HOME/.docker"
  echo "+ docker login ghcr.io（as $UPDATER_USER, HOME=$UPDATER_HOME）"
  if [ -n "$GHCR_TOKEN" ]; then
    # 非交互：token 从 config.env 现读（避免出现在 ps 命令行）
    CFG_TOKEN="$(grep -E '^GHCR_TOKEN=' "$CONFIG" | tail -1 | cut -d= -f2- || true)"
    CFG_USER="$(grep -E '^GHCR_USER=' "$CONFIG" | tail -1 | cut -d= -f2- || true)"
    printf '%s' "$CFG_TOKEN" | sudo -u "$UPDATER_USER" HOME="$UPDATER_HOME" \
      docker login ghcr.io -u "$CFG_USER" --password-stdin
  else
    sudo -u "$UPDATER_USER" HOME="$UPDATER_HOME" \
      docker login ghcr.io -u "${GHCR_USER:-$(grep -E '^GHCR_USER=' "$CONFIG" | tail -1 | cut -d= -f2-)}"
  fi
fi

# ── 7. 启动 ──
# 7a. 先扫 docker 占位符：compose 在 socket 还不存在时 up 过容器，docker 会
#     对缺失的挂载源自动 mkdir 一棵 root:root 目录顶在 sock 路径上——updater
#     用户随后建 socket 直接权限 denied 暴毙（v34.0.0 铺设日实锤）。
#     只在「它是目录」时删，真 socket 文件绝不碰（RuntimeDirectory 反正每次
#     启动也会重建，这里删是为了不依赖 unit 里那两行的部署顺序）。
SOCK_PATH_FULL="${RUN_DIR}/updater.sock"
if [ -d "$SOCK_PATH_FULL" ]; then
  echo "! 清除 docker 占位目录 $SOCK_PATH_FULL（compose 曾在 socket 缺失时创建过容器）"
  rm -rf "$SOCK_PATH_FULL"
  install -d -m 0775 -o root -g "$UPDATER_GROUP" "$RUN_DIR"
fi
systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"

# 7b. compose 目录写权：Updater 要对 .env 做原子写（.env.tmp + rename），
#     pin 落笔与回滚两段都要；宝塔建目录是 root:root，updater 用户 997 撞墙
#     （job 20261222-111257 回滚段 open .env.tmp: permission denied 实锤）。
#     ACL 优先（目录还有宝塔面板自己的 root 写权，不能整目录 chown 给 updater）。
if command -v setfacl >/dev/null 2>&1; then
  setfacl -m u:"$UPDATER_USER":rwx "$COMPOSE_DIR"
  [ -f "${COMPOSE_DIR}/.env" ] && setfacl -m u:"$UPDATER_USER":rw "${COMPOSE_DIR}/.env"
  echo "+ compose 目录 ACL：${UPDATER_USER} 可写 $COMPOSE_DIR"
else
  apt-get install -y acl >/dev/null 2>&1 || yum install -y acl >/dev/null 2>&1 || true
  if command -v setfacl >/dev/null 2>&1; then
    setfacl -m u:"$UPDATER_USER":rwx "$COMPOSE_DIR"
    [ -f "${COMPOSE_DIR}/.env" ] && setfacl -m u:"$UPDATER_USER":rw "${COMPOSE_DIR}/.env"
    echo "+ compose 目录 ACL（补装 acl 后）：${UPDATER_USER} 可写 $COMPOSE_DIR"
  else
    echo "!! 没有 setfacl 且装不上 acl——手动二选一："
    echo "!!   setfacl -m u:${UPDATER_USER}:rwx ${COMPOSE_DIR}"
    echo "!!   chgrp ${UPDATER_GROUP} ${COMPOSE_DIR} ${COMPOSE_DIR}/.env && chmod g+w ${COMPOSE_DIR} ${COMPOSE_DIR}/.env"
  fi
fi

# 7c. 起来后硬验证：服务 active + socket 文件真实存在，缺一打印修法不静默。
sleep 1
if ! systemctl is-active --quiet "$SERVICE_NAME"; then
  echo "!! 服务没有起来。修法："
  echo "!!   journalctl -u ${SERVICE_NAME} -n 30 --no-pager"
else
  echo "+ 服务 ${SERVICE_NAME} 运行中"
fi
if [ -S "$SOCK_PATH_FULL" ]; then
  echo "+ socket 就绪：$SOCK_PATH_FULL"
else
  echo "!! socket 文件不存在：$SOCK_PATH_FULL"
  echo "!!   看死因：journalctl -u ${SERVICE_NAME} -n 30 --no-pager"
fi

# ── 8. 验证命令（打印给人照着跑） ──
cat <<EOF

──────────────────────────────────────────────────────────────
安装完成。验证三件套：

  systemctl status ${SERVICE_NAME}          # active (running) 且无 restart 循环
  ss -x | grep updater                       # 看到 socket 文件（0660 root:updater）
  curl -s http://127.0.0.1:48880/api/health  # api 活着（updater 本身没有 HTTP）

手动发一条 check 请求（本机 CLI 通道，secret 未配或已配都可）：
  见 tools/updater/README.md 的 nc -U 示例。

日志跟踪：journalctl -u ${SERVICE_NAME} -f
──────────────────────────────────────────────────────────────
EOF
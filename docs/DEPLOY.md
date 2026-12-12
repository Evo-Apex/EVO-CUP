# 部署指南（生产 / 演示）

> 目标：一条命令起全栈（Postgres + Redis + API + nginx），空库只建一个初始管理员，不带任何演示数据。
> 演示/测试环境用环境变量覆盖即可，不需要改代码。

## 1. 生产部署（默认）

```bash
cp .env.example .env          # 首次
# 至少改这三项（不要用默认值）：
#   JWT_SECRET=<32 字节以上随机串>
#   BOOTSTRAP_ADMIN_USERNAME / BOOTSTRAP_ADMIN_PASSWORD（首次启动建超管，8 位以上）
#   CORS_ORIGINS=https://你的域名

docker compose up -d --build
docker compose ps             # 四个容器都应是 Up / healthy
curl -s localhost:48880/api/health
```

- 默认端口：Web `48773`、API `48880`、Postgres `48532`、Redis `48379`（都可在 `.env` 改）。
- `SEED_DEMO` 默认 **false**：空库不会写入演示用户 / 队伍 / 赛事。
- 首次启动若配置了 `BOOTSTRAP_ADMIN_*`，会创建一个超管；账号已存在则跳过，**不会覆盖密码**。
- 登录后第一件事：在「个人资料」改密码；上线前确认：
  - `CAPTCHA_DEV_CODE` 为空；
  - `RATE_LIMIT_ENABLED=true`；
  - `JWT_SECRET` 不是演示值（启动日志会警告）；
  - 上传目录是命名卷（compose 已配 `apexnexus-uploads`）。
- 反向代理 / HTTPS：Web 容器里的 nginx 负责 `/api/` 与 `/uploads/` 反代；
  前面再挂一层 HTTPS 反代时，把 `TRUSTED_PROXIES` 设成上游网段（默认已包含内网段）。

## 2. 演示 / 端到端测试环境

```bash
# 冷门端口 + 种子数据 + 联调验证码（不要在生产开）
SEED_DEMO=true \
RATE_LIMIT_ENABLED=false \
CAPTCHA_DEV_CODE=246810 \
SIGNUP_DAILY_LIMIT=200 \
API_PORT=49880 WEB_PORT=49773 POSTGRES_PORT=49532 REDIS_PORT=49379 \
docker compose up -d --build

API_BASE=http://127.0.0.1:49880/api CAPTCHA_DEV_CODE=246810 \
  node frontend/scripts/api-e2e.mjs
```

- 种子账号：`referee`（超管）/ `ops`、`ops2`（维护员）/ `caster`（主播），密码 `apexnexus2026`；
  生产部署请勿开启 `SEED_DEMO`。
- E2E 脚本自带清理（创建的用户/赛事/消息都会删），可重复执行。

## 3. 清空数据（重新开始）

**方式 A：只清业务数据，保留表结构与管理账号**

```bash
docker compose exec postgres psql -U apex -d apexnexus -c "
TRUNCATE TABLE chat_reports, penalties, chat_blocklists, chat_moderation_events,
  chat_mutes, chat_messages, spectator_applications, tournament_applications,
  analytics_events, drop_picks, feedbacks, hall_comments, hall_likes, hall_posts,
  audit_logs, notifications, match_results, matches, registrations, news_posts,
  tournaments, team_invites, lft_posts, team_members, teams, users
RESTART IDENTITY CASCADE;"
```

> 这会连管理员一起清掉；重启 API 时 `BOOTSTRAP_ADMIN_*` 会重新建出初始管理员。

**方式 B：连库一起重置**

```bash
docker compose down -v        # -v 会删除 postgres / redis / uploads 三个命名卷
docker compose up -d --build
```

**方式 C：本机便携库（仅开发）**

```bash
D:\ApexNexus\.tmp\pg\pgsql\bin\pg_ctl.exe -D D:\ApexNexus\.tmp\pgdata stop
# 需要重置时删除 .tmp/pgdata 后重新 initdb
```

## 4. 备份

```bash
# 逻辑备份（含结构+数据）
docker compose exec -T postgres pg_dump -U apex apexnexus > backup-$(date +%F).sql
# 上传的图片
docker run --rm -v apexnexus_apexnexus-uploads:/data -v "%cd%":/backup alpine tar czf /backup/uploads.tgz -C /data .
```

## 4.5 EVO 域名主题

- 域名首段为 `evo`、`evo-*` 或以 `-evo` 结尾时，站点首开自动切到 EVO 皮肤（本地 localhost / 127.0.0.1 不切）；
- EVO 皮肤下隐藏「组队大厅 / 聊天 / 工具箱」，hero 为「EVO CUP 玩家社区」，favicon 为 `/assets/evo/evo.svg`；
- 已有用户皮肤选择不会被域名覆盖；EVO 域下不能切回其它皮肤。

## 4.6 权限分发（超管 → 合作伙伴/主播）

- 超管在「系统 → 权限」把权限逐格授予其它角色；`theme.manage` 只给域名/主题，`settings.manage` 给设置与备份开关。
- 后台菜单按权限显隐；设置页在无权限时只读，不会把 403 抛成红屏。
- 自动备份：设置页开启，每天写一份到 uploads/backup，保留 1-30 天；备份不含密码哈希。

## 4.7 角色与权限（v29）

- 「系统 → 权限」可建自定义角色（基础角色 + 勾权限）；合作方/主播给 base=maintainer 或 organizer 即可进后台。
- 用户改角色支持自建角色；后台菜单按权限显隐。
- 备份为全站数据（含用户密码哈希，恢复后可直接登录），仅 backup.restore 可恢复；请按敏感文件保管。

## 5. 常见排查

| 现象 | 检查 |
| --- | --- |
| API 起不来 / 反复重启 | `docker compose logs api`；多半是 `DATABASE_URL` 或 `JWT_SECRET` 没配 |
| **整站 /api 全部 502**（登录、验证码、埋点都挂） | ① `docker compose ps` 看 api 是否 Up/healthy；<br>② `docker compose logs api --tail 50` 找启动失败原因（数据库连不上 / JWT_SECRET / 迁移报错）；<br>③ 若 api 正常但仍 502：这是 nginx 启动时缓存了旧的容器 IP（api 重建后 IP 会变）。本版已改成运行时解析（resolver 127.0.0.11 + 变量 proxy_pass），**升级后需重启一次 web**：`docker compose restart web`；<br>④ 502 现在会返回 JSON `upstream_unavailable`，前端会把这句话直接显示出来。 |
| 502 / 静态页正常但接口 404 | nginx 的 `/api/` 反代目标是否指向 `api:8080` |
| 上传 413 | 反向代理层的 `client_max_body_size`（默认 4m）与 `UPLOAD_MAX_BYTES` |
| 登录页没有验证码 / 一直「加载失败」 | ① `curl -s https://域名/api/auth/captcha | head -c 120` 应返回 `{"data":{"image":"data:image/svg+xml;base64,...`；<br>② 返回 HTML 或 404 → `/api/` 没反代到后端（静态站只部署了前端）；<br>③ 返回 429 → 该出口 IP 触发了限流（验证码 120/min，注册 5/min），多人共享 NAT/CDN 出口时调大或临时设 `RATE_LIMIT_ENABLED=false` 验证；<br>④ 前端报错文案会直接显示 HTTP 状态与原因，照着查。 |
| 首页还有资讯卡片，点进去空白 | 已修：首页不再拼写死的示例资讯，空库时显示「暂无资讯」；若仍看到旧卡片，是浏览器缓存了旧 bundle，强刷即可 |
| 后台列表空 | 生产是空库，先建赛事/审核办赛申请；不要以为坏了 |

## 6. 发布检查清单

- [ ] `.env` 的 `JWT_SECRET` 已替换为随机长串
- [ ] `SEED_DEMO=false`、`CAPTCHA_DEV_CODE=`（空）
- [ ] `BOOTSTRAP_ADMIN_PASSWORD` 强密码，登录后已改
- [ ] `RATE_LIMIT_ENABLED=true`
- [ ] `docker compose ps` 四个容器 healthy
- [ ] `curl /api/health`、注册（带验证码）、后台登录、上传头像、聊天发送各走一遍
- [ ] 备份任务已挂（pg_dump + uploads 卷）

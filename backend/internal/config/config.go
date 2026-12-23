package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Config 汇总服务运行所需的全部环境变量。
type Config struct {
	Port                         string
	BindHost                     string
	EPManagerIDs, ShopManagerIDs []string
	DatabaseURL                  string
	RedisURL                     string
	JWTSecret                    string
	CORSOrigins                  []string
	SeedDemo                     bool

	// TrustedProxies 是允许携带 X-Forwarded-For / X-Real-IP 的上游代理网段（CIDR 或单个 IP）。
	// 只有直连对端落在这些网段里，才相信转发头里写的客户端 IP —— 否则任何人都能伪造 IP，
	// 限流与审计日志就失去意义。传 "none" 表示一个都不信（只认 RemoteAddr）。
	TrustedProxies []string
	// RateLimitEnabled 是限流总开关。生产必须开启；本地压测可用 RATE_LIMIT_ENABLED=false 关掉，
	// 否则单 IP 的压测会在第一秒就打满每分钟配额。
	RateLimitEnabled bool
	// CacheL1TTL 是进程内 L1 缓存的 TTL（挡在 Redis 前面）。0 表示关闭 L1。
	CacheL1TTL time.Duration
	// CaptchaDevCode 是本地联调 / 端到端测试用的验证码固定答案（生产必须为空）。
	CaptchaDevCode string
	// SignupDailyLimit 是「同一 IP 每天最多注册几个账号」，<=0 表示不限制。
	SignupDailyLimit int
	// 首次部署的初始超级管理员：SEED_DEMO 关闭后空库没有任何账号，
	// 用环境变量在启动时建一个，避免「部署完没人能登录后台」。
	BootstrapAdminUsername string
	BootstrapAdminEmail    string
	BootstrapAdminPassword string

	// UploadDir 是用户上传（头像 / 队徽 / 资讯封面）的落盘根目录。
	// 容器里指向挂载卷 /app/uploads；本地默认相对后端工作目录的 uploads。
	UploadDir string
	// UploadMaxBytes 是单个上传文件的上限（字节）。默认 2 MB：
	// 再大就要吃满 nginx 的 client_max_body_size 与内存，收益却很低。
	UploadMaxBytes int64

	// ---- 版本与自动更新对接（docs/plans/AUTO_UPDATE_CONTRACT.md §1 / §5 / §7）----

	// Version / GitSHA 是二进制身份，出现在 /api/health（Updater 更新完成后
	// 靠 version 字段复核是否跑上了新镜像，契约 §1.4 / §6.3 第 9 步）。
	// 优先级：ldflags 注入（CI 构建时 -X main.appVersion / -X main.gitSHA）>
	// 环境变量 APP_VERSION / GIT_SHA > 默认 "dev" / "unknown"。
	// Load 只读 env 这一层；ldflags 层是编译期变量、本包看不见，由 main.go
	// 在 Load 返回后覆盖（契约 §1.3 的优先级就是在 main.go 里落地的）。
	Version string
	GitSHA  string
	// UpdaterSocket 是宿主机 Updater 守护进程的 Unix socket 在容器内的路径
	// （compose 固定挂载点，契约 §3）。默认 /run/apexnexus-updater.sock；
	// 本地没跑 Updater 时 compose 会把这个路径挂成空目录，
	// /admin/update/* 据此回 503 updater_unavailable（契约 §7.1）。
	UpdaterSocket string
	// UpdateHMACSecret 与 Updater 侧 config.env 共享，签 socket 请求用（契约 §5.2）。
	// 空 = 未配置：Updater 对签名请求 fail-closed 全部拒绝，
	// 所以三个更新接口一起吼 500 updater_auth 时，第一个该查的就是它。
	UpdateHMACSecret string
}

const (
	// defaultTrustedProxies 除本机/docker 网桥外还带 Cloudflare 官方回源网段
	// （ips-v4 / ips-v6，2026-12 快照）。CF 写进 XFF 的链是「真实客户端, 边缘」，
	// 边缘不在可信列表里时 resolver 右往左会停在边缘 IP —— 注册日配额就按
	// 「边缘」计数，同一 PoP 后面的用户互相误伤（波 K 的病根）。
	defaultTrustedProxies = "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7," +
		"173.245.48.0/20,103.21.244.0/22,103.22.200.0/22,103.31.4.0/22,141.101.64.0/18," +
		"108.162.192.0/18,190.93.240.0/20,188.114.96.0/20,197.234.240.0/22,198.41.128.0/17," +
		"162.158.0.0/15,104.16.0.0/13,104.24.0.0/14,172.64.0.0/13,131.0.72.0/22," +
		"2400:cb00::/32,2606:4700::/32,2803:f800::/32,2405:b500::/32,2405:8100::/32,2a06:98c0::/29,2c0f:f248::/32"
	defaultCacheL1TTL = 200 * time.Millisecond
)

// Load 读取环境变量并给出可直接本地开发的默认值。
func Load() Config {
	redisURL := env("REDIS_URL", "redis://localhost:48379/0")
	// 本机独立预览可显式选择内存模式，避免读写其他开发实例的缓存和候补队列。
	if strings.EqualFold(redisURL, "off") {
		redisURL = ""
	}
	return Config{
		Port:           env("PORT", "48880"),
		BindHost:       env("BIND_HOST", ""),
		EPManagerIDs:   splitCSV(os.Getenv("EP_MANAGER_IDS")),
		ShopManagerIDs: splitCSV(os.Getenv("SHOP_MANAGER_IDS")),
		DatabaseURL:    env("DATABASE_URL", "postgres://apex:apex@localhost:48532/apexnexus?sslmode=disable"),
		RedisURL:       redisURL,
		JWTSecret:      env("JWT_SECRET", "apexnexus-dev-secret"),
		CORSOrigins:    splitCSV(env("CORS_ORIGINS", "http://localhost:48773,http://127.0.0.1:48773")),
		SeedDemo:       envBool("SEED_DEMO", true),

		TrustedProxies:   trustedProxies(),
		RateLimitEnabled: envBool("RATE_LIMIT_ENABLED", true),
		CacheL1TTL:       envMillis("CACHE_L1_TTL_MS", defaultCacheL1TTL),

		CaptchaDevCode: env("CAPTCHA_DEV_CODE", ""),
		// 波 K 放宽：5/天在 CF 边缘误伤下太紧；真实 IP 修好后 10/天留给宿舍/网吧
		// 这类 NAT 出口，批量刷号仍有验证码 + 唯一性 + 20/min 桶三道闸兜着。
		SignupDailyLimit: envInt("SIGNUP_DAILY_LIMIT", 10),

		BootstrapAdminUsername: env("BOOTSTRAP_ADMIN_USERNAME", ""),
		BootstrapAdminEmail:    env("BOOTSTRAP_ADMIN_EMAIL", ""),
		BootstrapAdminPassword: env("BOOTSTRAP_ADMIN_PASSWORD", ""),

		UploadDir:      env("UPLOAD_DIR", "uploads"),
		UploadMaxBytes: envInt64("UPLOAD_MAX_BYTES", 2<<20),

		// 版本 / 更新对接：env 层默认值即契约 §1.3 的最低优先级（dev/unknown）；
		// ldflags 注入非空时由 main.go 覆盖 Version / GitSHA。
		Version:          env("APP_VERSION", "dev"),
		GitSHA:           env("GIT_SHA", "unknown"),
		UpdaterSocket:    env("UPDATER_SOCKET", "/run/apexnexus-updater.sock"),
		UpdateHMACSecret: env("UPDATE_HMAC_SECRET", ""),
	}
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		return fallback
	}
	return v
}

// envMillis 把毫秒数环境变量读成 Duration；未设置时用 fallback，非法值同样回落。
// envInt 读取整数环境变量；非法值回落到默认值（不因为一个笔误让服务起不来）。
func envInt(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return v
}

// envInt64 读取 64 位整数环境变量（文件大小上限这类值不适合用 int：
// 32 位平台上 int 只有 2GB 出头，虽然 2MB 够用，但类型选择应该按语义走）。
// 非法值同样回落默认值，不因为一个笔误让服务起不来。
func envInt64(key string, fallback int64) int64 {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return fallback
	}
	return v
}

func envMillis(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms < 0 {
		return fallback
	}
	return time.Duration(ms) * time.Millisecond
}

// trustedProxies 解析可信代理网段；显式写 none / off 表示一个都不信。
func trustedProxies() []string {
	raw := strings.TrimSpace(os.Getenv("TRUSTED_PROXIES"))
	switch strings.ToLower(raw) {
	case "none", "off", "false":
		return nil
	case "":
		return splitCSV(defaultTrustedProxies)
	}
	return splitCSV(raw)
}

func splitCSV(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

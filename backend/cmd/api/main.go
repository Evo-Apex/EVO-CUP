package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/joho/godotenv"
	"github.com/redis/go-redis/v9"

	"github.com/YtMour/ApexNexus/backend/internal/captcha"
	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/httpapi"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/YtMour/ApexNexus/backend/internal/updateclient"
	"github.com/YtMour/ApexNexus/backend/internal/upload"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// ldflags 注入目标（契约 §1.2）：
//
//	go build -trimpath -ldflags "-s -w -X main.appVersion=${APP_VERSION} -X main.gitSHA=${GIT_SHA}" ./cmd/api
//
// CI 在构建镜像时把 git tag 与短哈希烧进这里；本地 go run 没注入时两者是空串，
// 版本就退回 config.Load() 从环境变量读到的值（APP_VERSION / GIT_SHA）。
var (
	appVersion string
	gitSHA     string
)

func main() {
	// 端口/数据库地址统一读仓库根目录 .env；容器内由 compose 注入环境变量。
	if err := godotenv.Load("../.env", ".env"); err != nil {
		log.Printf("dotenv: 未读取到 .env（容器内可忽略）：%v", err)
	}
	cfg := config.Load()
	// 契约 §1.3 的版本优先级：ldflags > 环境变量 APP_VERSION / GIT_SHA > dev/unknown。
	// Load() 只读 env 层；编译期注入了 ldflags 变量就以它为准——compose 的
	// ENV APP_VERSION 只供展示、可能滞后于 .env，而二进制里的值才是「真在跑的这个」
	// （Updater 更新后复核版本读的正是 /api/health 里这条链路）。
	if strings.TrimSpace(appVersion) != "" {
		cfg.Version = appVersion
	}
	if strings.TrimSpace(gitSHA) != "" {
		cfg.GitSHA = gitSHA
	}
	if strings.Contains(cfg.JWTSecret, "change-me") || cfg.JWTSecret == "apexnexus-dev-secret" {
		log.Printf("SECURITY WARNING: JWT_SECRET 仍是演示值，上线前必须替换为 32 字节以上随机密钥")
	}

	db, err := database.Open(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	if err := database.Migrate(db); err != nil {
		log.Fatalf("migrate: %v", err)
	}

	alloc := buildAllocator(cfg)
	hub := events.NewHub()
	svc := service.New(db, alloc, hub, cfg.JWTSecret)

	// v33 · C6：内置角色定义行补种。只补「查无此 key」的行（活行与墓碑都算有），
	// 不覆盖后台的编辑；失败只日志，roleDefinition 会落回代码合成定义。
	svc.EnsureBuiltinRoleRows()

	// 用户上传（头像 / 队徽 / 资讯封面）的落盘存储。这里只负责构造并做一次目录探活：
	// 容器里 compose 会把命名卷挂到 /app/uploads，卷权限配错时在启动日志里就能看到，
	// 而不是等用户第一次上传才 500。上传不可用不影响其它接口，所以只告警、不退出。
	uploadStore := upload.NewStore(cfg.UploadDir, cfg.UploadMaxBytes)
	if err := ensureUploadDir(uploadStore.UploadDir()); err != nil {
		log.Printf("upload: 目录不可用（上传接口会报错）：%v", err)
	} else {
		log.Printf("upload: 目录=%s 单文件上限=%d 字节", uploadStore.UploadDir(), uploadStore.MaxBytes())
	}

	// 注册验证码：TTL/尝试次数用默认值，只有联调固定答案与日配额来自配置。
	// 默认内存实现；下面如果发现 Redis 可用，会换成跨实例共享的实现。
	svc.Captcha = captcha.New(captcha.Options{DevCode: cfg.CaptchaDevCode})
	svc.SignupGuard = captcha.NewSignupGuard(cfg.SignupDailyLimit)
	if cfg.CaptchaDevCode != "" {
		log.Printf("SECURITY WARNING: CAPTCHA_DEV_CODE 已启用（任何有效验证码 id + 固定答案都能通过），仅限本地联调 / 端到端测试")
	}
	if cfg.SignupDailyLimit <= 0 {
		log.Printf("signup: 每 IP 日配额未启用（SIGNUP_DAILY_LIMIT<=0）")
	} else {
		log.Printf("signup: 每 IP 每日最多 %d 个新账号", cfg.SignupDailyLimit)
	}

	// 读缓存单独一条连接：连不上只打日志，缓存层自己会熔断降级，业务照常启动。
	if cacheClient := buildCacheClient(cfg); cacheClient != nil {
		svc.AttachCache(cacheClient, cfg.CacheL1TTL)
		// 验证码与注册配额同样外置：多实例下「A 签发 B 校验」才有意义。
		// 连接不健康时保持内存实现，避免注册路径多出两次超时往返。
		if pingRedis(cacheClient) {
			svc.Captcha = captcha.NewRedisStore(cacheClient, captcha.Options{DevCode: cfg.CaptchaDevCode})
			svc.SignupGuard = captcha.NewRedisSignupGuard(cacheClient, cfg.SignupDailyLimit)
			log.Println("captcha: 使用 Redis 存储（跨实例共享，失效自动回落内存）")
		} else {
			log.Println("captcha: Redis 不可用，使用进程内存储（单实例语义）")
		}
		if cfg.CacheL1TTL > 0 {
			log.Printf("cache-l1: 进程内 L1 已启用，TTL=%s（挡在 Redis 前）", cfg.CacheL1TTL)
		} else {
			log.Println("cache-l1: 进程内 L1 未启用（CACHE_L1_TTL_MS=0），只走 Redis")
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	svc.HydrateFromDB(ctx)

	// 以前按局结算的 ELO 换成从 Overstat 的数据算（只在有旧记录时动一次）。
	if err := svc.MigrateEloToOverstat(); err != nil {
		log.Fatalf("elo: %v", err)
	}
	if cfg.SeedDemo {
		if err := service.SeedDemo(svc); err != nil {
			log.Printf("seed: %v", err)
		}
		if err := service.SeedExtraDemo(svc); err != nil {
			log.Printf("seed-extra: %v", err)
		}
	}

	// 初始管理员放在种子之后：seed 只在「users 表为空」时写演示库，
	// 若先建 owner，seed 会误判「数据库已有数据」而整套跳过。
	ensureBootstrapAdmin(svc, cfg)

	svc.StartJobs(ctx, 30*time.Second)

	// 服务恢复时先处理到期预约与补货，再按分钟刷新。多实例共享数据库锁。
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			if err := svc.ProcessShopReleases(time.Now().UTC()); err != nil {
				log.Printf("shop: %v", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()

	// 埋点 90 天保留任务（v33 · C12）：每 6 小时分批删除过期事件；
	// 失败只日志，不阻断 API。
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		svc.AnalyticsRetentionPurgeTick(ctx)
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				svc.AnalyticsRetentionPurgeTick(ctx)
			}
		}
	}()

	// 每小时检查一次自动备份：启用且今天还没备份时才写，失败只日志，不阻断 API。
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				svc.AutoBackupTick()
			}
		}
	}()

	// 自动更新调度器（波 P50）：每 60s 看一眼排程，北京时间到点且
	// 今天没跑过才开火（check → apply 同手动按钮一条 Updater 链路）。
	// client 无状态，构造一次复用。
	autoUpdateClient := updateclient.New(cfg.UpdaterSocket, cfg.UpdateHMACSecret)
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				svc.AutoUpdateTick(ctx, autoUpdateClient, time.Now())
			}
		}
	}()

	// 上传路由（POST /api/uploads）与 /uploads 静态目录在同一处挂载。
	router := httpapi.NewRouter(svc, cfg, uploadStore)
	log.Printf("security: 限流=%v 可信代理=%v CORS=%v",
		cfg.RateLimitEnabled, cfg.TrustedProxies, cfg.CORSOrigins)
	server := &http.Server{
		Addr:              net.JoinHostPort(cfg.BindHost, cfg.Port),
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("ApexNexus API listening on %s", server.Addr)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("listen: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("shutting down ...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("shutdown: %v", err)
	}
}

// ensureUploadDir 建好上传目录并写一次探针文件。
//
// 为什么要写探针：只 MkdirAll 通过不代表能写 —— 容器里命名卷常常是 root:root 0755，
// 非 root 用户可以 stat 但不能创建文件，只有真写一次才能在启动时发现问题。
// 探针写完立即删除，不在卷里留垃圾。
func ensureUploadDir(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	probe, err := os.CreateTemp(dir, ".write-probe-*")
	if err != nil {
		return err
	}
	name := probe.Name()
	if err := probe.Close(); err != nil {
		return err
	}
	return os.Remove(name)
}

// pingRedis 用一次短超时确认 Redis 可用性；失败只用于选择实现，不影响启动。
func pingRedis(client *redis.Client) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return client.Ping(ctx).Err() == nil
}

// buildAllocator 优先使用 Redis；连不上时降级为内存实现，保证本地开发可用。
func buildAllocator(cfg config.Config) lobby.Allocator {
	if cfg.RedisURL == "" {
		log.Println("redis: REDIS_URL 为空，使用内存分配器（仅限本地开发）")
		return lobby.NewMemory()
	}
	opts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		log.Printf("redis: URL 解析失败(%v)，降级为内存分配器", err)
		return lobby.NewMemory()
	}
	client := redis.NewClient(opts)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		log.Printf("redis: 连接失败(%v)，降级为内存分配器", err)
		return lobby.NewMemory()
	}
	log.Println("redis: 已连接，名额与候补使用 Redis 原子操作")
	return lobby.NewRedis(client)
}

// buildCacheClient 为热点只读接口的读缓存建一条独立连接。
//
// 与分配器不同：连不上时仍返回 client（而不是 nil），让 cache 层在自己的熔断窗口后
// 自动重试 —— Redis 恢复后无需重启进程即可继续吃缓存；连不上期间所有请求直查数据库。
func buildCacheClient(cfg config.Config) *redis.Client {
	if cfg.RedisURL == "" {
		log.Println("redis-cache: REDIS_URL 为空，读缓存不启用")
		return nil
	}
	opts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		log.Printf("redis-cache: URL 解析失败(%v)，读缓存不启用", err)
		return nil
	}
	client := redis.NewClient(opts)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		log.Printf("redis-cache: 连接失败(%v)，先以降级模式启动（缓存熔断，恢复后自愈）", err)
		return client
	}
	log.Println("redis-cache: 已连接，赛事列表 / 赛事详情 / 积分榜启用读缓存")
	return client
}

// ensureBootstrapAdmin 在启动时确保环境变量声明的初始管理员存在。
//
// 为什么不复用 seed：seed 会写入一整套演示数据（20 支队伍、演示赛事、测试账号），
// 生产环境既不需要也不该有；这里只建一个账号，且只在「查不到」时建，绝不重置已有密码。
func ensureBootstrapAdmin(svc *service.Service, cfg config.Config) {
	username := strings.TrimSpace(cfg.BootstrapAdminUsername)
	password := cfg.BootstrapAdminPassword
	if username == "" || password == "" {
		log.Println("bootstrap: 未配置 BOOTSTRAP_ADMIN_USERNAME / BOOTSTRAP_ADMIN_PASSWORD，跳过初始管理员")
		return
	}
	if len([]rune(password)) < 8 {
		log.Println("bootstrap: 初始管理员密码少于 8 位，已跳过（请改成强密码后重启）")
		return
	}

	var existing model.User
	err := svc.DB.Where("username = ?", username).First(&existing).Error
	if err == nil {
		if existing.Role == model.RoleAdmin {
			log.Printf("bootstrap: 管理员 %s 已存在，跳过创建", username)
		} else {
			log.Printf("bootstrap: 账号 %s 已存在但角色是 %s，未自动提权（请在后台处理）", username, existing.Role)
		}
		return
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		log.Printf("bootstrap: 查询管理员失败：%v", err)
		return
	}

	hash, hashErr := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if hashErr != nil {
		log.Printf("bootstrap: 密码哈希失败：%v", hashErr)
		return
	}
	email := strings.TrimSpace(cfg.BootstrapAdminEmail)
	if email == "" {
		email = username + "@apexnexus.local"
	}
	account := model.User{
		ID:           uuid.NewString(),
		Username:     username,
		Email:        strings.ToLower(email),
		PasswordHash: string(hash),
		Role:         model.RoleAdmin,
	}
	if createErr := svc.DB.Create(&account).Error; createErr != nil {
		log.Printf("bootstrap: 创建管理员失败：%v", createErr)
		return
	}
	log.Printf("bootstrap: 已创建初始管理员 %s（登录后请立即改密码）", username)
}

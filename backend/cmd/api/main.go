package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/joho/godotenv"
	"github.com/redis/go-redis/v9"

	"github.com/YtMour/ApexNexus/backend/internal/captcha"
	"github.com/YtMour/ApexNexus/backend/internal/config"
	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/events"
	"github.com/YtMour/ApexNexus/backend/internal/httpapi"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

func main() {
	// 端口/数据库地址统一读仓库根目录 .env；容器内由 compose 注入环境变量。
	if err := godotenv.Load("../.env", ".env"); err != nil {
		log.Printf("dotenv: 未读取到 .env（容器内可忽略）：%v", err)
	}
	cfg := config.Load()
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

	if cfg.SeedDemo {
		if err := service.SeedDemo(svc); err != nil {
			log.Printf("seed: %v", err)
		}
		if err := service.SeedExtraDemo(svc); err != nil {
			log.Printf("seed-extra: %v", err)
		}
	}

	svc.StartJobs(ctx, 30*time.Second)

	router := httpapi.NewRouter(svc, cfg)
	log.Printf("security: 限流=%v 可信代理=%v CORS=%v",
		cfg.RateLimitEnabled, cfg.TrustedProxies, cfg.CORSOrigins)
	server := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("ApexNexus API listening on :%s", cfg.Port)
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

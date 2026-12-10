package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/joho/godotenv"
	"github.com/redis/go-redis/v9"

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

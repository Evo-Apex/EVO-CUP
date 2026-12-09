package config

import (
	"os"
	"strconv"
	"strings"
)

// Config 汇总服务运行所需的全部环境变量。
type Config struct {
	Port        string
	DatabaseURL string
	RedisURL    string
	JWTSecret   string
	CORSOrigins []string
	SeedDemo    bool
}

// Load 读取环境变量并给出可直接本地开发的默认值。
func Load() Config {
	return Config{
		Port:        env("PORT", "48880"),
		DatabaseURL: env("DATABASE_URL", "postgres://apex:apex@localhost:48532/apexnexus?sslmode=disable"),
		RedisURL:    env("REDIS_URL", "redis://localhost:48379/0"),
		JWTSecret:   env("JWT_SECRET", "apexnexus-dev-secret"),
		CORSOrigins: splitCSV(env("CORS_ORIGINS", "http://localhost:48773,http://127.0.0.1:48773")),
		SeedDemo:    envBool("SEED_DEMO", true),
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

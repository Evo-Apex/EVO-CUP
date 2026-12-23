package config

import "testing"

func TestPreviewSettings(t *testing.T) {
	t.Setenv("BIND_HOST", "127.0.0.1")
	t.Setenv("REDIS_URL", "off")
	cfg := Load()
	if cfg.BindHost != "127.0.0.1" || cfg.RedisURL != "" {
		t.Fatal("独立预览必须隔离共享缓存")
	}
	t.Setenv("REDIS_URL", "")
	if Load().RedisURL == "" {
		t.Fatal("保留未显式停用 Redis 时的开发默认地址")
	}
}

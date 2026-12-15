package model

import (
	"os"
	"path/filepath"
	"testing"
)

// TestLegendsUniqueAndIconsExist 编号、中文名不能重复；网站里要有对应的图标文件。
func TestLegendsUniqueAndIconsExist(t *testing.T) {
	keys := map[string]bool{}
	names := map[string]bool{}
	for _, legend := range Legends() {
		if legend.Key == "" || legend.Name == "" || legend.Icon == "" {
			t.Fatalf("传奇信息不全：%+v", legend)
		}
		if keys[legend.Key] || names[legend.Name] {
			t.Fatalf("传奇重复：%+v", legend)
		}
		keys[legend.Key] = true
		names[legend.Name] = true
		if got, ok := LegendByKey(legend.Key); !ok || got != legend {
			t.Fatalf("LegendByKey(%q) = %+v, %v", legend.Key, got, ok)
		}
	}
	if _, ok := LegendByKey("assault"); ok {
		t.Fatal("不认识的编号应该找不到")
	}

	// 图标在前端目录里；只拿到后端代码（如 Docker 里只拷了 backend）时跳过这一段。
	dir := filepath.Join("..", "..", "..", "frontend", "public", "assets", "legends")
	if _, err := os.Stat(dir); err != nil {
		t.Skipf("找不到前端图标目录 %s，跳过图标检查", dir)
	}
	for _, legend := range Legends() {
		if _, err := os.Stat(filepath.Join(dir, legend.Icon)); err != nil {
			t.Fatalf("%s 的图标 %s 不存在", legend.Name, legend.Icon)
		}
	}
}

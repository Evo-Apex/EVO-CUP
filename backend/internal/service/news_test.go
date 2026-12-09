package service

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 资讯侧同样只测纯校验逻辑，不碰数据库。

func TestNormalizeNewsTitle(t *testing.T) {
	if _, err := normalizeNewsTitle("  "); err == nil {
		t.Fatal("blank title should be rejected")
	}
	if _, err := normalizeNewsTitle("abc"); err == nil {
		t.Fatal("3 characters should be rejected")
	}
	if _, err := normalizeNewsTitle("abcd"); err != nil {
		t.Fatalf("4 characters should be accepted: %v", err)
	}
	// 中文按 rune 计数：4 个汉字合法。
	if title, err := normalizeNewsTitle("  社区杯赛  "); err != nil || title != "社区杯赛" {
		t.Fatalf("cjk title should be trimmed and accepted, got %q %v", title, err)
	}
	if _, err := normalizeNewsTitle(strings.Repeat("标", 81)); err == nil {
		t.Fatal("81 characters should be rejected")
	}
	if _, err := normalizeNewsTitle(strings.Repeat("标", 80)); err != nil {
		t.Fatalf("80 characters should be accepted: %v", err)
	}
}

func TestNormalizeNewsSummary(t *testing.T) {
	if summary, err := normalizeNewsSummary("  一句话摘要  "); err != nil || summary != "一句话摘要" {
		t.Fatalf("summary should be trimmed, got %q %v", summary, err)
	}
	if _, err := normalizeNewsSummary(strings.Repeat("字", 281)); err == nil {
		t.Fatal("summary longer than 280 should be rejected")
	}
	if _, err := normalizeNewsSummary(strings.Repeat("字", 280)); err != nil {
		t.Fatalf("summary of exactly 280 should be accepted: %v", err)
	}
}

func TestNormalizeNewsTags(t *testing.T) {
	tags, err := normalizeNewsTags([]string{"  赛事预告 ", "", "赛事预告", "赛点制"})
	if err != nil {
		t.Fatalf("dedupe should not fail: %v", err)
	}
	if len(tags) != 2 {
		t.Fatalf("expected 2 unique tags, got %v", tags)
	}
	if tags[0] != "赛事预告" || tags[1] != "赛点制" {
		t.Fatalf("tags should be trimmed and sorted, got %v", tags)
	}

	if _, err := normalizeNewsTags([]string{strings.Repeat("标", 25)}); err == nil {
		t.Fatal("tag longer than 24 should be rejected")
	}
	many := make([]string, 0, newsTagsMax+1)
	for i := 0; i < newsTagsMax+1; i++ {
		many = append(many, string(rune('a'+i)))
	}
	if _, err := normalizeNewsTags(many); err == nil {
		t.Fatalf("more than %d tags should be rejected", newsTagsMax)
	}
}

func TestNormalizeNewsStatus(t *testing.T) {
	if status, err := normalizeNewsStatus("", model.NewsDraft); err != nil || status != model.NewsDraft {
		t.Fatalf("empty status should fall back to default, got %v %v", status, err)
	}
	if status, err := normalizeNewsStatus(" PUBLISHED ", model.NewsDraft); err != nil || status != model.NewsPublished {
		t.Fatalf("status should be trimmed and lowercased, got %v %v", status, err)
	}
	if _, err := normalizeNewsStatus("archived", model.NewsDraft); err == nil {
		t.Fatal("unknown status should be rejected")
	}
}

func TestNewsTagsSerializesAsArray(t *testing.T) {
	raw, err := json.Marshal(newsTags(nil))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(raw) != "[]" {
		t.Fatalf("empty tags should marshal to [], got %s", raw)
	}
	raw, err = json.Marshal(newsTags(model.StringList{"赛事预告"}))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(raw) != `["赛事预告"]` {
		t.Fatalf("tags marshalled unexpectedly: %s", raw)
	}
}

func TestNewsStatusValid(t *testing.T) {
	if !model.NewsDraft.Valid() || !model.NewsPublished.Valid() {
		t.Fatal("draft/published should be valid statuses")
	}
	if model.NewsStatus("deleted").Valid() {
		t.Fatal("unknown status must be invalid")
	}
}

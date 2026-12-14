package service

import (
	"net/http"
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 这些用例只覆盖纯函数 normalizeRankTier，不依赖数据库，CI 可直接跑。
//
// 为什么单独为它建测试文件：段位从自由文本改成 8 档枚举后，
// admin / LFT / 个人资料三条写路径都复用它；一旦归一化口径出错，
// 三处会同时放过非法值或误杀中文输入，所以把边界钉在这里最划算。

func TestNormalizeRankTierAcceptsAllTiers(t *testing.T) {
	// 8 档枚举值（小写）必须原样通过，返回的枚举与输入一一对应。
	for _, want := range model.RankTiers() {
		got, err := normalizeRankTier(string(want))
		if err != nil {
			t.Fatalf("tier %q must be accepted, got error %v", want, err)
		}
		if got != want {
			t.Fatalf("tier %q normalized to %q, want %q", want, got, want)
		}
	}
}

func TestNormalizeRankTierIsCaseInsensitive(t *testing.T) {
	// 前端下拉给的是小写，但运营后台 / 手工脚本可能传首字母大写的旧文案。
	cases := map[string]model.RankTier{
		"ROOKIE":   model.RankRookie,
		"Bronze":   model.RankBronze,
		"Silver":   model.RankSilver,
		"Gold":     model.RankGold,
		"Platinum": model.RankPlatinum,
		"Diamond":  model.RankDiamond,
		"MASTER":   model.RankMaster,
		"Predator": model.RankPredator,
	}
	for raw, want := range cases {
		got, err := normalizeRankTier(raw)
		if err != nil {
			t.Fatalf("raw %q must be accepted, got error %v", raw, err)
		}
		if got != want {
			t.Fatalf("raw %q normalized to %q, want %q", raw, got, want)
		}
	}
}

func TestNormalizeRankTierAcceptsChineseAliases(t *testing.T) {
	cases := map[string]model.RankTier{
		"菜鸟": model.RankRookie,
		"青铜": model.RankBronze,
		"白银": model.RankSilver,
		"黄金": model.RankGold,
		"铂金": model.RankPlatinum,
		"钻石": model.RankDiamond,
		"大师": model.RankMaster,
		"猎杀": model.RankPredator,
	}
	for raw, want := range cases {
		got, err := normalizeRankTier(raw)
		if err != nil {
			t.Fatalf("alias %q must be accepted, got error %v", raw, err)
		}
		if got != want {
			t.Fatalf("alias %q normalized to %q, want %q", raw, got, want)
		}
	}

	// 空白也要先裁掉：表单里带空格的中文别名不该被当成非法值。
	got, err := normalizeRankTier("  钻石 ")
	if err != nil || got != model.RankDiamond {
		t.Fatalf("trimmed alias must normalize to diamond, got %q err %v", got, err)
	}
}

func TestNormalizeRankTierEmptyIsValid(t *testing.T) {
	// 空串表示「玩家还没选段位」，属于合法状态，不是 400。
	for _, raw := range []string{"", " ", "\t\n", "   "} {
		got, err := normalizeRankTier(raw)
		if err != nil {
			t.Fatalf("blank input %q must be valid, got error %v", raw, err)
		}
		if got != "" {
			t.Fatalf("blank input %q must normalize to empty, got %q", raw, got)
		}
	}
}

func TestNormalizeRankTierRejectsUnknown(t *testing.T) {
	// 旧自由文本（"钻石 II" / "Apex Legend"）与拼写错误都必须被挡住，
	// 否则枚举列会重新收到无法比较的脏值。
	for _, raw := range []string{"钻石 II", "grandmaster", "Apex Legend", "王者", "masterr"} {
		_, err := normalizeRankTier(raw)
		if err == nil {
			t.Fatalf("raw %q must be rejected", raw)
		}
		appErr, ok := err.(*AppError)
		if !ok {
			t.Fatalf("raw %q must return *AppError, got %T", raw, err)
		}
		if appErr.Status != http.StatusBadRequest {
			t.Fatalf("raw %q must be 400, got %d", raw, appErr.Status)
		}
		if appErr.Message != "未知段位" {
			t.Fatalf("raw %q must report 未知段位, got %q", raw, appErr.Message)
		}
	}
}

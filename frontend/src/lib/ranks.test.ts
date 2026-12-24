// 波 P75：ranks.ts 单测——段位收敛逻辑（后端枚举/中文名/旧英文全称三路收敛）。
import { describe, expect, it } from "vitest";
import { RANK_TIERS, normalizeRank, rankMeta, rankLabel } from "./ranks";

describe("RANK_TIERS", () => {
  it("八段，菜鸟 → 猎杀顺序", () => {
    expect(RANK_TIERS).toHaveLength(8);
    expect(RANK_TIERS[0].value).toBe("rookie");
    expect(RANK_TIERS[7].value).toBe("predator");
    expect(RANK_TIERS.map((t) => t.label)).toEqual([
      "菜鸟", "青铜", "白银", "黄金", "铂金", "钻石", "大师", "猎杀",
    ]);
  });
});

describe("normalizeRank", () => {
  it("枚举值直收（含大小写）", () => {
    expect(normalizeRank("predator")).toBe("predator");
    expect(normalizeRank("PREDATOR")).toBe("predator");
    expect(normalizeRank("  gold  ")).toBe("gold");
  });

  it("中文名收敛", () => {
    expect(normalizeRank("猎杀")).toBe("predator");
    expect(normalizeRank("菜鸟")).toBe("rookie");
    expect(normalizeRank("铂金")).toBe("platinum");
  });

  it("旧数据英文全称兼容", () => {
    expect(normalizeRank("Apex Predator")).toBe("predator");
    expect(normalizeRank("Diamond")).toBe("diamond");
    expect(normalizeRank("Master Winner")).toBe("master");
  });

  it("空值与未知落空串", () => {
    expect(normalizeRank(null)).toBe("");
    expect(normalizeRank(undefined)).toBe("");
    expect(normalizeRank("")).toBe("");
    expect(normalizeRank("   ")).toBe("");
    expect(normalizeRank("钻石段位的猫")).toBe(""); // 不含任何段位子串
  });
});

describe("rankMeta / rankLabel", () => {
  it("已知段位出 meta，未知出 null", () => {
    expect(rankMeta("predator")?.label).toBe("猎杀");
    expect(rankMeta("猎杀")?.value).toBe("predator");
    expect(rankMeta(null)).toBeNull();
    expect(rankMeta("garbage")).toBeNull();
  });

  it("rankLabel 兜底「未填写」", () => {
    expect(rankLabel("silver")).toBe("白银");
    expect(rankLabel(null)).toBe("未填写");
    expect(rankLabel("nope")).toBe("未填写");
  });
});
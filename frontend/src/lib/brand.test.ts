// 波 P78：brand.ts 单测——皮肤→品牌映射 + 注册表回落。
import { describe, expect, it } from "vitest";
import { BRANDS, BRAND_APEXNEXUS, BRAND_EVO_CUP, DEFAULT_BRAND_ID, brandById, brandForSkin } from "./brand";

describe("BRANDS 注册表", () => {
  it("两套品牌，档案齐全", () => {
    expect(Object.keys(BRANDS)).toEqual(["apexnexus", "evo-cup"]);
    for (const brand of [BRAND_APEXNEXUS, BRAND_EVO_CUP]) {
      expect(brand.name.length).toBeGreaterThan(0);
      expect(brand.defaultTitle.length).toBeGreaterThan(0);
      expect(brand.themeColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(brand.logo.startsWith("/assets/")).toBe(true);
    }
  });

  it("默认品牌是 ApexNexus", () => {
    expect(DEFAULT_BRAND_ID).toBe("apexnexus");
  });
});

describe("brandForSkin（2026-12-15 维护者规则）", () => {
  it("evo 皮肤 → EVO CUP，其余皮肤一律站点默认", () => {
    expect(brandForSkin("evo").id).toBe("evo-cup");
    expect(brandForSkin("apex").id).toBe("apexnexus");
    expect(brandForSkin("ember").id).toBe("apexnexus");
  });
});

describe("brandById（脏数据不炸）", () => {
  it("已知 id 直取", () => {
    expect(brandById("evo-cup").name).toBe("EVO CUP");
    expect(brandById("apexnexus").name).toBe("ApexNexus");
  });

  it("未知 / 空 / null 回落站点默认", () => {
    expect(brandById("weird").name).toBe("ApexNexus");
    expect(brandById(null).name).toBe("ApexNexus");
    expect(brandById(undefined).name).toBe("ApexNexus");
    expect(brandById("").name).toBe("ApexNexus");
  });
});
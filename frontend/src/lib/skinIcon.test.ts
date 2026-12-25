// 波 P87：skinIcon 常量契约——页签图标路径指向真实资产 + 品牌色格式。
// useSkinIcon 是 DOM hook（node 环境无 document），测的是它依赖的常量面：
// 路径写错 / 资产被删，页签图标就静默变默认。
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BRAND_ICON_PNG,
  BRAND_ICON_SVG,
  EVO_ICON_PNG,
  EVO_LOGO,
  EVO_MASK_COLOR,
} from "./skinIcon";

// vitest 跑在 frontend/ 下，public 是相对 cwd 的固定位置。
const PUBLIC = path.resolve(process.cwd(), "public");

/** /assets/... 路径 → public 下的真实文件。 */
function assetPath(sitePath: string): string {
  return path.join(PUBLIC, sitePath);
}

describe("页签图标资产契约", () => {
  it("四个图标路径都指向 public 下真实存在的非空文件", () => {
    for (const sitePath of [EVO_LOGO, EVO_ICON_PNG, BRAND_ICON_SVG, BRAND_ICON_PNG]) {
      const full = assetPath(sitePath);
      expect(existsSync(full), `${sitePath} 不存在`).toBe(true);
      expect(statSync(full).size, `${sitePath} 是空文件`).toBeGreaterThan(0);
    }
  });

  it("EVO 与品牌图标是两组不同资产", () => {
    expect(EVO_LOGO).not.toBe(BRAND_ICON_SVG);
    expect(EVO_ICON_PNG).not.toBe(BRAND_ICON_PNG);
    expect(EVO_LOGO.startsWith("/assets/evo/")).toBe(true);
    expect(BRAND_ICON_SVG.startsWith("/assets/brand/")).toBe(true);
  });

  it("EVO mask 色是合法 hex（与 index.css --accent 同源）", () => {
    expect(EVO_MASK_COLOR).toMatch(/^#[0-9a-f]{6}$/);
  });
});
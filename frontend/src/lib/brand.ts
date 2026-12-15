import { createContext, useContext } from "react";

/**
 * 品牌注册表：站点级默认品牌 + 专门品牌。
 *
 * 规则（2026-12-15 维护者定的）：
 * - 站点其余页面一律用**站点默认品牌**（apexnexus，我们自己的）；
 * - 赛事是**专门品牌**的唯一来源：Tournament.brand = evo-cup 的赛事，
 *   它的详情页、分享海报与 SEO 用 EVO CUP 档案；其余一律站点默认。
 *
 * 加新品牌：往 BRANDS 里加一份档案，后端 normalizeTournamentBrand 的
 * 白名单同步加一个值，后台赛事表单的下拉多一个选项，就齐了。
 */

export type BrandId = "apexnexus" | "evo-cup";

/** 一份品牌档案：站点身份的全部可见值。 */
export interface BrandProfile {
  id: BrandId;
  /** 品牌全称（标题、JSON-LD、页脚版权）。 */
  name: string;
  /** 短名（导航、头像 alt）。 */
  shortName: string;
  /** 一句话定位（JSON-LD alternateName、欢迎幕布副标）。 */
  tagline: string;
  /** 浏览器标题兜底。 */
  defaultTitle: string;
  /** meta description 兜底。 */
  defaultDescription: string;
  /** 分享图（1:1 方图）。 */
  defaultImage: string;
  defaultImageWidth: number;
  defaultImageHeight: number;
  /** 站点 logo（JSON-LD、后台、关于页）。 */
  logo: string;
  logoWidth: number;
  logoHeight: number;
  /** theme-color meta。 */
  themeColor: string;
}

/** 站点默认品牌：ApexNexus（我们自己的）。 */
export const BRAND_APEXNEXUS: BrandProfile = {
  id: "apexnexus",
  name: "ApexNexus",
  shortName: "ApexNexus",
  tagline: "Apex 社区赛指挥中枢",
  defaultTitle: "ApexNexus · Apex 社区赛指挥中枢",
  defaultDescription:
    "ApexNexus 是面向 Apex 英雄玩家的社区赛平台：战队集结、20 队名额锁定、候补自动递补、赛程日历与 ALGS 实时积分榜。",
  defaultImage: "/assets/brand/apexnexus.png",
  defaultImageWidth: 1024,
  defaultImageHeight: 1024,
  logo: "/assets/brand/apexnexus.png",
  logoWidth: 1024,
  logoHeight: 1024,
  themeColor: "#06070a",
};

/** 专门品牌：EVO CUP（社区杯赛事专用）。 */
export const BRAND_EVO_CUP: BrandProfile = {
  id: "evo-cup",
  name: "EVO CUP",
  shortName: "EVO CUP",
  tagline: "Apex 社区赛指挥中心",
  defaultTitle: "EVO CUP · Apex 社区赛指挥中心",
  defaultDescription:
    "EVO CUP 是面向 Apex 英雄玩家的社区赛平台：战队集结、20 队名额锁定、候补自动递补、赛程日历与 ALGS 实时积分榜。",
  defaultImage: "/assets/evo/evo.png",
  defaultImageWidth: 1024,
  defaultImageHeight: 1024,
  logo: "/assets/evo/evo.png",
  logoWidth: 1024,
  logoHeight: 1024,
  themeColor: "#06070a",
};

/** 注册表：id → 档案（字面量键，Record 完整性检查才认）。 */
export const BRANDS: Record<BrandId, BrandProfile> = {
  apexnexus: BRAND_APEXNEXUS,
  "evo-cup": BRAND_EVO_CUP,
};

/** 站点默认品牌 id（没挂专门品牌的页面与赛事都用它）。 */
export const DEFAULT_BRAND_ID: BrandId = BRAND_APEXNEXUS.id;

/** 按 id 取档案；认不出的值一律回落站点默认（库里脏数据也不炸）。 */
export function brandById(id?: string | null): BrandProfile {
  if (id && (BRANDS as Record<string, BrandProfile>)[id]) {
    return BRANDS[id as BrandId];
  }
  return BRAND_APEXNEXUS;
}

/**
 * 当前品牌上下文。默认站点品牌；赛事详情页按 tournament.brand 包一层
 * BrandContext.Provider，里面的 SEO 与品牌文案自动切到专门品牌。
 */
export const BrandContext = createContext<BrandProfile>(BRAND_APEXNEXUS);

/** 读当前品牌档案（Provider 没包时拿到站点默认）。 */
export function useBrand(): BrandProfile {
  return useContext(BrandContext);
}
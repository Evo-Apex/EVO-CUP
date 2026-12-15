import type { Skin } from "@/store/preferences";
import { createContext, useContext } from "react";


/**
 * 品牌注册表：皮肤 → 品牌档案。
 *
 * 规则（2026-12-15 维护者定的）：
 * - 三套皮肤 apex / ember / evo，品牌只有两套：
 *   **ApexNexus**（我们自己的）是站点默认，apex 与 ember 皮肤都用它；
 *   **EVO CUP** 是专门品牌，只属于 evo 皮肤——也就是合并进来的 EVO 版本的门面。
 * - 页签图标、开场幕布、页脚早已各跟皮肤走，这份注册表把剩下的
 *   SEO / JSON-LD / og / 标题后缀也拉进同一套规则：皮肤一换，品牌跟着换。
 *
 * 加第三套品牌：往 BRANDS 加一份档案，brandForSkin 里挂上皮肤，就齐了。
 */

export type BrandId = "apexnexus" | "evo-cup";

/** 一份品牌档案：站点身份的全部可见值。 */
export interface BrandProfile {
  id: BrandId;
  /** 品牌全称（标题、JSON-LD、页脚版权）。 */
  name: string;
  /** 短名（导航、头像 alt）。 */
  shortName: string;
  /** 一句话定位（JSON-LD alternateName、开场幕布副标）。 */
  tagline: string;
  /** 浏览器标题兜底。 */
  defaultTitle: string;
  /** meta description 兜底。 */
  defaultDescription: string;
  /** 默认分享图。 */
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
    "ApexNexus 是面向 Apex 英雄玩家的社区赛平台：三人小队集结、20 队名额锁定、自动签到递补、赛程日历与 ALGS 实时积分榜。",
  defaultImage: "/assets/hero-arena.webp",
  defaultImageWidth: 1536,
  defaultImageHeight: 1024,
  logo: "/assets/brand/apexnexus.png",
  logoWidth: 1024,
  logoHeight: 1024,
  themeColor: "#06070a",
};

/** 专门品牌：EVO CUP（evo 皮肤，合并进来的 EVO 版本门面）。 */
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

/** 皮肤 → 品牌：evo 是专门品牌，其余皮肤一律站点默认。 */
export function brandForSkin(skin: Skin): BrandProfile {
  return skin === "evo" ? BRAND_EVO_CUP : BRAND_APEXNEXUS;
}

/** 按 id 取档案；认不出的值一律回落站点默认（脏数据也不炸）。 */
export function brandById(id?: string | null): BrandProfile {
  if (id && (BRANDS as Record<string, BrandProfile>)[id]) {
    return BRANDS[id as BrandId];
  }
  return BRAND_APEXNEXUS;
}
/** 站点默认品牌 id（没挂专门品牌的页面与赛事都用它）。 */
export const DEFAULT_BRAND_ID: BrandId = BRAND_APEXNEXUS.id;

/**
 * 当前品牌上下文。默认站点品牌；赛事详情页按 tournament.brand 包一层
 * BrandContext.Provider，里面的 SEO 与品牌文案自动切到专门品牌。
 */
export const BrandContext = createContext<BrandProfile>(BRAND_APEXNEXUS);

/** 读当前品牌档案（Provider 没包时拿到站点默认）。 */
export function useBrand(): BrandProfile {
  return useContext(BrandContext);
}

import { useEffect } from "react";

import type { Skin } from "@/store/preferences";

/* --------------------------------------------------------------------------
 * 品牌资源：EVO 分站用自己的三平面图标，apex / ember 仍用品牌 app 图标
 * -------------------------------------------------------------------------- */

export const EVO_LOGO = "/assets/evo/evo.svg";
export const EVO_ICON_PNG = "/assets/evo/evo.png";
/** 复用 index.css 里 EVO 的 --accent（#2f7bff），不新造色值。 */
export const EVO_MASK_COLOR = "#2f7bff";

/** 主站品牌图标（apex / ember 皮肤共用）：矢量优先，PNG 给不认 SVG 的页签兜底。 */
export const BRAND_ICON_SVG = "/assets/brand/favicon.svg";
export const BRAND_ICON_PNG = "/assets/brand/favicon-192.png";

/**
 * 页签图标跟着皮肤走。
 *
 * index.html 里的 <link rel="icon"> 是静态标签，浏览器只认 DOM 不认 React state，
 * 所以只能在这里按皮肤改 href：evo → EVO 三平面图标；apex / ember → 品牌 favicon。
 * 原始 href / color 记在 dataset 上，来回切都不叠加。
 *
 * 旧 bug：这个钩子定义完没人挂（合并时调用点丢了），页签永远停在 index.html
 * 的静态图标上——「其他主题里页签还是旧图标」就是它。AppShell 与 Seo 都挂：
 * /login 这类不经过 AppShell 的路由也能跟着皮肤换。
 */
export function useSkinIcon(skin: Skin) {
  useEffect(() => {
    const icons = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'),
    );
    for (const link of icons) {
      // 按 type 挑同族资源：SVG 标签配 SVG、PNG 标签配 PNG，不交叉错配。
      const href =
        skin === "evo"
          ? link.type === "image/png"
            ? EVO_ICON_PNG
            : EVO_LOGO
          : link.type === "image/png"
            ? BRAND_ICON_PNG
            : BRAND_ICON_SVG;
      link.setAttribute("href", href);
    }

    // Safari 固定标签页读 mask-icon：颜色写死在 index.html 里是品牌色，EVO 下一起换。
    const mask = document.head.querySelector<HTMLLinkElement>('link[rel="mask-icon"]');
    if (mask) {
      const originalColor = mask.dataset.skinColor ?? mask.getAttribute("color") ?? "";
      mask.dataset.skinColor = originalColor;
      mask.setAttribute("href", skin === "evo" ? EVO_LOGO : BRAND_ICON_SVG);
      mask.setAttribute("color", skin === "evo" ? EVO_MASK_COLOR : originalColor);
    }
  }, [skin]);
}
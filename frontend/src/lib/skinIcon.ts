import { useEffect } from "react";

import type { Skin } from "@/store/preferences";

/* --------------------------------------------------------------------------
 * 品牌资源：EVO 分站用自己的三平面图标，apex / ember 仍用品牌 app 图标
 * -------------------------------------------------------------------------- */

export const EVO_LOGO = "/assets/evo/evo.svg";
export const EVO_ICON_PNG = "/assets/evo/evo.png";
/** 复用 index.css 里 EVO 的 --accent（#2f7bff），不新造色值。 */
export const EVO_MASK_COLOR = "#2f7bff";

/**
 * 页签图标跟着皮肤走。
 *
 * index.html 里的 <link rel="icon"> 是静态标签，浏览器只认 DOM 不认 React state，
 * 所以只能在这里按皮肤改 href；原始 href / color 记在 dataset 上，
 * 切回 apex / ember 时原样还原，免得页签停在上一套皮肤。
 *
 * AppShell 与 Seo 都挂它：/login 这类不经过 AppShell 的路由（AuthPage 独立整页）
 * 也能跟着皮肤换页签图标。
 */
export function useSkinIcon(skin: Skin) {
  useEffect(() => {
    const icons = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'),
    );
    for (const link of icons) {
      const original = link.dataset.skinHref ?? link.getAttribute("href") ?? "";
      link.dataset.skinHref = original;
      // PNG 兜底那条要跟着换成 evo.png：href 换成 SVG、type 还写 image/png，浏览器会直接忽略
      const evoHref = link.type === "image/png" ? EVO_ICON_PNG : EVO_LOGO;
      link.setAttribute("href", skin === "evo" ? evoHref : original);
    }

    // Safari 固定标签页读 mask-icon，颜色写死在 index.html 里是品牌红，EVO 下要一起换
    const mask = document.head.querySelector<HTMLLinkElement>('link[rel="mask-icon"]');
    if (mask) {
      const originalHref = mask.dataset.skinHref ?? mask.getAttribute("href") ?? "";
      const originalColor = mask.dataset.skinColor ?? mask.getAttribute("color") ?? "";
      mask.dataset.skinHref = originalHref;
      mask.dataset.skinColor = originalColor;
      mask.setAttribute("href", skin === "evo" ? EVO_LOGO : originalHref);
      mask.setAttribute("color", skin === "evo" ? EVO_MASK_COLOR : originalColor);
    }
  }, [skin]);
}
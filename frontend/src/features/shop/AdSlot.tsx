import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { adBeacon } from "./beacon";
import type { ShopAd } from "./types";

/**
 * 波 P111：站点小广告位。position → GET /shop/ads?position= → 渲染。
 * 四处 placement：store_top（商城顶横幅）/ product_detail（商品详情侧栏）/
 * footer（站点页脚）/ sidebar（管理侧边栏底部）。60s staleTime，无数据不渲染。
 * 曝光 beacon 首渲染每广告一发 view，点击 click——都计入关联品牌日聚合。
 */
export type AdPosition = "store_top" | "product_detail" | "footer" | "sidebar";

export function AdSlot({ position, compact = false }: { position: AdPosition; compact?: boolean }) {
  const { data } = useQuery({
    queryKey: ["shop", "ads", position],
    queryFn: () => api.get<ShopAd[]>("/shop/ads?position=" + position),
    staleTime: 60_000,
    retry: false,
  });
  // 曝光 beacon：data 引用由 react-query 缓存保持稳定，不会循环发。
  useEffect(() => {
    if (!data) return;
    for (const ad of data) adBeacon(ad.id, "view");
  }, [data]);
  if (!data?.length) return null;
  return (
    <div className={compact ? "space-y-2" : "grid gap-3 sm:grid-cols-2"}>
      {data.map(ad => (
        <a
          key={ad.id}
          href={ad.linkUrl || "/store/brands/" + ad.brandId}
          target={ad.linkUrl ? "_blank" : undefined}
          rel={ad.linkUrl ? "noreferrer" : undefined}
          onClick={() => adBeacon(ad.id, "click")}
          className="group flex items-center gap-3 border border-line bg-panel px-3 py-2.5 transition-colors hover:border-flare/50"
        >
          <img
            src={ad.imageUrl}
            alt={ad.title}
            loading="lazy"
            className={compact ? "h-10 w-10 shrink-0 object-cover" : "h-14 w-14 shrink-0 object-cover"}
          />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-ink transition-colors group-hover:text-flare">{ad.title}</p>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">合作品牌</p>
          </div>
        </a>
      ))}
    </div>
  );
}
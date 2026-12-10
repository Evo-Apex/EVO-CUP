import { useState } from "react";

import type { ApexMap, MapPoi } from "@/lib/maps";
import type { DropTeam } from "@/lib/types";
import { cn } from "@/lib/utils";
import { buildOccupancy, tierLabel } from "@/features/drop/model";

const TIER_DOT: Record<string, string> = {
  hot: "border-ember bg-ember/85",
  mid: "border-flare bg-flare/85",
  cold: "border-ion bg-ion/85",
};

const TIER_LEGEND: { key: string; label: string; className: string }[] = [
  { key: "hot", label: "热门", className: "bg-ember" },
  { key: "mid", label: "常规", className: "bg-flare" },
  { key: "cold", label: "冷门", className: "bg-ion" },
];

/**
 * 16:9 跳点地图：底图 + 按 x/y 百分比叠加的可点 POI 圆点。
 * 每个点用一个 0×0 的锚点定位，圆点自身居中，队伍 tag 徽章向右展开，
 * 保证圆点中心始终压在坐标上；已选点挂 tag，选中点高亮脉冲，hover 出点位名。
 */
export function DropMapCanvas({
  map,
  mapLabel,
  teams,
  selectedPoiId,
  interactive,
  onSelect,
  className,
}: {
  map: ApexMap;
  /** 后端给的地图显示名，缺省用本地配置名。 */
  mapLabel?: string;
  teams: DropTeam[];
  selectedPoiId: string | null;
  interactive: boolean;
  onSelect: (poi: MapPoi) => void;
  className?: string;
}) {
  const [imageOk, setImageOk] = useState(true);
  const occupancy = buildOccupancy(map, teams);
  const takenCount = occupancy.size;
  const label = mapLabel || map.name;

  return (
    <div
      className={cn(
        "hud-frame relative aspect-video w-full overflow-hidden border border-line/80 bg-panel-2",
        className,
      )}
    >
      {imageOk ? (
        <img
          src={map.image}
          alt={`${label} 跳点地图`}
          loading="lazy"
          decoding="async"
          onError={() => setImageOk(false)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,var(--accent)_0%,transparent_55%),radial-gradient(circle_at_75%_75%,var(--accent-3)_0%,transparent_50%)] opacity-25" />
      )}

      {/* HUD 叠加：网格 + 暗角，保证圆点在任何底图上都看得清 */}
      <div className="hud-grid pointer-events-none absolute inset-0 opacity-25" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void/75 via-void/10 to-void/35" />

      <div className="pointer-events-none absolute left-2.5 top-2.5 z-20 flex flex-wrap items-center gap-1.5 sm:left-3 sm:top-3">
        <span className="border border-line/80 bg-void/85 px-2 py-0.5 font-display text-[10px] uppercase tracking-[0.22em] text-ink sm:text-[11px]">
          {label}
        </span>
        <span className="border border-line/70 bg-void/70 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.16em] text-muted">
          可选 {map.pois.length - takenCount}/{map.pois.length}
        </span>
      </div>

      {map.pois.map((poi) => {
        const holders = occupancy.get(poi.id) ?? [];
        const taken = holders.length > 0;
        const selected = selectedPoiId === poi.id;
        const selectable = interactive && !taken;
        const tooltipBelow = poi.y > 68;
        const tooltipAlign = poi.x < 20 ? "left-0" : poi.x > 80 ? "right-0" : "left-1/2 -translate-x-1/2";
        const holder = holders[0] ?? null;

        return (
          <div
            key={poi.id}
            className="group absolute z-10 h-0 w-0"
            style={{ left: `${poi.x}%`, top: `${poi.y}%` }}
          >
            <button
              type="button"
              aria-label={`${poi.name} · ${tierLabel(poi.tier)}${
                holder ? ` · 已被 ${holder.tag} 选走` : selectable ? " · 可选" : " · 不可选"
              }`}
              aria-disabled={!selectable}
              tabIndex={selectable ? 0 : -1}
              onClick={() => {
                if (selectable) onSelect(poi);
              }}
              className={cn(
                "absolute left-0 top-0 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full p-1.5 outline-none",
                selectable ? "cursor-pointer" : "cursor-not-allowed",
              )}
            >
              <span
                className={cn(
                  "block rounded-full border shadow-[0_0_0_1px_var(--bg)] transition-transform duration-150",
                  selected
                    ? "h-3 w-3 animate-hud-pulse ring-2 ring-ember ring-offset-1 ring-offset-void sm:h-3.5 sm:w-3.5"
                    : "h-2 w-2 sm:h-2.5 sm:w-2.5",
                  taken ? "border-muted/70 bg-void/90" : TIER_DOT[poi.tier ?? "cold"],
                  selectable && "group-hover:scale-125",
                )}
              />
            </button>

            {holder ? (
              <span
                className={cn(
                  "absolute left-2 top-0 -translate-y-1/2 whitespace-nowrap border px-1 py-[1px] font-mono text-[8px] uppercase leading-tight tracking-[0.1em] sm:text-[9px]",
                  selected
                    ? "border-ember/70 bg-ember/25 text-ink"
                    : "border-line/80 bg-void/85 text-ink",
                )}
              >
                {holder.tag}
                {holders.length > 1 ? ` +${holders.length - 1}` : ""}
              </span>
            ) : selected ? (
              <span className="absolute left-2 top-0 -translate-y-1/2 whitespace-nowrap border border-ember/70 bg-ember/25 px-1 py-[1px] font-mono text-[8px] uppercase tracking-[0.12em] text-ink sm:text-[9px]">
                已选
              </span>
            ) : null}

            <div
              className={cn(
                "pointer-events-none absolute z-30 whitespace-nowrap border border-line bg-void/95 px-2 py-1 opacity-0 shadow-[0_10px_30px_-12px_rgba(0,0,0,0.9)] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100",
                tooltipAlign,
                tooltipBelow ? "top-full mt-2" : "bottom-full mb-2",
              )}
            >
              <div className="font-display text-[11px] font-semibold tracking-wide text-ink">
                {poi.name}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
                {tierLabel(poi.tier)}
                {holder ? ` · ${holder.name}` : selectable ? " · 点击选点" : " · 不可选"}
              </div>
            </div>
          </div>
        );
      })}

      <div className="pointer-events-none absolute bottom-2 left-2.5 z-20 flex flex-wrap items-center gap-2.5 sm:bottom-3 sm:left-3">
        {TIER_LEGEND.map((item) => (
          <span
            key={item.key}
            className="inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted"
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", item.className)} />
            {item.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
          <span className="h-1.5 w-1.5 rounded-full border border-muted/70 bg-void" />
          已选
        </span>
      </div>

      {interactive ? (
        <div className="pointer-events-none absolute bottom-2 right-2.5 z-20 border border-ember/50 bg-ember/15 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.16em] text-ember sm:bottom-3 sm:right-3">
          轮到本队 · 点击点位
        </div>
      ) : null}
    </div>
  );
}

export default DropMapCanvas;

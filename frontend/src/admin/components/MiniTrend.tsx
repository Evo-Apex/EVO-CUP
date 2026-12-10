import { useId, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";

import { cn } from "@/lib/utils";

export interface TrendPoint {
  date: string;
  pageviews: number;
  sessions: number;
}

/* SVG 用百分比坐标 + preserveAspectRatio="none"：宽度随面板伸缩、高度固定，
 * 线宽靠 vector-effect: non-scaling-stroke 保住，不会被拉粗。
 * 文字与圆点一律放在 HTML 层，避免非等比缩放把字和点拉扁。 */

const TOP = 8;
/** 底部留 10% 给轴标签，线不会被日期压住。 */
const BOTTOM = 90;

function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const stepped =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 4 ? 4 : normalized <= 5 ? 5 : 10;
  return stepped * magnitude;
}

function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5, 10) : date;
}

export interface MiniTrendProps {
  points: TrendPoint[];
  height?: number;
  className?: string;
  /** 图例文案，交给调用方决定是否显示。 */
  ariaLabel?: string;
}

export function MiniTrend({
  points,
  height = 132,
  className,
  ariaLabel = "近 14 天页面浏览与会话趋势",
}: MiniTrendProps) {
  const gradientId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [hover, setHover] = useState<number | null>(null);
  const n = points.length;

  const geo = useMemo(() => {
    const peak = points.reduce((max, p) => Math.max(max, p.pageviews, p.sessions), 0);
    const yMax = niceCeil(peak);
    const yOf = (value: number) =>
      BOTTOM - (yMax <= 0 ? 0 : (Math.max(0, value) / yMax) * (BOTTOM - TOP));
    const xOf = (index: number) => (n <= 1 ? 50 : (index / (n - 1)) * 100);
    const line = (key: "pageviews" | "sessions") =>
      points
        .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(3)} ${yOf(p[key]).toFixed(3)}`)
        .join(" ");
    const pvPath = line("pageviews");
    const sePath = line("sessions");
    const area =
      n === 0
        ? ""
        : n === 1
          ? `M0 ${yOf(points[0].pageviews).toFixed(3)} L100 ${yOf(points[0].pageviews).toFixed(3)} L100 ${BOTTOM} L0 ${BOTTOM} Z`
          : `${pvPath} L100 ${BOTTOM} L0 ${BOTTOM} Z`;
    return { yMax, yOf, xOf, pvPath, sePath, area };
  }, [points, n]);

  if (n === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center border border-dashed border-line bg-void/30 font-mono text-[12px] uppercase tracking-[0.16em] text-muted",
          className,
        )}
        style={{ height }}
      >
        暂无流量数据
      </div>
    );
  }

  const active = hover !== null ? points[hover] : null;
  const activeX = hover !== null ? geo.xOf(hover) : 0;
  const activeY = active ? geo.yOf(Math.max(active.pageviews, active.sessions)) : 0;

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.round(Math.max(0, Math.min(1, ratio)) * (n - 1));
    setHover(index);
  };

  return (
    <div className={cn("relative w-full select-none", className)} style={{ height }}>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 block h-full w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.28 }} />
            <stop offset="100%" style={{ stopColor: "var(--accent)", stopOpacity: 0 }} />
          </linearGradient>
        </defs>

        {/* 网格：4 条 hairline，最后一条是基线 */}
        {[TOP, 28, 48, 69, BOTTOM].map((y, index) => (
          <line
            key={y}
            x1="0"
            y1={y}
            x2="100"
            y2={y}
            style={{ stroke: "var(--line)" }}
            strokeOpacity={index === 4 ? 0.9 : 0.45}
            strokeWidth={1}
            strokeDasharray={index === 4 ? undefined : "2 4"}
            vectorEffect="non-scaling-stroke"
          />
        ))}

        <path d={geo.area} style={{ fill: `url(#${gradientId})` }} stroke="none" />
        <path
          d={geo.sePath}
          fill="none"
          style={{ stroke: "var(--accent-2)" }}
          strokeWidth={1.4}
          strokeDasharray="4 3"
          strokeOpacity={0.85}
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={geo.pvPath}
          fill="none"
          style={{ stroke: "var(--accent)" }}
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />

        {hover !== null ? (
          <line
            x1={activeX}
            y1="0"
            x2={activeX}
            y2={BOTTOM}
            style={{ stroke: "var(--fg)" }}
            strokeOpacity={0.28}
            strokeWidth={1}
            strokeDasharray="2 3"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>

      {/* 圆点走 HTML，等比不随 SVG 拉扁 */}
      <div className="pointer-events-none absolute inset-0">
        <span
          className="absolute h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{
            left: `${geo.xOf(n - 1)}%`,
            top: `${geo.yOf(points[n - 1].pageviews)}%`,
            background: "var(--accent)",
          }}
        />
        <span
          className="absolute h-[4px] w-[4px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{
            left: `${geo.xOf(n - 1)}%`,
            top: `${geo.yOf(points[n - 1].sessions)}%`,
            background: "var(--accent-2)",
          }}
        />
        {active ? (
          <>
            <span
              className="absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-panel"
              style={{
                left: `${activeX}%`,
                top: `${geo.yOf(active.pageviews)}%`,
                background: "var(--accent)",
              }}
            />
            <span
              className="absolute h-[6px] w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-panel"
              style={{
                left: `${activeX}%`,
                top: `${geo.yOf(active.sessions)}%`,
                background: "var(--accent-2)",
              }}
            />
          </>
        ) : null}
      </div>

      {/* 命中层 */}
      <div
        className="absolute inset-0"
        onPointerMove={handleMove}
        onPointerLeave={() => setHover(null)}
      />

      {/* 轴标签：首 / 中 / 尾，密而不挤 */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
        <span>{shortDate(points[0].date)}</span>
        {n > 4 ? <span>{shortDate(points[Math.floor((n - 1) / 2)].date)}</span> : null}
        <span>{shortDate(points[n - 1].date)}</span>
      </div>

      {active ? (
        <div
          className="pointer-events-none absolute z-10 min-w-[7.5rem] border border-line bg-panel-2 px-2 py-1.5"
          style={{
            left: `${Math.min(88, Math.max(12, activeX))}%`,
            top: `${Math.min(70, Math.max(4, activeY))}%`,
            transform: "translate(-50%, calc(-100% - 8px))",
          }}
        >
          <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            {active.date}
          </div>
          <div className="mt-1 space-y-0.5">
            <div className="flex items-center justify-between gap-4 text-[12px]">
              <span className="flex items-center gap-1.5 text-muted">
                <span className="inline-block h-1.5 w-1.5" style={{ background: "var(--accent)" }} />
                PV
              </span>
              <span className="font-mono tabular-nums text-ink">
                {active.pageviews.toLocaleString("en-US")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 text-[12px]">
              <span className="flex items-center gap-1.5 text-muted">
                <span
                  className="inline-block h-1.5 w-1.5"
                  style={{ background: "var(--accent-2)" }}
                />
                会话
              </span>
              <span className="font-mono tabular-nums text-ink">
                {active.sessions.toLocaleString("en-US")}
              </span>
            </div>
          </div>
        </div>
      ) : null}

    </div>
  );
}

export default MiniTrend;

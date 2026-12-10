import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/* 运营台趋势图：PV / 会话双序列平滑面积图                                      */
/*   · 像素坐标渲染（ResizeObserver 量宽），字与点都不被非等比缩放拉扁            */
/*   · 曲线用 Catmull-Rom → 三次贝塞尔，顶部裁剪防过冲                           */
/*   · 只吃 admin shell 里的 token（--accent / --accent-2 / --line / --muted）   */
/* -------------------------------------------------------------------------- */

export interface TrendPoint {
  date: string;
  pageviews: number;
  sessions: number;
}

const PAD = { top: 18, right: 16, bottom: 28, left: 44 };

function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const stepped =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 4 ? 4 : normalized <= 5 ? 5 : 10;
  return stepped * magnitude;
}

function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 10_000) return `${Math.round(value / 1_000)}k`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function shortDate(date: string): string {
  return date.length >= 10 ? date.slice(5, 10) : date;
}

type XY = { x: number; y: number };

/** Catmull-Rom 转贝塞尔：视觉上是平滑曲线，节点仍然穿过真实数据点。 */
function smoothPath(points: XY[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  let d = `M${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x.toFixed(2)} ${cp1y.toFixed(2)},${cp2x.toFixed(2)} ${cp2y.toFixed(2)},${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export interface AreaTrendProps {
  points: TrendPoint[];
  height?: number;
  /** 撑满父容器高度（父级需要有确定高度）；用于 8 栏主图跟随同排面板。 */
  fill?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function AreaTrend({
  points,
  height = 268,
  fill = false,
  className,
  ariaLabel = "页面浏览与会话趋势",
}: AreaTrendProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(0);
  const [boxHeight, setBoxHeight] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const pvGradientId = `pv-${rawId}`;
  const seGradientId = `se-${rawId}`;
  const clipId = `clip-${rawId}`;

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      setWidth(Math.max(0, Math.floor(rect?.width ?? node.getBoundingClientRect().width)));
      if (fill) {
        setBoxHeight(Math.max(0, Math.floor(rect?.height ?? node.getBoundingClientRect().height)));
      }
    });
    observer.observe(node);
    const initial = node.getBoundingClientRect();
    setWidth(Math.max(0, Math.floor(initial.width)));
    if (fill) setBoxHeight(Math.max(0, Math.floor(initial.height)));
    return () => observer.disconnect();
  }, [fill]);

  const drawHeight = fill ? Math.max(200, boxHeight) : height;

  const geo = useMemo(() => {
    const n = points.length;
    const innerW = Math.max(10, width - PAD.left - PAD.right);
    const innerH = Math.max(10, drawHeight - PAD.top - PAD.bottom);
    const baseY = PAD.top + innerH;
    const peak = points.reduce((max, p) => Math.max(max, p.pageviews, p.sessions), 0);
    const yMax = niceCeil(peak);
    const xAt = (index: number) =>
      n <= 1 ? PAD.left + innerW / 2 : PAD.left + (index / (n - 1)) * innerW;
    const yAt = (value: number) =>
      yMax <= 0 ? baseY : baseY - (Math.max(0, value) / yMax) * innerH;

    const pvPoints: XY[] = points.map((p, i) => ({ x: xAt(i), y: yAt(p.pageviews) }));
    const sePoints: XY[] = points.map((p, i) => ({ x: xAt(i), y: yAt(p.sessions) }));
    const pvLine = smoothPath(pvPoints);
    const seLine = smoothPath(sePoints);
    const areaOf = (line: string) =>
      n === 0
        ? ""
        : `${line} L${xAt(n - 1).toFixed(2)} ${baseY.toFixed(2)} L${xAt(0).toFixed(2)} ${baseY.toFixed(2)} Z`;

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      ratio,
      value: yMax * ratio,
      y: yAt(yMax * ratio),
    }));

    const labelCount = width < 520 ? 4 : 6;
    const step = Math.max(1, Math.ceil((n - 1) / Math.max(1, labelCount - 1)));
    const labelIndices: number[] = [];
    for (let i = 0; i < n; i += step) labelIndices.push(i);
    if (n > 0 && labelIndices[labelIndices.length - 1] !== n - 1) {
      const last = labelIndices[labelIndices.length - 1] ?? 0;
      if (n - 1 - last < step * 0.6 && labelIndices.length > 1) {
        labelIndices[labelIndices.length - 1] = n - 1;
      } else {
        labelIndices.push(n - 1);
      }
    }

    return {
      innerW,
      baseY,
      yMax,
      xAt,
      yAt,
      pvPoints,
      sePoints,
      pvLine,
      seLine,
      pvArea: areaOf(pvLine),
      seArea: areaOf(seLine),
      ticks,
      labelIndices,
    };
  }, [points, width, drawHeight]);

  const active = hover !== null ? points[hover] : null;
  const activeX = hover !== null ? geo.xAt(hover) : 0;
  const activeTop = active ? Math.min(geo.yAt(active.pageviews), geo.yAt(active.sessions)) : 0;
  const tooltipLeft = width > 0 ? Math.min(width - 76, Math.max(76, activeX)) : 0;
  const tooltipBelow = activeTop < 112;

  const handleMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const node = svgRef.current;
    const n = points.length;
    if (!node || n === 0) return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0) return;
    const local = event.clientX - rect.left;
    const ratio = (local - PAD.left) / geo.innerW;
    const index = Math.round(ratio * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, index)));
  };

  if (points.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center border border-dashed border-line bg-void/30 font-mono text-[12px] uppercase tracking-[0.18em] text-muted",
          className,
        )}
        style={{ height: fill ? "100%" : height }}
      >
        暂无趋势数据
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      className={cn("relative w-full select-none", className)}
      style={{ height: fill ? "100%" : height }}
      onPointerLeave={() => setHover(null)}
    >
      {width > 0 ? (
        <svg
          ref={svgRef}
          width={width}
          height={drawHeight}
          viewBox={`0 0 ${width} ${drawHeight}`}
          className="block max-w-full overflow-hidden"
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            <linearGradient id={pvGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.26 }} />
              <stop offset="62%" style={{ stopColor: "var(--accent)", stopOpacity: 0.06 }} />
              <stop offset="100%" style={{ stopColor: "var(--accent)", stopOpacity: 0 }} />
            </linearGradient>
            <linearGradient id={seGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: "var(--accent-2)", stopOpacity: 0.16 }} />
              <stop offset="100%" style={{ stopColor: "var(--accent-2)", stopOpacity: 0 }} />
            </linearGradient>
            <clipPath id={clipId}>
              <rect
                x={PAD.left - 6}
                y={PAD.top - 10}
                width={geo.innerW + 12}
                height={drawHeight - PAD.top - PAD.bottom + 14}
              />
            </clipPath>
          </defs>

          {/* 网格 + Y 轴刻度 */}
          {geo.ticks.map((tick) => (
            <g key={tick.ratio}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={tick.y}
                y2={tick.y}
                style={{ stroke: "var(--line)" }}
                strokeOpacity={tick.ratio === 0 ? 0.95 : 0.42}
                strokeWidth={1}
                strokeDasharray={tick.ratio === 0 ? undefined : "2 6"}
                shapeRendering="crispEdges"
              />
              <text
                x={PAD.left - 10}
                y={tick.y}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={9}
                style={{ fill: "var(--muted)", fontFamily: "var(--font-mono-family)" }}
              >
                {formatCompact(tick.value)}
              </text>
            </g>
          ))}

          {/* X 轴日期 */}
          {geo.labelIndices.map((index) => {
            const x = geo.xAt(index);
            const anchor = index === 0 ? "start" : index === points.length - 1 ? "end" : "middle";
            return (
              <text
                key={`${points[index]?.date ?? index}-${index}`}
                x={x}
                y={drawHeight - 8}
                textAnchor={anchor}
                fontSize={9}
                style={{ fill: "var(--muted)", fontFamily: "var(--font-mono-family)" }}
              >
                {shortDate(points[index]?.date ?? "")}
              </text>
            );
          })}

          <g clipPath={`url(#${clipId})`}>
            <path d={geo.seArea} style={{ fill: `url(#${seGradientId})` }} stroke="none" />
            <path d={geo.pvArea} style={{ fill: `url(#${pvGradientId})` }} stroke="none" />

            <path
              d={geo.seLine}
              fill="none"
              style={{ stroke: "var(--accent-2)" }}
              strokeWidth={1.4}
              strokeOpacity={0.9}
              strokeDasharray="4 3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={geo.pvLine}
              fill="none"
              style={{ stroke: "var(--accent)" }}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {hover !== null && active ? (
              <>
                <line
                  x1={activeX}
                  x2={activeX}
                  y1={PAD.top - 6}
                  y2={geo.baseY}
                  style={{ stroke: "var(--fg)" }}
                  strokeOpacity={0.22}
                  strokeWidth={1}
                  strokeDasharray="3 4"
                />
                <circle
                  cx={activeX}
                  cy={geo.yAt(active.sessions)}
                  r={3.2}
                  style={{ fill: "var(--panel)", stroke: "var(--accent-2)" }}
                  strokeWidth={1.6}
                />
                <circle
                  cx={activeX}
                  cy={geo.yAt(active.pageviews)}
                  r={3.6}
                  style={{ fill: "var(--panel)", stroke: "var(--accent)" }}
                  strokeWidth={1.8}
                />
              </>
            ) : null}

            {/* 末点标记 */}
            <circle
              cx={geo.xAt(points.length - 1)}
              cy={geo.yAt(points[points.length - 1].sessions)}
              r={2.4}
              style={{ fill: "var(--accent-2)" }}
            />
            <circle
              cx={geo.xAt(points.length - 1)}
              cy={geo.yAt(points[points.length - 1].pageviews)}
              r={2.8}
              style={{ fill: "var(--accent)" }}
            />
          </g>

          {/* 命中层 */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={geo.innerW}
            height={drawHeight - PAD.top - PAD.bottom}
            fill="transparent"
            onPointerMove={handleMove}
            onPointerEnter={handleMove}
          />
        </svg>
      ) : null}

      {active ? (
        <div
          className="pointer-events-none absolute z-10 w-[9.5rem] border border-line bg-panel-2 px-2.5 py-2 shadow-[0_12px_32px_-18px_rgba(0,0,0,0.9)]"
          style={{
            left: tooltipLeft,
            top: tooltipBelow ? activeTop + 12 : activeTop - 10,
            transform: tooltipBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
          }}
        >
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
            {active.date}
          </div>
          <div className="mt-1.5 space-y-1">
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                <span className="inline-block h-1.5 w-3" style={{ background: "var(--accent)" }} />
                PV
              </span>
              <span className="font-mono text-[12px] tabular-nums text-ink">
                {active.pageviews.toLocaleString("en-US")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                <span
                  className="inline-block h-1.5 w-3"
                  style={{ background: "var(--accent-2)" }}
                />
                会话
              </span>
              <span className="font-mono text-[12px] tabular-nums text-ink">
                {active.sessions.toLocaleString("en-US")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-line/70 pt-1">
              <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                会话/PV
              </span>
              <span className="font-mono text-[12px] tabular-nums text-muted">
                {active.pageviews > 0
                  ? `${Math.round((active.sessions / active.pageviews) * 100)}%`
                  : "—"}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default AreaTrend;

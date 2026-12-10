import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ClipboardCheck,
  Eye,
  Inbox,
  MessageSquareWarning,
  RefreshCw,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { CountUp } from "@/components/fx/CountUp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { formatDateTime, fromNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AnalyticsSummary, FeedbackItem } from "@/lib/types";

type FeedbackStatus = FeedbackItem["status"];
type FeedbackFilter = "all" | FeedbackStatus;
type ChartMode = "line" | "bar";
type BadgeTone = "default" | "ember" | "flare" | "ion" | "success" | "muted";

const RANGES = [7, 14, 30] as const;
type RangeDays = (typeof RANGES)[number];

const FEEDBACK_TYPE_LABELS: Record<FeedbackItem["type"], string> = {
  bug: "缺陷",
  feature: "需求",
  other: "其他",
};

const FEEDBACK_TYPE_TONES: Record<FeedbackItem["type"], BadgeTone> = {
  bug: "ember",
  feature: "ion",
  other: "muted",
};

const FEEDBACK_STATUS_META: Record<
  FeedbackStatus,
  { label: string; tone: BadgeTone; hint: string }
> = {
  new: { label: "待处理", tone: "ember", hint: "刚提交，还没人接手" },
  triaged: { label: "已分诊", tone: "ion", hint: "已归类，等排期" },
  resolved: { label: "已解决", tone: "success", hint: "处理完毕并回复" },
};

const FEEDBACK_STATUS_OPTIONS: FeedbackStatus[] = ["new", "triaged", "resolved"];

const FEEDBACK_FILTERS: { value: FeedbackFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "new", label: "待处理" },
  { value: "triaged", label: "已分诊" },
  { value: "resolved", label: "已解决" },
];

/** SVG 里直接吃 token，三皮肤 / 明暗自动跟随，不用写死色值。 */
const COLOR_PV = "var(--accent)";
const COLOR_SESSIONS = "var(--accent-3)";
const COLOR_GRID = "var(--line)";
const COLOR_MUTED = "var(--muted)";
const COLOR_FG = "var(--fg)";

const CHART_W = 760;
const CHART_H = 300;
const PAD = { top: 22, right: 20, bottom: 38, left: 48 };

function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const stepped =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 4 ? 4 : normalized <= 5 ? 5 : 10;
  return stepped * magnitude;
}

function formatDay(date: string): string {
  // 后端给 YYYY-MM-DD；坐标轴只留 MM-DD。
  return date.length >= 10 ? date.slice(5, 10) : date;
}

function EmptyState({
  title,
  hint,
  icon: Icon = Inbox,
}: {
  title: string;
  hint?: string;
  icon?: LucideIcon;
}) {
  return (
    <div className="border border-dashed border-line/80 bg-void/40 px-4 py-10 text-center">
      <Icon className="mx-auto h-5 w-5 text-muted/70" />
      <p className="mt-2 font-display text-sm tracking-wide text-ink">{title}</p>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

function PanelError({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-sm font-semibold tracking-wide text-ink">{title}</div>
          <p className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted">
            {message}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          重试
        </Button>
      </div>
    </Card>
  );
}

interface TrafficChartProps {
  daily: AnalyticsSummary["daily"];
  mode: ChartMode;
}

function TrafficChart({ daily, mode }: TrafficChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const n = daily.length;

  const geo = useMemo(() => {
    const innerW = CHART_W - PAD.left - PAD.right;
    const innerH = CHART_H - PAD.top - PAD.bottom;
    const baseY = PAD.top + innerH;
    const peak = daily.reduce((max, d) => Math.max(max, d.pageviews, d.sessions), 0);
    const yMax = niceCeil(peak);

    const xAt = (index: number) =>
      n <= 1 ? PAD.left + innerW / 2 : PAD.left + (index / (n - 1)) * innerW;
    const yAt = (value: number) => (yMax <= 0 ? baseY : baseY - (value / yMax) * innerH);

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      ratio,
      value: yMax * ratio,
      y: yAt(yMax * ratio),
    }));

    const groupW = innerW / Math.max(1, n);
    const barW = Math.min(18, Math.max(3, groupW * 0.28));

    const pathFor = (key: "pageviews" | "sessions") =>
      daily
        .map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(2)} ${yAt(d[key]).toFixed(2)}`)
        .join(" ");
    const pvPath = pathFor("pageviews");
    const sessionsPath = pathFor("sessions");
    const pvArea =
      n === 0
        ? ""
        : `${pvPath} L${xAt(n - 1).toFixed(2)} ${baseY.toFixed(2)} L${xAt(0).toFixed(
            2,
          )} ${baseY.toFixed(2)} Z`;

    const labelStep = Math.max(1, Math.ceil(n / 8));
    const labelIndices: number[] = [];
    for (let i = 0; i < n; i += labelStep) labelIndices.push(i);
    if (n > 0 && labelIndices[labelIndices.length - 1] !== n - 1) {
      // 末尾标签和前一个太近就顶掉前一个，避免 30 天时挤成一坨。
      if (
        labelIndices.length > 1 &&
        n - 1 - labelIndices[labelIndices.length - 1] < labelStep / 2
      ) {
        labelIndices[labelIndices.length - 1] = n - 1;
      } else {
        labelIndices.push(n - 1);
      }
    }

    return {
      innerW,
      innerH,
      baseY,
      yMax,
      xAt,
      yAt,
      ticks,
      groupW,
      barW,
      pvPath,
      sessionsPath,
      pvArea,
      labelIndices,
    };
  }, [daily, n]);

  if (n === 0) {
    return (
      <EmptyState
        title="这个区间还没有流量记录"
        hint="等前台有访问后，PV 与会话会按天落点。"
        icon={BarChart3}
      />
    );
  }

  const point = hover !== null ? daily[hover] : null;
  const rawX = point ? (geo.xAt(hover as number) / CHART_W) * 100 : 0;
  // 贴边时把气泡拉回可视区，避免溢出卡片。
  const anchorX = Math.min(90, Math.max(10, rawX));
  const anchorY = point
    ? (geo.yAt(Math.max(point.pageviews, point.sessions)) / CHART_H) * 100
    : 0;

  const handlePointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    const px = ratio * CHART_W;
    const t = (px - PAD.left) / geo.innerW;
    const index = Math.round(t * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, index)));
  };

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="block w-full select-none"
        role="img"
        aria-label="每日页面浏览与会话趋势"
      >
        {/* 网格 + Y 轴刻度 */}
        {geo.ticks.map((tick) => (
          <g key={tick.ratio}>
            <line
              x1={PAD.left}
              x2={CHART_W - PAD.right}
              y1={tick.y}
              y2={tick.y}
              style={{ stroke: COLOR_GRID }}
              strokeOpacity={tick.ratio === 0 ? 0.9 : 0.4}
              strokeDasharray={tick.ratio === 0 ? undefined : "3 6"}
            />
            <text
              x={PAD.left - 10}
              y={tick.y}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={10}
              style={{ fill: COLOR_MUTED }}
            >
              {Math.round(tick.value).toLocaleString("en-US")}
            </text>
          </g>
        ))}

        {/* X 轴日期 */}
        {geo.labelIndices.map((index) => (
          <text
            key={daily[index]?.date ?? index}
            x={geo.xAt(index)}
            y={CHART_H - 14}
            textAnchor="middle"
            fontSize={10}
            style={{ fill: COLOR_MUTED }}
          >
            {formatDay(daily[index]?.date ?? "")}
          </text>
        ))}

        {mode === "line" ? (
          <>
            <path d={geo.pvArea} style={{ fill: COLOR_PV }} fillOpacity={0.1} />
            <path
              d={geo.pvPath}
              fill="none"
              style={{ stroke: COLOR_PV }}
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={geo.sessionsPath}
              fill="none"
              style={{ stroke: COLOR_SESSIONS }}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {n === 1 ? (
              <>
                <circle
                  cx={geo.xAt(0)}
                  cy={geo.yAt(daily[0].pageviews)}
                  r={3.2}
                  style={{ fill: COLOR_PV }}
                />
                <circle
                  cx={geo.xAt(0)}
                  cy={geo.yAt(daily[0].sessions)}
                  r={3.2}
                  style={{ fill: COLOR_SESSIONS }}
                />
              </>
            ) : null}
          </>
        ) : (
          <g>
            {daily.map((d, index) => {
              const cx = PAD.left + geo.groupW * (index + 0.5);
              const pvHeight = Math.max(0, geo.baseY - geo.yAt(d.pageviews));
              const seHeight = Math.max(0, geo.baseY - geo.yAt(d.sessions));
              const active = hover === index;
              return (
                <g key={`${d.date}-bar`}>
                  {active ? (
                    <rect
                      x={cx - geo.groupW / 2}
                      y={PAD.top}
                      width={geo.groupW}
                      height={geo.innerH}
                      style={{ fill: COLOR_FG }}
                      fillOpacity={0.05}
                    />
                  ) : null}
                  <rect
                    x={cx - geo.barW - 1}
                    y={geo.yAt(d.pageviews)}
                    width={geo.barW}
                    height={pvHeight}
                    style={{ fill: COLOR_PV }}
                    fillOpacity={active ? 1 : 0.72}
                  />
                  <rect
                    x={cx + 1}
                    y={geo.yAt(d.sessions)}
                    width={geo.barW}
                    height={seHeight}
                    style={{ fill: COLOR_SESSIONS }}
                    fillOpacity={active ? 1 : 0.66}
                  />
                </g>
              );
            })}
          </g>
        )}

        {/* 悬停参考线 */}
        {point ? (
          <>
            <line
              x1={geo.xAt(hover as number)}
              x2={geo.xAt(hover as number)}
              y1={PAD.top}
              y2={geo.baseY}
              style={{ stroke: COLOR_FG }}
              strokeOpacity={0.28}
              strokeDasharray="2 4"
            />
            <circle
              cx={geo.xAt(hover as number)}
              cy={geo.yAt(point.pageviews)}
              r={3.6}
              style={{ fill: COLOR_PV, stroke: "var(--panel)" }}
              strokeWidth={1.5}
            />
            <circle
              cx={geo.xAt(hover as number)}
              cy={geo.yAt(point.sessions)}
              r={3.6}
              style={{ fill: COLOR_SESSIONS, stroke: "var(--panel)" }}
              strokeWidth={1.5}
            />
          </>
        ) : null}

        {/* 透明命中层：整块图都能 hover */}
        <rect
          x={0}
          y={0}
          width={CHART_W}
          height={CHART_H}
          fill="transparent"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>

      {point ? (
        <div
          className="pointer-events-none absolute z-10 min-w-[9.5rem] border border-line bg-panel-2/95 px-2.5 py-2 shadow-[0_18px_40px_-20px_rgba(0,0,0,0.9)] backdrop-blur"
          style={{
            left: `${anchorX}%`,
            top: `${anchorY}%`,
            transform: "translate(-50%, calc(-100% - 12px))",
          }}
        >
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
            {point.date}
          </div>
          <div className="mt-1.5 space-y-1 text-[11px]">
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-muted">
                <span
                  className="inline-block h-1.5 w-1.5"
                  style={{ background: COLOR_PV }}
                />
                PV
              </span>
              <span className="font-mono tabular-nums text-ink">
                {point.pageviews.toLocaleString("en-US")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-muted">
                <span
                  className="inline-block h-1.5 w-1.5"
                  style={{ background: COLOR_SESSIONS }}
                />
                会话
              </span>
              <span className="font-mono tabular-nums text-ink">
                {point.sessions.toLocaleString("en-US")}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface StatCardDef {
  key: string;
  label: string;
  hint: string;
  value: number;
  icon: LucideIcon;
  accent: string;
}

function StatsSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      {Array.from({ length: 6 }).map((_, index) => (
        <Card key={index} className="p-4">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="mt-3 h-7 w-20" />
          <Skeleton className="mt-2.5 h-2 w-24" />
        </Card>
      ))}
    </div>
  );
}

function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-1.5 p-3">
      {Array.from({ length: rows }).map((_, index) => (
        <Skeleton key={index} className="h-8 w-full" />
      ))}
    </div>
  );
}

export default function Analytics() {
  const queryClient = useQueryClient();
  const [days, setDays] = useState<RangeDays>(14);
  const [mode, setMode] = useState<ChartMode>("line");
  const [statusFilter, setStatusFilter] = useState<FeedbackFilter>("all");
  const [pendingId, setPendingId] = useState<string | null>(null);
  /** 同一条错误只弹一次 toast（react-query 会重试）。 */
  const lastErrorRef = useRef<string | null>(null);

  const analyticsQuery = useQuery({
    queryKey: qk.adminAnalytics(days),
    queryFn: () => api.get<AnalyticsSummary>(`/admin/analytics?days=${days}`),
    placeholderData: keepPreviousData,
  });

  const feedbackQuery = useQuery({
    queryKey: qk.admin("feedback", statusFilter),
    queryFn: () =>
      api.get<{ items: FeedbackItem[] }>(
        `/admin/feedback?status=${statusFilter === "all" ? "" : statusFilter}`,
      ),
    placeholderData: keepPreviousData,
  });

  const statusMutation = useMutation({
    mutationFn: (vars: { id: string; status: FeedbackStatus }) =>
      api.patch<FeedbackItem>(`/admin/feedback/${vars.id}`, { status: vars.status }),
    onSuccess: (_updated, vars) => {
      toast.success(`反馈已流转为「${FEEDBACK_STATUS_META[vars.status].label}」`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "feedback"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
    },
    onError: (error) => {
      toast.error((error as Error)?.message || "反馈状态更新失败");
    },
    onSettled: () => setPendingId(null),
  });

  // 错误只弹一次，避免 react-query 重试把 toast 刷屏。
  useEffect(() => {
    if (analyticsQuery.isError) {
      const message = (analyticsQuery.error as Error)?.message ?? "未知错误";
      if (lastErrorRef.current !== `analytics:${message}`) {
        lastErrorRef.current = `analytics:${message}`;
        toast.error(`站点分析加载失败：${message}`);
      }
    } else if (analyticsQuery.isSuccess) {
      lastErrorRef.current = null;
    }
  }, [analyticsQuery.isError, analyticsQuery.isSuccess, analyticsQuery.error]);

  useEffect(() => {
    if (feedbackQuery.isError) {
      const message = (feedbackQuery.error as Error)?.message ?? "未知错误";
      if (lastErrorRef.current !== `feedback:${message}`) {
        lastErrorRef.current = `feedback:${message}`;
        toast.error(`反馈队列加载失败：${message}`);
      }
    } else if (feedbackQuery.isSuccess) {
      lastErrorRef.current = null;
    }
  }, [feedbackQuery.isError, feedbackQuery.isSuccess, feedbackQuery.error]);

  const summary = analyticsQuery.data;
  const daily = summary?.daily ?? [];
  const topPages = summary?.topPages ?? [];
  const topReferrers = summary?.topReferrers ?? [];
  const feedbackItems = feedbackQuery.data?.items ?? [];
  const loading = analyticsQuery.isLoading;
  const feedbackLoading = feedbackQuery.isLoading;

  const cards: StatCardDef[] = summary
    ? [
        {
          key: "pageviews",
          label: "PV",
          hint: `近 ${summary.days} 天累计`,
          value: summary.totals.pageviews,
          icon: Eye,
          accent: "text-ember",
        },
        {
          key: "sessions",
          label: "会话",
          hint: `日均 ${Math.round(summary.totals.sessions / Math.max(1, summary.days))}`,
          value: summary.totals.sessions,
          icon: Activity,
          accent: "text-ion",
        },
        {
          key: "visitors",
          label: "访客",
          hint: "去重后的独立访客",
          value: summary.totals.visitors,
          icon: Users,
          accent: "text-flare",
        },
        {
          key: "users",
          label: "注册用户",
          hint: "站点账号总数",
          value: summary.totals.users,
          icon: UserPlus,
          accent: "text-ion",
        },
        {
          key: "registrations",
          label: "报名",
          hint: "赛事报名总数",
          value: summary.totals.registrations,
          icon: ClipboardCheck,
          accent: "text-ember",
        },
        {
          key: "feedback",
          label: "反馈",
          hint: "收件箱累计",
          value: summary.totals.feedback,
          icon: MessageSquareWarning,
          accent: "text-flare",
        },
      ]
    : [];

  const peakPv = daily.reduce((max, d) => Math.max(max, d.pageviews), 0);
  const peakSessions = daily.reduce((max, d) => Math.max(max, d.sessions), 0);
  const totalPv = daily.reduce((sum, d) => sum + d.pageviews, 0);
  const totalSessions = daily.reduce((sum, d) => sum + d.sessions, 0);
  const pagesMax = topPages.reduce((max, row) => Math.max(max, row.views), 0);
  const referrersMax = topReferrers.reduce((max, row) => Math.max(max, row.views), 0);

  const handleStatusChange = (item: FeedbackItem, next: FeedbackStatus) => {
    if (next === item.status) return;
    setPendingId(item.id);
    statusMutation.mutate({ id: item.id, status: next });
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / ANALYTICS
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-2xl font-bold tracking-[0.04em] text-ink">站点分析</h1>
            <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-muted">
              SITE ANALYTICS
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
            流量趋势、热门页面与来源，以及反馈收件箱的流转；数据来自 GET /api/admin/analytics 与
            GET /api/admin/feedback。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex border border-line/80 bg-void/40 p-0.5"
            role="group"
            aria-label="时间范围"
          >
            {RANGES.map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={days === range}
                onClick={() => setDays(range)}
                className={cn(
                  "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.16em] transition-colors",
                  days === range
                    ? "bg-ember text-[color:var(--on-accent)]"
                    : "text-muted hover:bg-white/5 hover:text-ink",
                )}
              >
                {range}D
              </button>
            ))}
          </div>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.18em] text-muted sm:inline">
            近 <span className="text-ink">{summary?.days ?? days}</span> 天
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void analyticsQuery.refetch();
              void feedbackQuery.refetch();
            }}
            disabled={analyticsQuery.isFetching || feedbackQuery.isFetching}
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (analyticsQuery.isFetching || feedbackQuery.isFetching) && "animate-spin",
              )}
            />
            {analyticsQuery.isFetching || feedbackQuery.isFetching ? "刷新中" : "刷新"}
          </Button>
        </div>
      </header>

      {analyticsQuery.isError ? (
        <PanelError
          title="站点分析加载失败"
          message={(analyticsQuery.error as Error)?.message ?? "未知错误"}
          onRetry={() => void analyticsQuery.refetch()}
        />
      ) : null}

      {loading ? <StatsSkeleton /> : null}

      {summary ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {cards.map((card) => {
            const Icon = card.icon;
            return (
              <Card key={card.key} className="group p-4 transition-colors hover:border-ember/40">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
                      {card.label}
                    </div>
                    <div className="mt-1.5 font-display text-2xl font-bold leading-none text-ink xl:text-3xl">
                      <CountUp to={card.value} duration={900} />
                    </div>
                    <div className="mt-2 truncate text-[10px] text-muted" title={card.hint}>
                      {card.hint}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "grid h-8 w-8 shrink-0 place-items-center border border-line/70 bg-void/50 transition-colors group-hover:border-ember/40",
                      card.accent,
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      ) : null}

      <Card className={cn(analyticsQuery.isError && "opacity-60")}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 pb-2">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-ember" />
              <h2 className="font-display text-base font-semibold tracking-wide text-ink">
                每日流量趋势
              </h2>
            </div>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              daily · pageviews / sessions · {daily.length} 个数据点
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-4" style={{ background: COLOR_PV }} />
                PV
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-4" style={{ background: COLOR_SESSIONS }} />
                会话
              </span>
            </div>
            <div className="inline-flex border border-line/80 bg-void/40 p-0.5" role="group" aria-label="图表类型">
              {(
                [
                  { value: "line", label: "折线" },
                  { value: "bar", label: "柱状" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={mode === option.value}
                  onClick={() => setMode(option.value)}
                  className={cn(
                    "px-2.5 py-1 font-display text-[11px] font-semibold tracking-[0.12em] transition-colors",
                    mode === option.value
                      ? "bg-ember text-[color:var(--on-accent)]"
                      : "text-muted hover:bg-white/5 hover:text-ink",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="p-4 pt-1">
          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-[240px] w-full" />
              <div className="flex gap-2">
                {Array.from({ length: 8 }).map((_, index) => (
                  <Skeleton key={index} className="h-2 w-full" />
                ))}
              </div>
            </div>
          ) : (
            <TrafficChart daily={daily} mode={mode} />
          )}
        </div>

        {summary && daily.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 border-t border-line/70 p-4 sm:grid-cols-4">
            {[
              { label: "合计 PV", value: totalPv },
              { label: "合计会话", value: totalSessions },
              { label: "单日峰值 PV", value: peakPv },
              { label: "单日峰值会话", value: peakSessions },
            ].map((item) => (
              <div key={item.label}>
                <div className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                  {item.label}
                </div>
                <div className="mt-1 font-display text-lg font-semibold tabular-nums text-ink">
                  {item.value.toLocaleString("en-US")}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="flex items-center justify-between gap-3 p-4 pb-2">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-ember" />
              <h2 className="font-display text-base font-semibold tracking-wide text-ink">
                Top 页面
              </h2>
            </div>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              按 PV 排序
            </span>
          </div>
          <div className="p-4 pt-1">
            {loading ? (
              <TableSkeleton rows={6} />
            ) : topPages.length === 0 ? (
              <EmptyState title="暂无页面访问记录" hint="前台产生访问后，这里会按路径汇总。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[360px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                      <th className="py-2 pr-3 font-medium">路径</th>
                      <th className="py-2 pr-3 text-right font-medium">PV</th>
                      <th className="w-[38%] py-2 font-medium">占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topPages.map((row) => {
                      const width = pagesMax > 0 ? Math.max(3, (row.views / pagesMax) * 100) : 0;
                      return (
                        <tr
                          key={row.path}
                          className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                        >
                          <td className="max-w-[18rem] py-2 pr-3">
                            <span className="block truncate font-mono text-[11px] text-ink" title={row.path}>
                              {row.path || "/"}
                            </span>
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-[11px] tabular-nums text-ink">
                            {row.views.toLocaleString("en-US")}
                          </td>
                          <td className="py-2">
                            <div className="h-1.5 w-full overflow-hidden bg-line/50">
                              <div
                                className="h-full bg-ember transition-[width] duration-700"
                                style={{ width: `${width}%` }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between gap-3 p-4 pb-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-ion" />
              <h2 className="font-display text-base font-semibold tracking-wide text-ink">
                Top 来源
              </h2>
            </div>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              外链 referrer
            </span>
          </div>
          <div className="p-4 pt-1">
            {loading ? (
              <TableSkeleton rows={6} />
            ) : topReferrers.length === 0 ? (
              <EmptyState
                title="暂无来源数据"
                hint="直接访问不计入来源，从外链进来的会话才会出现在这里。"
                icon={Activity}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[360px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                      <th className="py-2 pr-3 font-medium">来源</th>
                      <th className="py-2 pr-3 text-right font-medium">PV</th>
                      <th className="w-[38%] py-2 font-medium">占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topReferrers.map((row) => {
                      const width =
                        referrersMax > 0 ? Math.max(3, (row.views / referrersMax) * 100) : 0;
                      return (
                        <tr
                          key={row.referrer || "direct"}
                          className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                        >
                          <td className="max-w-[18rem] py-2 pr-3">
                            <span
                              className="block truncate font-mono text-[11px] text-ink"
                              title={row.referrer}
                            >
                              {row.referrer || "（空）"}
                            </span>
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-[11px] tabular-nums text-ink">
                            {row.views.toLocaleString("en-US")}
                          </td>
                          <td className="py-2">
                            <div className="h-1.5 w-full overflow-hidden bg-line/50">
                              <div
                                className="h-full bg-ion transition-[width] duration-700"
                                style={{ width: `${width}%` }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      </div>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 p-4 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Inbox className="h-4 w-4 text-flare" />
              <h2 className="font-display text-base font-semibold tracking-wide text-ink">
                反馈队列
              </h2>
            </div>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              PATCH /api/admin/feedback/:id · 共{" "}
              <span className="text-ink">{feedbackItems.length}</span> 条
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex border border-line/80 bg-void/40 p-0.5"
              role="group"
              aria-label="反馈状态筛选"
            >
              {FEEDBACK_FILTERS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={statusFilter === option.value}
                  onClick={() => setStatusFilter(option.value)}
                  className={cn(
                    "px-2.5 py-1 font-display text-[11px] font-semibold tracking-[0.12em] transition-colors",
                    statusFilter === option.value
                      ? "bg-ember text-[color:var(--on-accent)]"
                      : "text-muted hover:bg-white/5 hover:text-ink",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void feedbackQuery.refetch()}
              disabled={feedbackQuery.isFetching}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", feedbackQuery.isFetching && "animate-spin")}
              />
              刷新
            </Button>
          </div>
        </div>

        {feedbackQuery.isError ? (
          <div className="p-4">
            <PanelError
              title="反馈队列加载失败"
              message={(feedbackQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void feedbackQuery.refetch()}
            />
          </div>
        ) : null}

        {feedbackLoading ? (
          <div className="space-y-1.5 p-3">
            {Array.from({ length: 7 }).map((_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        ) : feedbackItems.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title={
                statusFilter === "all"
                  ? "收件箱是空的"
                  : `「${FEEDBACK_STATUS_META[statusFilter].label}」里没有反馈`
              }
              hint={
                statusFilter === "all"
                  ? "用户从前台提交反馈后，会先落在这里等分诊。"
                  : "换个状态看看，或者清除筛选。"
              }
              icon={MessageSquareWarning}
            />
            {statusFilter !== "all" ? (
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => setStatusFilter("all")}
                  className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted underline-offset-4 transition-colors hover:text-ember hover:underline"
                >
                  清除筛选
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-line/70 bg-panel-2/50 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                  <th className="px-3 py-2 font-medium">类型</th>
                  <th className="px-3 py-2 font-medium">标题</th>
                  <th className="px-3 py-2 font-medium">联系方式</th>
                  <th className="px-3 py-2 font-medium">页面</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 text-right font-medium">时间</th>
                </tr>
              </thead>
              <tbody>
                {feedbackItems.map((item) => {
                  const meta = FEEDBACK_STATUS_META[item.status];
                  const rowPending = pendingId === item.id && statusMutation.isPending;
                  return (
                    <tr
                      key={item.id}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                    >
                      <td className="whitespace-nowrap px-3 py-2">
                        <Badge tone={FEEDBACK_TYPE_TONES[item.type] ?? "muted"}>
                          {FEEDBACK_TYPE_LABELS[item.type] ?? item.type}
                        </Badge>
                      </td>
                      <td className="max-w-[22rem] px-3 py-2">
                        <span className="block truncate text-ink" title={item.title}>
                          {item.title || "（无标题）"}
                        </span>
                        <span
                          className="mt-0.5 block truncate font-mono text-[10px] text-muted"
                          title={item.body}
                        >
                          {item.body || "——"}
                        </span>
                      </td>
                      <td className="max-w-[12rem] px-3 py-2">
                        <span
                          className="block truncate font-mono text-[11px] text-muted"
                          title={item.contact}
                        >
                          {item.contact || "——"}
                        </span>
                      </td>
                      <td className="max-w-[14rem] px-3 py-2">
                        <span
                          className="block truncate font-mono text-[11px] text-muted"
                          title={item.page}
                        >
                          {item.page || "——"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <div className="flex items-center gap-2">
                          <Select
                            value={item.status}
                            disabled={rowPending}
                            aria-label={`反馈「${item.title}」的状态`}
                            onChange={(event) =>
                              handleStatusChange(item, event.target.value as FeedbackStatus)
                            }
                            className={cn(
                              "h-7 w-[7.5rem] px-2 text-[11px]",
                              rowPending && "opacity-60",
                            )}
                          >
                            {FEEDBACK_STATUS_OPTIONS.map((status) => (
                              <option key={status} value={status}>
                                {FEEDBACK_STATUS_META[status].label}
                              </option>
                            ))}
                          </Select>
                          {rowPending ? (
                            <RefreshCw className="h-3 w-3 animate-spin text-ember" />
                          ) : (
                            <Badge tone={meta.tone} className="hidden xl:inline-flex">
                              {meta.label}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-2 text-right font-mono text-[10px] tabular-nums text-muted"
                        title={formatDateTime(item.createdAt)}
                      >
                        {fromNow(item.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/analytics?days={days} · GET /api/admin/feedback?status=
        {statusFilter === "all" ? "" : statusFilter} · 状态流转 new → triaged → resolved
      </p>
    </div>
  );
}

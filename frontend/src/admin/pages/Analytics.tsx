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
  BarChart3,
  ClipboardCheck,
  Eye,
  Fingerprint,
  Globe2,
  Inbox,
  Link2,
  MessageSquareWarning,
  MonitorSmartphone,
  RefreshCw,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { CountUp } from "@/components/fx/CountUp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import {
  FEEDBACK_TYPE_BADGE,
  FEEDBACK_TYPE_TONE,
  type FeedbackType,
} from "@/features/feedback/meta";
import { api, qk } from "@/lib/api";
import { formatDateTime, fromNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AnalyticsSummary, FeedbackItem } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  Metric,
  MiniBar,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  SkeletonTiles,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  type AdminTone,
} from "../components/AdminKit";

type FeedbackStatus = FeedbackItem["status"];
type FeedbackFilter = "all" | FeedbackStatus;
/**
 * 后端 feedback.type 已经多出 cheat（举报开挂/炸鱼），lib/types.ts 还没同步 ——
 * 本地补一层，不改公共类型；target 同理，只有举报类会有值。
 */
type AdminFeedbackType = FeedbackItem["type"] | FeedbackType;
type AdminFeedbackItem = Omit<FeedbackItem, "type"> & {
  type: AdminFeedbackType;
  /** 被举报对象（EA ID / 昵称），仅 type=cheat 时非空。 */
  target?: string;
};
type FeedbackTypeFilter = "all" | AdminFeedbackType;
type ChartMode = "line" | "bar";
type BadgeTone = "default" | "ember" | "flare" | "ion" | "success" | "muted";

const RANGES = [7, 14, 30] as const;
type RangeDays = (typeof RANGES)[number];

/** 类型筛选：cheat 单列一项，运营分诊时先把举报捞出来。 */
const FEEDBACK_TYPE_FILTERS: { value: FeedbackTypeFilter; label: string }[] = [
  { value: "all", label: "全部类型" },
  { value: "cheat", label: "举报" },
  { value: "bug", label: "缺陷" },
  { value: "feature", label: "需求" },
  { value: "other", label: "其他" },
];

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

/** 空态 / 错误块统一走运营台基础件，这里只留本地别名，调用点无需改动。 */
const EmptyState = EmptyBlock;
const PanelError = ErrorBlock;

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
          <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
            {point.date}
          </div>
          <div className="mt-1.5 space-y-1 text-[12px]">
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

/* -------------------------------------------------------------------------- */
/* 分布面板：地区 / 设备 / 来源 host / 脱敏 IP                                   */
/* -------------------------------------------------------------------------- */

/**
 * 地区码的展示名：后端落库的是两位国家码（CN / US / unknown），
 * 后台是中文界面，直接把代码摊给运营看不出是哪儿。
 * 没收录的代码原样展示 —— 长尾国家宁可给代码，也不能硬猜成「其他」。
 */
const REGION_LABELS: Record<string, string> = {
  CN: "中国",
  HK: "中国香港",
  TW: "中国台湾",
  MO: "中国澳门",
  US: "美国",
  JP: "日本",
  KR: "韩国",
  RU: "俄罗斯",
  SG: "新加坡",
  MY: "马来西亚",
  TH: "泰国",
  VN: "越南",
  PH: "菲律宾",
  ID: "印度尼西亚",
  IN: "印度",
  AU: "澳大利亚",
  NZ: "新西兰",
  GB: "英国",
  DE: "德国",
  FR: "法国",
  ES: "西班牙",
  IT: "意大利",
  NL: "荷兰",
  SE: "瑞典",
  NO: "挪威",
  DK: "丹麦",
  FI: "芬兰",
  PL: "波兰",
  PT: "葡萄牙",
  CZ: "捷克",
  AT: "奥地利",
  CH: "瑞士",
  BE: "比利时",
  IE: "爱尔兰",
  GR: "希腊",
  RO: "罗马尼亚",
  HU: "匈牙利",
  TR: "土耳其",
  UA: "乌克兰",
  AE: "阿联酋",
  SA: "沙特阿拉伯",
  IL: "以色列",
  EG: "埃及",
  ZA: "南非",
  BR: "巴西",
  CA: "加拿大",
  MX: "墨西哥",
  AR: "阿根廷",
  CL: "智利",
  CO: "哥伦比亚",
  PE: "秘鲁",
};

function regionLabel(value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "未知地区";
  const code = raw.toUpperCase();
  if (code === "UNKNOWN") return "未知地区";
  return REGION_LABELS[code] ?? raw;
}

/**
 * 设备枚举的展示名：后端给英文枚举时翻成中文，已经是中文或未知取值时原样展示。
 * 为什么保留原值而不是统一成「其他」：运营排查时看到陌生长尾比看到「其他」有用。
 */
const DEVICE_LABELS: Record<string, string> = {
  desktop: "桌面端",
  mobile: "移动端",
  tablet: "平板",
  bot: "机器人",
  crawler: "爬虫",
  other: "其他",
  unknown: "未知",
};

function deviceLabel(value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "未知设备";
  return DEVICE_LABELS[raw.toLowerCase()] ?? raw;
}

/** 分布面板的通用一行：id 只作 React key，label 是展示名。 */
interface DistributionRow {
  id: string;
  label: string;
  count: number;
  title?: string;
}

/**
 * 分布块：一套表格同时给地区 / 设备 / 来源 host / 脱敏 IP 用。
 * 为什么不各写一份：四块的列、占比条与空态口径必须完全一致，
 * 复制四遍后只要有人改了一处，看板就会出现四种「占比」算法。
 */
function DistributionPanel({
  title,
  hint,
  column,
  icon: Icon,
  rows,
  tone,
  loading,
  mono = false,
  emptyHint,
}: {
  title: string;
  hint: string;
  column: string;
  icon: LucideIcon;
  rows: DistributionRow[];
  tone: AdminTone;
  loading: boolean;
  /** IP / host 这类标识走等宽字体，中文地区名不走。 */
  mono?: boolean;
  emptyHint: string;
}) {
  const max = rows.reduce((top, row) => Math.max(top, row.count), 0);

  return (
    <Panel>
      <PanelHead title={title} hint={hint} icon={Icon} />
      {loading ? (
        <SkeletonRows rows={5} />
      ) : rows.length === 0 ? (
        <div className="p-3">
          <EmptyState icon={Icon} title="暂无数据" hint={emptyHint} />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[360px]">
          <THead>
            <TH>{column}</TH>
            <TH className="w-20 text-right">次数</TH>
            <TH className="w-[34%]">占比</TH>
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={row.id}>
                <TD className="max-w-[16rem]">
                  <span
                    className={cn(
                      "block truncate text-ink",
                      mono ? "font-mono text-[12px]" : "text-[13px]",
                    )}
                    title={row.title ?? row.label}
                  >
                    {row.label}
                  </span>
                </TD>
                <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                  {row.count.toLocaleString("en-US")}
                </TD>
                <TD>
                  {/* 与 Top 页面 / Top 来源同一口径：条长按本块最大值归一，不是全站占比 */}
                  <MiniBar value={max > 0 ? Math.max(3, (row.count / max) * 100) : 0} tone={tone} />
                </TD>
              </TR>
            ))}
          </tbody>
        </TableWrap>
      )}
    </Panel>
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

/** 骨架屏统一用运营台基础件，本地只留别名，调用点不动。 */
function StatsSkeleton() {
  return <SkeletonTiles count={6} />;
}

function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return <SkeletonRows rows={rows} />;
}

export default function Analytics() {
  const queryClient = useQueryClient();
  const [days, setDays] = useState<RangeDays>(14);
  const [mode, setMode] = useState<ChartMode>("line");
  const [statusFilter, setStatusFilter] = useState<FeedbackFilter>("all");
  const [typeFilter, setTypeFilter] = useState<FeedbackTypeFilter>("all");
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
      api.get<{ items: AdminFeedbackItem[] }>(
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

  /**
   * 四块分布都从同一个 /admin/analytics 回包里取：
   * 老后端没有这些字段时按空数组兜底，页面显示「暂无数据」而不是崩掉。
   * 地区可能是空串（IP 归属没解析出来），统一标成「未知地区」，别留一格空白。
   */
  const regionRows = useMemo<DistributionRow[]>(
    () =>
      (summary?.regions ?? []).map((row, index) => {
        const code = (row.region ?? "").trim();
        return {
          id: `region:${index}:${code}`,
          label: regionLabel(code),
          // 中文名只是展示，悬停时保留原始代码，排查时能对上日志。
          title: code ? `地区码 ${code.toUpperCase()}` : undefined,
          count: row.count,
        };
      }),
    [summary],
  );

  const deviceRows = useMemo<DistributionRow[]>(
    () =>
      (summary?.devices ?? []).map((row, index) => ({
        id: `device:${index}:${row.device ?? ""}`,
        label: deviceLabel(row.device),
        title: row.device,
        count: row.count,
      })),
    [summary],
  );

  const referrerRows = useMemo<DistributionRow[]>(
    () =>
      (summary?.referrers ?? []).map((row, index) => {
        const host = (row.host ?? "").trim();
        return {
          id: `host:${index}:${host}`,
          label: host || "（直接访问）",
          count: row.count,
        };
      }),
    [summary],
  );

  const ipRows = useMemo<DistributionRow[]>(
    () =>
      (summary?.ips ?? []).map((row, index) => {
        const ip = (row.ip ?? "").trim();
        return { id: `ip:${index}:${ip}`, label: ip || "——", count: row.count };
      }),
    [summary],
  );

  const feedbackItems = useMemo(() => feedbackQuery.data?.items ?? [], [feedbackQuery.data]);
  /**
   * 类型筛选走前端：/admin/feedback 只接受 status 参数，
   * 加一个 type 查询参数后端会当作没传，筛选就静默失效了。
   */
  const filteredFeedback = useMemo(
    () => (typeFilter === "all" ? feedbackItems : feedbackItems.filter((item) => item.type === typeFilter)),
    [feedbackItems, typeFilter],
  );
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

  const handleStatusChange = (item: AdminFeedbackItem, next: FeedbackStatus) => {
    if (next === item.status) return;
    setPendingId(item.id);
    statusMutation.mutate({ id: item.id, status: next });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / analytics"
        title="站点分析"
        description="流量趋势、热门页面与来源，以及反馈收件箱的流转。"
        actions={
          <>
            <div
              className="inline-flex border border-line bg-void/40 p-0.5"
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
                    "px-2.5 py-1 font-mono text-[13px] uppercase tracking-[0.16em] transition-colors",
                    days === range
                      ? "bg-ember text-[color:var(--on-accent)]"
                      : "text-muted hover:bg-panel-2 hover:text-ink",
                  )}
                >
                  {range}D
                </button>
              ))}
            </div>
            <Meta>
              近 <span className="text-ink">{summary?.days ?? days}</span> 天
            </Meta>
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
          </>
        }
      />

      {analyticsQuery.isError ? (
        <PanelError
          title="站点分析加载失败"
          message={(analyticsQuery.error as Error)?.message ?? "未知错误"}
          onRetry={() => void analyticsQuery.refetch()}
        />
      ) : null}

      {loading ? <StatsSkeleton /> : null}

      {summary ? (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {cards.map((card) => (
            <Metric
              key={card.key}
              label={card.label}
              hint={card.hint}
              icon={card.icon}
              tone={card.accent === "text-ember" ? "ember" : card.accent === "text-flare" ? "flare" : "ink"}
              value={<CountUp to={card.value} duration={900} />}
            />
          ))}
        </div>
      ) : null}

      <Panel className={cn(analyticsQuery.isError && "opacity-60")}>
        <PanelHead
          title="每日流量趋势"
          hint={`daily · pageviews / sessions · ${daily.length} 个数据点`}
          icon={BarChart3}
          actions={
            <>
              <div className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-1.5 w-4" style={{ background: COLOR_PV }} />
                  PV
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-1.5 w-4" style={{ background: COLOR_SESSIONS }} />
                  会话
                </span>
              </div>
              <div
                className="inline-flex border border-line bg-void/40 p-0.5"
                role="group"
                aria-label="图表类型"
              >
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
                      "px-2.5 py-1 font-display text-[13px] font-semibold tracking-[0.12em] transition-colors",
                      mode === option.value
                        ? "bg-ember text-[color:var(--on-accent)]"
                        : "text-muted hover:bg-panel-2 hover:text-ink",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </>
          }
        />

        <div className="px-3 pb-2 pt-2.5">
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
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line px-4 py-2.5 sm:grid-cols-4">
            {[
              { label: "合计 PV", value: totalPv },
              { label: "合计会话", value: totalSessions },
              { label: "单日峰值 PV", value: peakPv },
              { label: "单日峰值会话", value: peakSessions },
            ].map((item) => (
              <div key={item.label}>
                <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                  {item.label}
                </div>
                <div className="mt-0.5 font-display text-base font-semibold tabular-nums leading-none text-ink">
                  {item.value.toLocaleString("en-US")}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </Panel>

      <div className="grid gap-2.5 lg:grid-cols-2">
        <Panel>
          <PanelHead title="Top 页面" hint="按 PV 排序" icon={Eye} />
          {loading ? (
            <SkeletonRows rows={6} />
          ) : topPages.length === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={Eye}
                title="暂无页面访问记录"
                hint="前台产生访问后，这里会按路径汇总。"
              />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[420px]">
              <THead>
                <TH>路径</TH>
                <TH className="w-20 text-right">PV</TH>
                <TH className="w-[38%]">占比</TH>
              </THead>
              <tbody>
                {topPages.map((row) => {
                  const width = pagesMax > 0 ? Math.max(3, (row.views / pagesMax) * 100) : 0;
                  return (
                    <TR key={row.path}>
                      <TD className="max-w-[18rem]">
                        <span className="block truncate font-mono text-[12px] text-ink" title={row.path}>
                          {row.path || "/"}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                        {row.views.toLocaleString("en-US")}
                      </TD>
                      <TD>
                        <MiniBar value={width} tone="ember" />
                      </TD>
                    </TR>
                  );
                })}
              </tbody>
            </TableWrap>
          )}
        </Panel>

        <Panel>
          <PanelHead title="Top 来源" hint="外链 referrer" icon={Activity} />
          {loading ? (
            <SkeletonRows rows={6} />
          ) : topReferrers.length === 0 ? (
            <div className="p-3">
              <EmptyState
                title="暂无来源数据"
                hint="直接访问不计入来源，从外链进来的会话才会出现在这里。"
                icon={Activity}
              />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[420px]">
              <THead>
                <TH>来源</TH>
                <TH className="w-20 text-right">PV</TH>
                <TH className="w-[38%]">占比</TH>
              </THead>
              <tbody>
                {topReferrers.map((row) => {
                  const width = referrersMax > 0 ? Math.max(3, (row.views / referrersMax) * 100) : 0;
                  return (
                    <TR key={row.referrer || "direct"}>
                      <TD className="max-w-[18rem]">
                        <span
                          className="block truncate font-mono text-[12px] text-ink"
                          title={row.referrer}
                        >
                          {row.referrer || "（空）"}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                        {row.views.toLocaleString("en-US")}
                      </TD>
                      <TD>
                        <MiniBar value={width} tone="flare" />
                      </TD>
                    </TR>
                  );
                })}
              </tbody>
            </TableWrap>
          )}
        </Panel>
      </div>

      {/* v23 新增的分布块：地区 / 设备 / 来源 host / 脱敏 IP 全来自同一个 /admin/analytics 回包 */}
      <div className="grid gap-2.5 lg:grid-cols-2">
        <DistributionPanel
          title="地区分布"
          hint={`region · ${regionRows.length} 个地区`}
          column="地区"
          icon={Globe2}
          rows={regionRows}
          tone="ember"
          loading={loading}
          emptyHint="埋点带上地区后，这里会按地区汇总访问次数。"
        />
        <DistributionPanel
          title="设备分布"
          hint={`device · ${deviceRows.length} 种设备`}
          column="设备"
          icon={MonitorSmartphone}
          rows={deviceRows}
          tone="flare"
          loading={loading}
          emptyHint="埋点带上设备信息后，这里会按桌面 / 移动等分类汇总。"
        />
      </div>

      <div className="grid gap-2.5 lg:grid-cols-2">
        <DistributionPanel
          title="来源 host"
          hint={`referrer host · ${referrerRows.length} 个域名`}
          column="来源 host"
          icon={Link2}
          rows={referrerRows}
          tone="ink"
          mono
          loading={loading}
          emptyHint="从外链进来的访问才会记下 host；直接访问不会出现在这里。"
        />
        <DistributionPanel
          title="脱敏 IP"
          hint={`ip · ${ipRows.length} 个来源`}
          column="IP（已脱敏）"
          icon={Fingerprint}
          rows={ipRows}
          tone="muted"
          mono
          loading={loading}
          emptyHint="只保留打了码的 IP，用于排查异常来源；这里不会出现完整地址。"
        />
      </div>

      <Panel>
        <PanelHead
          title="反馈队列"
          hint={`PATCH /api/admin/feedback/:id · 命中 ${filteredFeedback.length} / ${feedbackItems.length} 条`}
          icon={Inbox}
          actions={
            <>
              <div
                className="inline-flex border border-line bg-void/40 p-0.5"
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
                      "px-2.5 py-1 font-display text-[13px] font-semibold tracking-[0.12em] transition-colors",
                      statusFilter === option.value
                        ? "bg-ember text-[color:var(--on-accent)]"
                        : "text-muted hover:bg-panel-2 hover:text-ink",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {/* 类型筛选单列：举报要能一条条捞出来核实，不该混在缺陷里翻 */}
              <Select
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value as FeedbackTypeFilter)}
                aria-label="反馈类型筛选"
                className="h-8 w-[7.5rem] px-2 text-[12px]"
              >
                {FEEDBACK_TYPE_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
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
            </>
          }
        />

        {feedbackQuery.isError ? (
          <div className="p-2">
            <PanelError
              title="反馈队列加载失败"
              message={(feedbackQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void feedbackQuery.refetch()}
            />
          </div>
        ) : null}

        {feedbackLoading ? (
          <SkeletonRows rows={7} />
        ) : filteredFeedback.length === 0 ? (
          <div className="p-3">
            <EmptyState
              title={
                statusFilter !== "all"
                  ? `「${FEEDBACK_STATUS_META[statusFilter].label}」里没有反馈`
                  : typeFilter !== "all"
                    ? "这个类型下没有反馈"
                    : "收件箱是空的"
              }
              hint={
                statusFilter !== "all" || typeFilter !== "all"
                  ? "换个状态或类型，或清除筛选。"
                  : "用户从前台提交反馈后，会先落在这里等分诊。"
              }
              icon={MessageSquareWarning}
              action={
                statusFilter !== "all" || typeFilter !== "all" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setStatusFilter("all");
                      setTypeFilter("all");
                    }}
                  >
                    清除筛选
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1040px]">
            <THead>
              <TH className="w-20">类型</TH>
              <TH>标题</TH>
              <TH className="w-[16%]">对象</TH>
              <TH className="w-[11%]">联系方式</TH>
              <TH className="w-[11%]">页面</TH>
              <TH className="w-44">状态</TH>
              <TH className="w-24 text-right max-[1365px]:hidden">时间</TH>
            </THead>
            <tbody>
              {filteredFeedback.map((item) => {
                const meta = FEEDBACK_STATUS_META[item.status];
                const rowPending = pendingId === item.id && statusMutation.isPending;
                return (
                  <TR key={item.id}>
                    <TD className="whitespace-nowrap">
                      <Badge tone={FEEDBACK_TYPE_TONE[item.type] ?? "muted"}>
                        {FEEDBACK_TYPE_BADGE[item.type] ?? item.type}
                      </Badge>
                    </TD>
                    <TD className="max-w-[18rem]">
                      <span className="block truncate text-ink" title={item.title}>
                        {item.title || "（无标题）"}
                      </span>
                      <span
                        className="mt-0.5 block truncate font-mono text-[11px] text-muted"
                        title={item.body}
                      >
                        {item.body || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[12rem]">
                      {/* 只有举报类有对象：普通反馈显示 — 而不是一个空白格 */}
                      <span
                        className={cn(
                          "block truncate font-mono text-[12px]",
                          item.type === "cheat" && item.target ? "text-ink" : "text-muted",
                        )}
                        title={item.target}
                      >
                        {item.target ? `对象：${item.target}` : "—"}
                      </span>
                    </TD>
                    <TD className="max-w-[11rem]">
                      <span
                        className="block truncate font-mono text-[12px] text-muted"
                        title={item.contact}
                      >
                        {item.contact || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[13rem]">
                      <span
                        className="block truncate font-mono text-[12px] text-muted"
                        title={item.page}
                      >
                        {item.page || "——"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Select
                          value={item.status}
                          disabled={rowPending}
                          aria-label={`反馈「${item.title}」的状态`}
                          onChange={(event) =>
                            handleStatusChange(item, event.target.value as FeedbackStatus)
                          }
                          className={cn("h-8 w-[7rem] px-2 text-[12px]", rowPending && "opacity-60")}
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
                    </TD>
                    <TD
                      className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden"
                      title={formatDateTime(item.createdAt)}
                    >
                      {fromNow(item.createdAt)}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/analytics?days={days} · GET /api/admin/feedback?status=
        {statusFilter === "all" ? "" : statusFilter} · 类型 {typeFilter === "all" ? "全部" : typeFilter}
        在前端筛 · 状态流转 new → triaged → resolved
      </p>
    </div>
  );
}

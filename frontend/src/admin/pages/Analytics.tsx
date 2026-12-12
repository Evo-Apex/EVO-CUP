import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  ClipboardCheck,
  Eye,
  Filter,
  Fingerprint,
  Globe2,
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
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AnalyticsSummary } from "@/lib/types";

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

type ChartMode = "line" | "bar";

/*
 * 转化漏斗与地区页面直接吃 lib/types 里的 AnalyticsSummary（v24 已加字段）。
 * 两块都写成可选字段，老后端不回时落成空态，而不是把整张看板变成错误页。
 */

const RANGES = [7, 14, 30] as const;
type RangeDays = (typeof RANGES)[number];

/*
 * 反馈收件箱已经从本页拆到独立页 /admin/feedback（见 pages/Feedback.tsx）。
 * 理由：分析页只回答「流量怎么样」，反馈要回答「谁报了什么、谁在跟」——
 * 状态流转、批量删除、详情弹窗跟 PV 趋势混在一屏，运营很容易误点删除。
 * 本页只保留反馈总量这一个计数卡（它仍然属于流量分析的一个数）。
 */

/** SVG 里直接吃 token，三皮肤 / 明暗自动跟随，不用写死色值。 */
const COLOR_PV = "var(--accent)";
const COLOR_SESSIONS = "var(--accent-3)";
/** UV（按 IP）第三条线（v33 · C10）：独立 IP 与 PV 同屏对照，看「人挤不挤」。 */
const COLOR_UV = "var(--accent-2)";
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
    const peak = daily.reduce(
      (max, d) => Math.max(max, d.pageviews, d.sessions, d.uv ?? 0),
      0,
    );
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

    const pathFor = (key: "pageviews" | "sessions" | "uv") =>
      daily
        .map((d, i) => {
          const value = key === "uv" ? (d.uv ?? 0) : d[key];
          return `${i === 0 ? "M" : "L"}${xAt(i).toFixed(2)} ${yAt(value).toFixed(2)}`;
        })
        .join(" ");
    const pvPath = pathFor("pageviews");
    const sessionsPath = pathFor("sessions");
    const uvPath = pathFor("uv");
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
      uvPath,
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
    ? (geo.yAt(Math.max(point.pageviews, point.sessions, point.uv ?? 0)) / CHART_H) * 100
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
            <path
              d={geo.uvPath}
              fill="none"
              style={{ stroke: COLOR_UV }}
              strokeWidth={2}
              strokeDasharray="5 4"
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
                <circle
                  cx={geo.xAt(0)}
                  cy={geo.yAt(daily[0].uv ?? 0)}
                  r={3.2}
                  style={{ fill: COLOR_UV }}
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
              const uvHeight = Math.max(0, geo.baseY - geo.yAt(d.uv ?? 0));
              const active = hover === index;
              // 三根并排柱（v33 · C10 加 UV）：每根 barW*0.8，整体居中在 cx。
              const bar3 = geo.barW * 0.8;
              const x0 = cx - bar3 * 1.5 - 1;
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
                    x={x0}
                    y={geo.yAt(d.pageviews)}
                    width={bar3}
                    height={pvHeight}
                    style={{ fill: COLOR_PV }}
                    fillOpacity={active ? 1 : 0.72}
                  />
                  <rect
                    x={x0 + bar3 + 1}
                    y={geo.yAt(d.sessions)}
                    width={bar3}
                    height={seHeight}
                    style={{ fill: COLOR_SESSIONS }}
                    fillOpacity={active ? 1 : 0.66}
                  />
                  <rect
                    x={x0 + bar3 * 2 + 2}
                    y={geo.yAt(d.uv ?? 0)}
                    width={bar3}
                    height={uvHeight}
                    style={{ fill: COLOR_UV }}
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
            <circle
              cx={geo.xAt(hover as number)}
              cy={geo.yAt(point.uv ?? 0)}
              r={3.6}
              style={{ fill: COLOR_UV, stroke: "var(--panel)" }}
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
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-muted">
                <span
                  className="inline-block h-1.5 w-1.5"
                  style={{ background: COLOR_UV }}
                />
                UV
              </span>
              <span className="font-mono tabular-nums text-ink">
                {(point.uv ?? 0).toLocaleString("en-US")}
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

/**
 * 来源五桶的展示顺序与中文名（v33 · C4）。
 * 顺序按「离用户越近越靠前」排：直接访问 → 搜索 → 社交 → 外链 → 站内；
 * 与后端 service/analytics.go 的 classifySource 五常量一一对应，
 * 表里没列到的桶（后端新增分类）按原名兜底展示，不至于静默丢行。
 */
const SOURCE_ORDER = ["direct", "search", "social", "referral", "internal"] as const;

const SOURCE_LABELS: Record<string, string> = {
  direct: "直接访问",
  search: "搜索引擎",
  social: "社交媒体",
  referral: "外部链接",
  internal: "站内互链",
};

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

export default function Analytics() {
  const [days, setDays] = useState<RangeDays>(14);
  const [mode, setMode] = useState<ChartMode>("line");
  /** 同一条错误只弹一次 toast（react-query 会重试）。 */
  const lastErrorRef = useRef<string | null>(null);

  const analyticsQuery = useQuery({
    queryKey: qk.adminAnalytics(days),
    queryFn: () => api.get<AnalyticsSummary>(`/admin/analytics?days=${days}`),
    placeholderData: keepPreviousData,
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

  const summary = analyticsQuery.data;
  const daily = summary?.daily ?? [];
  const topPages = summary?.topPages ?? [];
  const topReferrers = summary?.topReferrers ?? [];
  // 来源五桶（v33 · C4）：按会话入口归桶的 direct/search/social/referral/internal。
  // 老后端没有 sources 字段时按空数组兜底，「来源构成」卡显示空态。
  const sources = summary?.sources ?? [];
  const sourcesTotal = sources.reduce((sum, row) => sum + (row.count ?? 0), 0);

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

  const loading = analyticsQuery.isLoading;

  /*
   * 转化漏斗：UV → 浏览 → 会话 → 报名（v33 · C10 四段版）。
   * 条宽按「占 UV 与 PV 的最大值」算 —— 漏斗的每一步都在回答「还剩多少人」，
   * 按最大值归一的话报名那一步永远会画成满条，那就不叫漏斗了。
   */
  const funnel = summary?.funnel ?? null;
  const funnelUv = funnel?.uniqueVisitors ?? 0;
  const funnelSteps = funnel
    ? [
        { key: "uniqueVisitors", label: "UV", unit: "独立 IP", value: funnelUv },
        { key: "pageviews", label: "浏览", unit: "PV", value: funnel.pageviews },
        { key: "sessions", label: "会话", unit: "会话", value: funnel.sessions },
        { key: "registrations", label: "报名", unit: "报名", value: funnel.registrations },
      ]
    : [];
  const funnelBase = funnel ? Math.max(funnelUv, funnel.pageviews) : 0;
  const sessionRate = funnel && funnelBase > 0 ? (funnel.sessions / funnelBase) * 100 : 0;
  const registerRate = funnel && funnel.sessions > 0 ? (funnel.registrations / funnel.sessions) * 100 : 0;
  const overallRate = funnel && funnelBase > 0 ? (funnel.registrations / funnelBase) * 100 : 0;

  /** 地区页面：地区码走中文名，路径原样（运营要拿它去 grep 日志）。 */
  const regionPageRows = useMemo(
    () =>
      (summary?.regionPages ?? []).map((row, index) => {
        const region = (row.region ?? "").trim();
        const path = (row.path ?? "").trim();
        return {
          id: `region-page:${index}:${region}:${path}`,
          region,
          path,
          count: row.count,
        };
      }),
    [summary],
  );
  const regionPagesMax = regionPageRows.reduce((max, row) => Math.max(max, row.count), 0);

  const cards: StatCardDef[] = summary
    ? [
        {
          key: "pageviews",
          label: "PV",
          hint:
            (summary.totals.botCount ?? 0) > 0
              ? `近 ${summary.days} 天 · bot 过滤 −${(summary.totals.botCount ?? 0).toLocaleString("en-US")}`
              : `近 ${summary.days} 天累计`,
          value: summary.totals.pageviews,
          icon: Eye,
          accent: "text-ember",
        },
        {
          key: "uv",
          label: "UV",
          // 按原始 IP 去重；ip_raw 只活 90 天（保留任务），90 天窗口最早几天会偏小。
          hint: "独立 IP（按原始地址去重）",
          value: summary.totals.uniqueVisitors ?? 0,
          icon: Fingerprint,
          accent: "text-flare",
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
          hint: "账号 / 会话口径去重",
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
          // 只留总数：分诊与状态流转已经拆到 /admin/feedback，这里不再给操作入口
          hint: "累计提交 · 处理在 /admin/feedback",
          value: summary.totals.feedback,
          icon: MessageSquareWarning,
          accent: "text-flare",
        },
      ]
    : [];

  const peakPv = daily.reduce((max, d) => Math.max(max, d.pageviews), 0);
  const peakUv = daily.reduce((max, d) => Math.max(max, d.uv ?? 0), 0);
  const totalPv = daily.reduce((sum, d) => sum + d.pageviews, 0);
  const totalUv = daily.reduce((sum, d) => sum + (d.uv ?? 0), 0);
  const pagesMax = topPages.reduce((max, row) => Math.max(max, row.views), 0);
  const referrersMax = topReferrers.reduce((max, row) => Math.max(max, row.views), 0);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / analytics"
        title="站点分析"
        description="流量趋势、热门页面、来源分布与转化漏斗；反馈收件箱已拆到独立页 /admin/feedback。"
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
              onClick={() => void analyticsQuery.refetch()}
              disabled={analyticsQuery.isFetching}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", analyticsQuery.isFetching && "animate-spin")}
              />
              {analyticsQuery.isFetching ? "刷新中" : "刷新"}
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
          hint={`daily · pageviews / sessions / uv · ${daily.length} 个数据点`}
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
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-1.5 w-4" style={{ background: COLOR_UV }} />
                  UV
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
              { label: "合计 UV", value: totalUv },
              { label: "单日峰值 PV", value: peakPv },
              { label: "单日峰值 UV", value: peakUv },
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

      {/* 转化漏斗 + 地区页面：两块都来自同一个 /admin/analytics 回包，缺字段各自落空态 */}
      <div className="grid gap-2.5 lg:grid-cols-2">
        <Panel>
          <PanelHead
            title="转化漏斗"
            hint={`UV → 浏览 → 会话 → 报名 · 近 ${summary?.days ?? days} 天`}
            icon={Filter}
            actions={
              funnel && funnelBase > 0 ? (
                <Badge tone="ember">整体 {overallRate.toFixed(1)}%</Badge>
              ) : null
            }
          />
          {loading ? (
            <SkeletonRows rows={4} />
          ) : !funnel || funnelBase === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={Filter}
                title="这个区间还没有漏斗数据"
                hint="等有访问与报名后，浏览 / 会话 / 报名会连成一条漏斗。"
              />
            </div>
          ) : (
            <div className="space-y-3 px-4 py-3">
              {funnelSteps.map((step) => {
                // 条宽按「占浏览」算：漏斗的每一步都在回答「还剩多少人」，
                // 按最大值归一的话报名那一步会永远画成满条。
                const width = funnelBase > 0 ? Math.max(3, (step.value / funnelBase) * 100) : 0;
                return (
                  <div key={step.key}>
                    <div className="flex items-center justify-between gap-3 text-[12px]">
                      <span className="text-muted">{step.label}</span>
                      <span className="font-mono tabular-nums text-ink">
                        {step.value.toLocaleString("en-US")}
                        <span className="ml-1 text-muted">{step.unit}</span>
                      </span>
                    </div>
                    <MiniBar
                      value={width}
                      tone={
                        step.key === "registrations"
                          ? "ember"
                          : step.key === "sessions"
                            ? "flare"
                            : step.key === "uniqueVisitors"
                              ? "ink"
                              : "muted"
                      }
                      className="mt-1.5 h-1.5"
                    />
                  </div>
                );
              })}

              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-2.5">
                <div>
                  <dt className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    浏览 → 会话
                  </dt>
                  <dd className="mt-0.5 font-display text-base font-semibold tabular-nums text-ion">
                    {sessionRate.toFixed(1)}%
                  </dd>
                </div>
                <div>
                  <dt className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    会话 → 报名
                  </dt>
                  <dd className="mt-0.5 font-display text-base font-semibold tabular-nums text-ember">
                    {registerRate.toFixed(1)}%
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </Panel>

        <Panel>
          <PanelHead
            title="地区页面"
            hint={`region × path · ${regionPageRows.length} 条`}
            icon={Globe2}
          />
          {loading ? (
            <SkeletonRows rows={5} />
          ) : regionPageRows.length === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={Globe2}
                title="暂无地区页面数据"
                hint="埋点带上地区与路径后，这里按「哪个地区看了哪些页面」汇总。"
              />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[420px]">
              <THead>
                <TH className="w-24">地区</TH>
                <TH>路径</TH>
                <TH className="w-16 text-right">次数</TH>
                <TH className="w-[26%]">占比</TH>
              </THead>
              <tbody>
                {regionPageRows.map((row) => (
                  <TR key={row.id}>
                    <TD className="whitespace-nowrap">
                      <span className="text-[12px] text-ink" title={row.region || undefined}>
                        {regionLabel(row.region)}
                      </span>
                    </TD>
                    <TD className="max-w-[16rem]">
                      <span className="block truncate font-mono text-[12px] text-ink" title={row.path}>
                        {row.path || "/"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                      {row.count.toLocaleString("en-US")}
                    </TD>
                    <TD>
                      <MiniBar
                        value={
                          regionPagesMax > 0
                            ? Math.max(3, (row.count / regionPagesMax) * 100)
                            : 0
                        }
                        tone="flare"
                      />
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>
      </div>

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
          <PanelHead title="来源构成" hint="会话入口 · 五分类" icon={Activity} />
          {loading ? (
            <SkeletonRows rows={5} />
          ) : sources.length === 0 ? (
            <div className="p-3">
              <EmptyState
                title="暂无来源构成"
                hint="每个会话按入口 referrer 归进五个桶：直接 / 搜索 / 社交 / 外链 / 站内。"
                icon={Activity}
              />
            </div>
          ) : (
            <div className="space-y-2.5 p-3">
              {SOURCE_ORDER.filter((key) => sources.some((row) => row.source === key)).map(
                (key) => {
                  const row = sources.find((item) => item.source === key)!;
                  const pct = sourcesTotal > 0 ? (row.count / sourcesTotal) * 100 : 0;
                  return (
                    <div key={key} className="flex items-center gap-3">
                      <span className="w-16 shrink-0 text-[12px] text-muted">
                        {SOURCE_LABELS[key] ?? key}
                      </span>
                      <div className="h-2 min-w-0 flex-1 bg-panel-2">
                        <div
                          className="h-full bg-ember/70"
                          style={{ width: `${row.count > 0 ? Math.max(pct, 2) : 0}%` }}
                        />
                      </div>
                      <span className="w-28 shrink-0 text-right font-mono text-[12px] tabular-nums text-ink">
                        {row.count.toLocaleString("en-US")}
                        <span className="ml-1.5 text-muted">{pct.toFixed(1)}%</span>
                      </span>
                    </div>
                  );
                },
              )}
            </div>
          )}
        </Panel>

        <Panel>
          <PanelHead title="Top 来源" hint="外链 referrer 原文" icon={Activity} />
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
          title={summary?.ipRawVisible ? "来访 IP（完整）" : "来访 IP 段（脱敏）"}
          hint={
            summary?.ipRawVisible
              ? `ip_raw · ${ipRows.length} 个来源 · 超管可见 · 90 天保留`
              : `ip · ${ipRows.length} 个来源`
          }
          column={summary?.ipRawVisible ? "IP（完整）" : "IP（已脱敏）"}
          icon={Fingerprint}
          rows={ipRows}
          tone={summary?.ipRawVisible ? "ember" : "muted"}
          mono
          loading={loading}
          emptyHint={
            summary?.ipRawVisible
              ? "原始 IP 只保留最近 90 天（保留任务收缩）；超管专属，维护员看到的是脱敏段。"
              : "只保留打了码的 IP，用于排查异常来源；完整地址只有超管可见。"
          }
        />
      </div>
    </div>
  );
}

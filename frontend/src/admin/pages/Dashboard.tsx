import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supportsPostReview } from "../components/tournamentSelection";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ClipboardCheck,
  Database,
  ExternalLink,
  FileText,
  Inbox,
  MessageSquareWarning,
  Radio,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  Trophy,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { CountUp } from "@/components/fx/CountUp";
import { Badge } from "@/components/ui/badge";
import { TournamentStatusBadge } from "@/components/hud";
import { api, qk } from "@/lib/api";
import { formatTime, fromNow, regStatusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  AdminStats,
  AnalyticsSummary,
  AuditLog,
  FeedbackItem,
  TournamentView,
  FavoriteRankRow,
} from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  MiniBar,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
} from "../components/AdminKit";
import { AreaTrend } from "../components/AreaTrend";

/* -------------------------------------------------------------------------- */
/* Dashboard：运营控制台                                                       */
/*   · 顶部：PageHeader / 7-14-30 天 / 刷新 / 查看前台                          */
/*   · KPI 连排导轨（非独立四卡）→ 8/4 趋势 + 健康 → 6/6 待办/报名 → 5/4/3     */
/*   · 仅消费现有只读接口，不引入任何图表依赖                                   */
/* -------------------------------------------------------------------------- */

type AdminTournamentRow = TournamentView & { division?: string };

interface TournamentListPayload {
  items?: AdminTournamentRow[];
}

interface FeedbackListPayload {
  items?: FeedbackItem[];
}

interface AuditListPayload {
  items?: AuditLog[];
}

/** 今日待办里赛事小列表的一行（字段与 GET /api/admin/todos 的回包一一对应）。 */
interface AdminTodoTournament {
  id: string;
  title: string;
  status: string;
  startsAt: string;
  confirmedCount: number;
  matchesPlayed: number;
  totalMatches: number;
}

/**
 * GET /api/admin/todos 的聚合结果：待办数字 + 今日赛事明细（2026-12-15 取消签到后没有「未签到队伍」了）。
 * 状态用 string 而不是 TournamentStatus：后端多给一个未知状态时也照常展示徽章。
 */
interface AdminTodosPayload {
  pendingPlayers?: number;
  pendingTeams?: number;
  todayTournaments: number;
  matchesWithoutResults: number;
  tournaments: AdminTodoTournament[];
}

const RANGES = [7, 14, 30] as const;
type RangeDays = (typeof RANGES)[number];

const RANGE_LABEL: Record<RangeDays, string> = {
  7: "近 7 天",
  14: "近 14 天",
  30: "近 30 天",
};

const FEEDBACK_TYPE_LABELS: Record<FeedbackItem["type"], string> = {
  bug: "缺陷",
  feature: "需求",
  other: "其他",
};

const FEEDBACK_TYPE_TONES: Record<FeedbackItem["type"], "ember" | "flare" | "muted"> = {
  bug: "ember",
  feature: "flare",
  other: "muted",
};

/** 审计动作中文名；未登记的动作原样展示，避免新写入点被藏起来。 */
const AUDIT_LABELS: Record<string, string> = {
  "news.create": "新建资讯",
  "news.update": "更新资讯",
  "news.delete": "删除资讯",
  "tournament.create": "创建赛事",
  "tournament.update": "更新赛事",
  "tournament.room_code": "修改房间码",
  "user.role": "修改角色",
  "application.review": "审核办赛申请",
  "feedback.status": "反馈状态流转",
  "drop.reset": "重置空投",
  "hall.delete": "删除大厅帖",
};

function auditLabel(action: string): string {
  return AUDIT_LABELS[action] ?? action;
}

function compact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 10_000) return `${Math.round(value / 100) / 10}k`;
  return value.toLocaleString("en-US");
}

function pct(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)));
}

/** 用区间后半程 vs 前半程做环比，避免引入新的时间窗口接口。 */
function halfDelta(
  points: AnalyticsSummary["daily"],
  key: "pageviews" | "sessions",
): number | null {
  if (points.length < 4) return null;
  const half = Math.floor(points.length / 2);
  const prev = points.slice(0, half).reduce((sum, item) => sum + item[key], 0);
  const next = points.slice(points.length - half).reduce((sum, item) => sum + item[key], 0);
  if (prev <= 0) return null;
  return Math.round(((next - prev) / prev) * 1000) / 10;
}

type HealthState = "ok" | "down" | "bypass" | "standby";

const HEALTH_META: Record<HealthState, { label: string; dot: string; text: string }> = {
  ok: { label: "正常", dot: "bg-ion", text: "text-ion" },
  down: { label: "异常", dot: "bg-ember", text: "text-ember" },
  bypass: { label: "旁路", dot: "bg-muted/60", text: "text-muted" },
  standby: { label: "待命", dot: "bg-flare", text: "text-flare" },
};

function HealthRow({
  icon: Icon,
  label,
  sub,
  state,
  value,
}: {
  icon: LucideIcon;
  label: string;
  sub: string;
  state: HealthState;
  value: string;
}) {
  const meta = HEALTH_META[state];
  return (
    <div className="flex items-center gap-2.5 px-4 py-2.5">
      <span className="grid h-6 w-6 shrink-0 place-items-center border border-line bg-void/40">
        <Icon className="h-3 w-3 text-muted" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12px] text-ink">{label}</span>
          <span className={cn("h-1.5 w-1.5 shrink-0", meta.dot)} />
        </div>
        <div className="mt-0.5 truncate font-mono text-[11px] tracking-[0.06em] text-muted">
          {sub}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className={cn("font-mono text-[11px] uppercase tracking-[0.16em]", meta.text)}>
          {meta.label}
        </div>
        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted">{value}</div>
      </div>
    </div>
  );
}

function DeltaChip({ value, label }: { value: number | null; label: string }) {
  if (value === null) {
    return (
      <span className="inline-flex items-center gap-1 border border-line bg-void/40 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.1em] text-muted/70">
        {label} —
      </span>
    );
  }
  const up = value >= 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[11px] tabular-nums tracking-[0.06em]",
        up
          ? "border-ion/30 bg-ion/[0.06] text-ion"
          : "border-ember/30 bg-ember/[0.06] text-ember",
      )}
    >
      {up ? <ArrowUpRight className="h-2.5 w-2.5" /> : <ArrowDownRight className="h-2.5 w-2.5" />}
      {label} {Math.abs(value).toFixed(1)}%
    </span>
  );
}

function SplitBar({ segments }: { segments: { value: number; tone: string }[] }) {
  const total = segments.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  return (
    <div className="mt-2 flex h-[3px] w-full gap-px overflow-hidden bg-line/35">
      {total <= 0 ? (
        <span className="h-full w-full bg-line/50" />
      ) : (
        segments
          .filter((item) => item.value > 0)
          .map((item, index) => (
            <span
              key={`${item.tone}-${index}`}
              className={cn("h-full", item.tone)}
              style={{ width: `${(Math.max(0, item.value) / total) * 100}%` }}
            />
          ))
      )}
    </div>
  );
}

/** 波 P38：/admin/stream-stats 返回的 Hub 维度统计。 */
type HubStats = {
  channels: number;
  subscribers: number;
  userChannels: number;
  userSubscribers: number;
  tournamentChannels: number;
  tournamentSubscribers: number;
};

export default function Dashboard({ canPostReview }: { canPostReview: boolean }) {
  const [range, setRange] = useState<RangeDays>(14);
  const [statsLatency, setStatsLatency] = useState<number | null>(null);

  const statsQuery = useQuery({
    queryKey: qk.admin("stats"),
    queryFn: async () => {
      const started = performance.now();
      const payload = await api.get<AdminStats>("/admin/stats");
      setStatsLatency(Math.max(1, Math.round(performance.now() - started)));
      return payload;
    },
  });

  const analyticsQuery = useQuery({
    queryKey: qk.adminAnalytics(range),
    queryFn: () => api.get<AnalyticsSummary>(`/admin/analytics?days=${range}`),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 60_000,
  });

  const feedbackQuery = useQuery({
    queryKey: qk.admin("feedback", "new"),
    queryFn: () => api.get<FeedbackListPayload>("/admin/feedback?status=new&limit=50"),
    retry: false,
  });

  const tournamentsQuery = useQuery({
    queryKey: qk.admin("tournaments"),
    queryFn: async () => {
      const payload = await api.get<TournamentListPayload | AdminTournamentRow[]>(
        "/admin/tournaments",
      );
      return Array.isArray(payload) ? payload : payload.items ?? [];
    },
    retry: false,
  });

  const auditQuery = useQuery({
    queryKey: qk.adminAudit(4),
    queryFn: () => api.get<AuditListPayload>("/admin/audit?limit=4"),
    retry: false,
  });

  // 今日待办走独立接口：失败只降级这一张卡，绝不牵连下面的统计卡与图表。
  // 波 P39：缓存面板——atomic 计数器读，15s 轮询零压力。
  const cacheStatsQuery = useQuery({
    queryKey: qk.admin("cache-stats"),
    queryFn: () =>
      api.get<{
        cache: {
          enabled: boolean;
          l1Hits: number;
          l2Hits: number;
          misses: number;
          sets: number;
          breakerTrips: number;
          hitRatePct: number;
          breakerOpen: boolean;
        };
      }>("/admin/cache-stats"),
    refetchInterval: 15_000,
    retry: false,
  });

  // 波 P47：慢查询面板——pg_stat_statements 总耗时 top-10，30s 轮询。
  // 扩展没装时 enabled=false，面板给安装提示而不是报错。
  const slowQueriesQuery = useQuery({
    queryKey: qk.admin("slow-queries"),
    queryFn: () =>
      api.get<{
        enabled: boolean;
        items: {
          queryId: number;
          calls: number;
          totalExecMs: number;
          meanExecMs: number;
          rows: number;
          query: string;
        }[];
      }>("/admin/slow-queries?limit=10"),
    refetchInterval: 30_000,
    retry: false,
  });

  // 波 P40：收藏榜——GROUP BY 一次查，60s 轮询足够。
  const favTopQuery = useQuery({
    queryKey: qk.admin("favorites-top"),
    queryFn: () =>
      api.get<{ items: FavoriteRankRow[] }>("/admin/favorites-top?limit=5"),
    refetchInterval: 60_000,
    retry: false,
  });

  // 波 P38：SSE 在线面板——Hub 内存扫描，15s 轮询零压力。
  const streamStatsQuery = useQuery({
    queryKey: qk.admin("stream-stats"),
    queryFn: () => api.get<{ hub: HubStats }>("/admin/stream-stats"),
    refetchInterval: 15_000,
    retry: false,
  });

  const todosQuery = useQuery({
    queryKey: qk.admin("todos"),
    queryFn: () => api.get<AdminTodosPayload>("/admin/todos"),
    retry: false,
    staleTime: 30_000,
  });

  const stats = statsQuery.data;
  const analytics = analyticsQuery.data;
  const daily = analytics?.daily ?? [];
  const totals = analytics?.totals;
  const feedback = feedbackQuery.data?.items ?? [];
  const tournaments = tournamentsQuery.data ?? [];
  const auditLogs = auditQuery.data?.items ?? [];
  const todos = todosQuery.data;

  const breakdown = stats?.statusBreakdown ?? [];
  const breakdownTotal = breakdown.reduce((sum, row) => sum + row.count, 0);
  const pendingRegs = breakdown.find((row) => row.status === "pending")?.count ?? 0;
  const confirmedRegs = breakdown.find((row) => row.status === "confirmed")?.count ?? 0;
  const recent = stats?.recentRegistrations ?? [];

  const feedbackByType = useMemo(
    () => ({
      bug: feedback.filter((item) => item.type === "bug").length,
      feature: feedback.filter((item) => item.type === "feature").length,
      other: feedback.filter((item) => item.type === "other").length,
    }),
    [feedback],
  );

  const todayEvents = useMemo(() => {
    const now = new Date();
    const isToday = (iso?: string | null) => {
      if (!iso) return false;
      const date = new Date(iso);
      return !Number.isNaN(date.getTime()) && date.toDateString() === now.toDateString();
    };
    return tournaments
      .filter((row) => isToday(row.startsAt) || row.status === "checkin" || row.status === "ongoing")
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  }, [tournaments]);

  const pvTotal = totals?.pageviews ?? daily.reduce((sum, item) => sum + item.pageviews, 0);
  const sessionTotal = totals?.sessions ?? daily.reduce((sum, item) => sum + item.sessions, 0);
  const avgPv = daily.length > 0 ? Math.round(pvTotal / daily.length) : 0;
  const peak = daily.reduce(
    (best, item) => (item.pageviews > best.value ? { date: item.date, value: item.pageviews } : best),
    { date: "", value: 0 },
  );
  const sessionRatio = pvTotal > 0 ? Math.round((sessionTotal / pvTotal) * 100) : 0;
  const pvDelta = halfDelta(daily, "pageviews");
  const sessionDelta = halfDelta(daily, "sessions");

  const confirmRate = pct(confirmedRegs, stats?.registrations ?? 0);
  const newUsers = analyticsQuery.isPlaceholderData ? null : totals?.registrations ?? null;

  const metrics: {
    key: string;
    label: string;
    value: number;
    unit: string;
    icon: LucideIcon;
    aux: string;
    delta: { text: string; tone: "up" | "warn" | "neutral" };
    split: { value: number; tone: string }[];
  }[] = [
    {
      key: "users",
      label: "注册用户",
      value: stats?.users ?? 0,
      unit: "人",
      icon: Users,
      aux: `战队 ${stats?.teams ?? 0} 支${newUsers !== null ? ` · ${range} 天新增 ${newUsers}` : ""}`,
      delta: { text: newUsers !== null ? `+${newUsers}` : "—", tone: newUsers && newUsers > 0 ? "up" : "neutral" },
      split: [
        { value: newUsers ?? 0, tone: "bg-ion" },
        { value: Math.max(0, (stats?.users ?? 0) - (newUsers ?? 0)), tone: "bg-line" },
      ],
    },
    {
      key: "registrations",
      label: "赛事报名",
      value: stats?.registrations ?? 0,
      unit: "条",
      icon: ClipboardCheck,
      aux: `待审 ${pendingRegs} · 候补 ${stats?.waitlist ?? 0}`,
      delta: { text: `${confirmRate}% 确认`, tone: confirmRate >= 60 ? "up" : "warn" },
      split: [
        { value: confirmedRegs, tone: "bg-ember" },
        { value: stats?.waitlist ?? 0, tone: "bg-flare" },
        { value: pendingRegs, tone: "bg-muted/50" },
      ],
    },
    {
      key: "ongoing",
      label: "进行中赛事",
      value: stats?.ongoing ?? 0,
      unit: "场",
      icon: Trophy,
      aux: `赛程总数 ${stats?.tournaments ?? 0} · 今日 ${todayEvents.length}`,
      delta: { text: `${stats?.ongoing ?? 0} LIVE`, tone: (stats?.ongoing ?? 0) > 0 ? "up" : "neutral" },
      split: [
        { value: stats?.ongoing ?? 0, tone: "bg-ember" },
        { value: Math.max(0, (stats?.tournaments ?? 0) - (stats?.ongoing ?? 0)), tone: "bg-line" },
      ],
    },
    {
      key: "feedback",
      label: "待处理反馈",
      value: feedback.length,
      unit: "条",
      icon: MessageSquareWarning,
      aux: `缺陷 ${feedbackByType.bug} · 需求 ${feedbackByType.feature}`,
      delta: { text: `${feedback.length} NEW`, tone: feedback.length > 0 ? "warn" : "up" },
      split: [
        { value: feedbackByType.bug, tone: "bg-ember" },
        { value: feedbackByType.feature, tone: "bg-flare" },
        { value: feedbackByType.other, tone: "bg-muted/50" },
      ],
    },
  ];

  const todoItems = [
    {
      key: "feedback",
      label: "反馈分诊",
      count: feedback.length,
      hint: feedback[0]?.title || "收件箱已清空",
      to: "/admin/feedback",
    },
    {
      key: "pending",
      label: "报名审核",
      count: pendingRegs,
      hint: pendingRegs > 0 ? "确认名单或转入候补" : "没有待审核报名",
      to: "/admin/tournaments",
    },
    {
      key: "waitlist",
      label: "候补转正",
      count: stats?.waitlist ?? 0,
      hint: "有空位时按提交顺序递补",
      to: "/admin/tournaments",
    },
    {
      key: "today",
      label: "今日排期",
      count: todayEvents.length,
      hint: todayEvents[0]?.title || "今天没有要开赛或进行中的赛事",
      to: "/admin/tournaments",
    },
  ];
  const todoMax = Math.max(1, ...todoItems.map((item) => item.count));

  /* 仅展示当前账号可以处理的审核队列。 */
  const dutyCells: { key: string; label: string; value: number; hint: string; to: string }[] = [
    ...(todos?.pendingPlayers == null ? [] : [{
      key: "players", label: "选手待审", value: todos.pendingPlayers,
      hint: "核对选手资料", to: "/admin/users?tab=players",
    }]),
    ...(todos?.pendingTeams == null ? [] : [{
      key: "teams", label: "战队待审", value: todos.pendingTeams,
      hint: "核对战队资料", to: "/admin/teams?tab=review",
    }]),
    ...(canPostReview && tournamentsQuery.isSuccess ? [{
      key: "post-review", label: "赛事待结算",
      value: tournaments.filter(t => supportsPostReview(t) && !t.postReviewSettled).length,
      hint: "赛后复核与绿玩发放", to: "/admin/tournaments?status=post-review",
    }] : []),
    {
      key: "today",
      label: "今日赛事",
      value: todos?.todayTournaments ?? 0,
      hint: "今天开赛的赛事",
      to: "/admin/tournaments",
    },
    {
      key: "results",
      label: "缺赛果",
      value: todos?.matchesWithoutResults ?? 0,
      hint: "比分待录入",
      to: "/admin/tournaments?status=ongoing",
    },
  ];
  const dutyTotal = dutyCells.reduce((sum, cell) => sum + (cell.key === "today" ? 0 : cell.value), 0);

  const topTournaments = useMemo(
    () =>
      [...tournaments]
        .sort((a, b) => (b.registeredCount ?? 0) - (a.registeredCount ?? 0))
        .slice(0, 5),
    [tournaments],
  );

  const quickActions: { label: string; meta: string; desc: string; icon: LucideIcon; to: string }[] = [
    { label: "新建资讯", meta: "publish", desc: "公告与赛事前瞻", icon: FileText, to: "/admin/news" },
    { label: "新建赛事", meta: "create", desc: "赛程、房间码、规则", icon: Trophy, to: "/admin/tournaments" },
    { label: "审核申请", meta: "review", desc: "办赛资质与档期", icon: ClipboardCheck, to: "/admin/applications" },
    { label: "审计日志", meta: "audit", desc: "全量操作留痕", icon: ScrollText, to: "/admin/audit" },
  ];

  const probes = [
    statsQuery,
    analyticsQuery,
    feedbackQuery,
    tournamentsQuery,
    auditQuery,
  ];
  const probeOk = probes.filter((query) => query.isSuccess).length;
  const failedProbes = probes.length - probeOk;
  const statsLoading = statsQuery.isLoading;

  const overall =
    statsLoading && probeOk < probes.length
      ? "探测中"
      : failedProbes === 0
        ? "运行正常"
        : failedProbes <= 2
          ? "部分降级"
          : "链路异常";
  const overallTone =
    overall === "运行正常" ? "text-ion" : overall === "探测中" ? "text-muted" : "text-ember";

  const dbFailed = statsQuery.isError || tournamentsQuery.isError || auditQuery.isError;

  const hub = streamStatsQuery.data?.hub;
  const cacheStats = cacheStatsQuery.data?.cache;

  const healthRows: {
    key: string;
    icon: LucideIcon;
    label: string;
    sub: string;
    state: HealthState;
    value: string;
  }[] = [
    {
      key: "api",
      icon: Server,
      label: "API 网关",
      sub: "REST · 只读探针",
      state: statsQuery.isError ? "down" : statsQuery.isSuccess ? "ok" : "standby",
      value: `${probeOk}/5`,
    },
    {
      key: "db",
      icon: Database,
      label: "PostgreSQL",
      sub: "读链路 · stats / audit",
      state: dbFailed ? "down" : statsQuery.isSuccess ? "ok" : "standby",
      value: `${stats?.tournaments ?? 0} 场赛事`,
    },
    {
      key: "redis",
      icon: Zap,
      label: "读缓存",
      sub: cacheStats
        ? `L1 ${cacheStats.l1Hits} · L2 ${cacheStats.l2Hits} 命中 · 熔断 ${cacheStats.breakerTrips} 次`
        : "后台接口直读 DB",
      state: cacheStatsQuery.isError
        ? "down"
        : cacheStats?.breakerOpen
          ? "down"
          : cacheStats?.enabled
            ? "ok"
            : "bypass",
      value: cacheStats ? `${cacheStats.hitRatePct.toFixed(1)}%` : "BYPASS",
    },
    {
      key: "sse",
      icon: Radio,
      label: "SSE 推送",
      sub: hub
        ? `${hub.userSubscribers} 用户流 · ${hub.tournamentSubscribers} 观众流`
        : "赛事页 /stream",
      state: streamStatsQuery.isError
        ? "down"
        : streamStatsQuery.isSuccess
          ? "ok"
          : "standby",
      value: `${hub?.subscribers ?? 0} 连接`,
    },
  ];

  const refreshing = probes.some((query) => query.isFetching);
  const lastSyncAt = Math.max(
    statsQuery.dataUpdatedAt,
    analyticsQuery.dataUpdatedAt,
    feedbackQuery.dataUpdatedAt,
    tournamentsQuery.dataUpdatedAt,
    auditQuery.dataUpdatedAt,
  );

  const refreshAll = () => {
    void statsQuery.refetch();
    void analyticsQuery.refetch();
    void feedbackQuery.refetch();
    void tournamentsQuery.refetch();
    void auditQuery.refetch();
    void todosQuery.refetch();
    void streamStatsQuery.refetch();
    void cacheStatsQuery.refetch();
  };

  const kpiCellClass = (index: number) =>
    cn(
      "min-w-0 px-4 py-4",
      index > 0 && "border-t border-line",
      index % 2 === 1 && "sm:border-l sm:border-line",
      index === 1 && "sm:border-t-0",
      index >= 2 && "sm:border-t sm:border-line",
      index > 0 && "xl:border-t-0 xl:border-l xl:border-line",
    );

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / control room"
        title="运营总览"
        description="查看待审资料、赛后结算和今日赛程。"
        actions={
          <>
            <div className="flex items-center border border-line bg-panel" role="group" aria-label="统计时间范围">
              {RANGES.map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={range === days}
                  onClick={() => setRange(days)}
                  className={cn(
                    "h-9 border-l border-line px-2.5 font-mono text-[13px] uppercase tracking-[0.12em] transition-colors first:border-l-0",
                    range === days
                      ? "bg-ember/10 text-ember"
                      : "text-muted hover:bg-panel-2 hover:text-ink",
                  )}
                  title={`按${days}天窗口聚合流量`}
                >
                  {days}D
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={refreshAll}
              disabled={refreshing}
              className="inline-flex h-9 items-center gap-1.5 border border-line bg-panel px-2.5 font-mono text-[13px] uppercase tracking-[0.12em] text-muted transition-colors hover:border-ember/50 hover:text-ember disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              {refreshing ? "同步中" : "刷新"}
            </button>
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 border border-line bg-panel px-2.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink transition-colors hover:border-ember/50 hover:text-ember"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              查看前台
            </a>
          </>
        }
        meta={
          <>
            <Meta>
              最后同步{" "}
              <span className="text-ink tabular-nums">
                {lastSyncAt > 0
                  ? new Date(lastSyncAt).toLocaleTimeString("zh-CN", { hour12: false })
                  : "--:--:--"}
              </span>
            </Meta>
            <Meta>
              窗口 <span className="text-ink">{RANGE_LABEL[range]}</span>
            </Meta>
          </>
        }
      />

      {statsQuery.isError ? (
        <ErrorBlock
          title="总览计数加载失败"
          message={(statsQuery.error as Error)?.message ?? "未知错误"}
          onRetry={() => void statsQuery.refetch()}
        />
      ) : null}

      {/* 顶部：今日待办（独立 /admin/todos；失败只降级这一张卡，不牵连其它面板） */}
      <section aria-label="运营待办" className="border border-line bg-panel">
        <PanelHead
          title="运营待办"
          icon={ClipboardCheck}
          actions={
            <Meta>
              {todos ? (
                <>
                  待处理 <span className="text-ink">{dutyTotal}</span> 项
                </>
              ) : (
                "—"
              )}
            </Meta>
          }
        />
        {todosQuery.isLoading ? (
          <SkeletonRows rows={5} />
        ) : todosQuery.isError || !todos ? (
          <p className="px-4 py-5 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
            待办暂不可用
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-px bg-line sm:grid-cols-[repeat(auto-fit,minmax(140px,1fr))]">
              {dutyCells.map((cell) => (
                <Link key={cell.key} to={cell.to} className="group block min-w-0 bg-panel px-4 py-3.5 transition-colors hover:bg-panel-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
                      {cell.label}
                    </span>
                    <ArrowUpRight className="h-3 w-3 shrink-0 text-muted/50 transition-colors group-hover:text-ember" />
                  </div>
                  <div className="mt-2 flex items-end gap-1.5">
                    <span className={cn("font-display text-[26px] font-bold leading-none tabular-nums", cell.value > 0 && cell.key !== "today" ? "text-ion" : "text-ink")}>
                      {cell.value}
                    </span>
                    <span className="pb-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      {cell.key === "players" ? "人" : cell.key === "teams" ? "队" : cell.key === "results" ? "局" : "场"}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                    {cell.hint}
                  </div>
                </Link>
              ))}
            </div>

            <div className="border-t border-line">
              <div className="flex items-center justify-between gap-2 px-4 py-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                  今日赛事
                </span>
                <Link
                  to="/admin/tournaments"
                  className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
                >
                  赛事台 →
                </Link>
              </div>
              {todos.tournaments.length === 0 ? (
                <p className="border-t border-line/60 px-4 py-3 font-mono text-[12px] text-muted">
                  今天没有需要盯的赛事
                </p>
              ) : (
                <ul className="divide-y divide-line/50 border-t border-line/60">
                  {todos.tournaments.slice(0, 6).map((tournament) => (
                    <li key={tournament.id}>
                      <Link
                        to={`/admin/tournaments?status=${encodeURIComponent(tournament.status)}`}
                        className="group flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 transition-colors hover:bg-panel-2/40"
                      >
                        <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                          {tournament.title}
                        </span>
                        <TournamentStatusBadge status={tournament.status} />
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                          {formatTime(tournament.startsAt)}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                          确认 {tournament.confirmedCount} 队
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink">
                          {tournament.totalMatches > 0
                            ? `赛果 ${tournament.matchesPlayed}/${tournament.totalMatches}`
                            : "未排赛"}
                        </span>
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-muted/50 transition-colors group-hover:text-ember" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </section>

      {/* KPI：一条连排导轨，四个量级共享边框 */}
      <section aria-label="核心指标" className="grid grid-cols-1 border border-line bg-panel sm:grid-cols-2 xl:grid-cols-4">
        {statsLoading
          ? Array.from({ length: 4 }).map((_, index) => (
              <div key={`kpi-skeleton-${index}`} className={kpiCellClass(index)}>
                <div className="h-2 w-20 animate-pulse bg-line/50" />
                <div className="mt-3 h-8 w-24 animate-pulse bg-line/50" />
                <div className="mt-3 h-1.5 w-full animate-pulse bg-line/40" />
              </div>
            ))
          : metrics.map((metric, index) => {
              const Icon = metric.icon;
              return (
                <div key={metric.key} className={kpiCellClass(index)}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
                      <span className="text-ember/80">0{index + 1}</span>
                      <span className="ml-1.5">{metric.label}</span>
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0 text-muted/60" />
                  </div>
                  <div className="mt-2 flex items-end gap-1.5">
                    <span className="font-display text-[34px] font-bold leading-none tracking-[-0.01em] text-ink sm:text-[40px]">
                      <CountUp to={metric.value} duration={650} />
                    </span>
                    <span className="pb-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      {metric.unit}
                    </span>
                    <span
                      className={cn(
                        "ml-auto inline-flex shrink-0 items-center border px-1.5 py-0.5 font-mono text-[11px] tabular-nums tracking-[0.04em]",
                        metric.delta.tone === "up"
                          ? "border-ion/30 bg-ion/[0.06] text-ion"
                          : metric.delta.tone === "warn"
                            ? "border-ember/30 bg-ember/[0.06] text-ember"
                            : "border-line bg-void/40 text-muted",
                      )}
                    >
                      {metric.delta.text}
                    </span>
                  </div>
                  <div className="mt-1.5 truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                    {metric.aux}
                  </div>
                  <SplitBar segments={metric.split} />
                </div>
              );
            })}
      </section>

      {/* 波 P40：收藏榜 TOP 5——运营选赛参考：玩家用收藏投票。 */}
      <section aria-label="收藏榜" className="border border-line bg-panel">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
            收藏榜 TOP 5 · 玩家用收藏投票
          </span>
          <Meta>数据 /api/admin/favorites-top</Meta>
        </div>
        {favTopQuery.isLoading ? (
          <div className="grid gap-2 px-4 py-3 sm:grid-cols-2 xl:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-14 animate-pulse bg-line/25" />
            ))}
          </div>
        ) : favTopQuery.data?.items?.length ? (
          <div className="grid gap-2 px-4 py-3 sm:grid-cols-2 xl:grid-cols-5">
            {favTopQuery.data.items.slice(0, 5).map((row, i) => (
              <Link
                key={row.tournamentId}
                to={`/admin/tournaments/${row.tournamentId}`}
                className="group flex min-w-0 items-center gap-2.5 border border-line/70 bg-void/30 px-3 py-2 transition-colors hover:border-ember/40"
              >
                <span className="font-display text-[18px] font-bold leading-none text-ember/70 tabular-nums">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-ink transition-colors group-hover:text-ember">
                    {row.title}
                  </span>
                  <span className="mt-0.5 block font-mono text-[10px] tabular-nums text-muted">
                    {row.count} 收藏
                  </span>
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <p className="px-4 py-4 font-mono text-[12px] text-muted">
            还没有收藏数据
          </p>
        )}
      </section>

      {/* 波 P47：慢查询面板——pg_stat_statements 总耗时 top-10，
          这个库的时间都花在哪一眼看到。 */}
      <section aria-label="慢查询" className="border border-line bg-panel">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
            慢查询 TOP 10 · 总耗时倒序
          </span>
          <Meta>数据 /api/admin/slow-queries</Meta>
        </div>
        {slowQueriesQuery.data && !slowQueriesQuery.data.enabled ? (
          <p className="px-4 py-3 text-[12px] leading-relaxed text-muted">
            pg_stat_statements 未安装——postgres 容器加
            shared_preload_libraries=pg_stat_statements 重建后执行
            CREATE EXTENSION（migration 0044）。
          </p>
        ) : slowQueriesQuery.isLoading ? (
          <div className="px-4 py-3 text-[12px] text-muted">加载中…</div>
        ) : (slowQueriesQuery.data?.items.length ?? 0) === 0 ? (
          <p className="px-4 py-3 text-[12px] text-muted">还没有采集到语句——跑一会儿再刷新。</p>
        ) : (
          <div className="divide-y divide-line/60">
            {slowQueriesQuery.data!.items.map((row) => (
              <div key={row.queryId} className="flex items-center gap-3 px-4 py-2">
                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink" title={row.query}>
                  {row.query}
                </code>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                  {row.calls} 次 · 总 {Math.round(row.totalExecMs)}ms · 均{" "}
                  {row.meanExecMs.toFixed(1)}ms
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 主区 8/4：流量趋势 + 系统健康 */}
      <div className="grid gap-4 xl:grid-cols-12">
        <Panel className="flex min-w-0 flex-col xl:col-span-8">
          <PanelHead
            title="流量趋势"
            hint={`${range} 天 · PV / 会话`}
            icon={Activity}
            actions={
              <>
                <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  <span className="inline-block h-1.5 w-3 bg-ember" />
                  PV
                </span>
                <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  <span className="inline-block h-1.5 w-3 bg-flare" />
                  会话
                </span>
                <Link
                  to="/admin/analytics"
                  className="ml-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
                >
                  明细 →
                </Link>
              </>
            }
          />

          <div className="grid grid-cols-2 divide-x divide-y divide-line border-b border-line sm:grid-cols-4 sm:divide-y-0">
            {[
              { label: "PV 总量", value: compact(pvTotal), sub: RANGE_LABEL[range] },
              { label: "会话", value: compact(sessionTotal), sub: `会话/PV ${sessionRatio}%` },
              { label: "日均 PV", value: compact(avgPv), sub: `${daily.length} 个自然日` },
              {
                label: "峰值日",
                value: peak.date ? peak.date.slice(5) : "—",
                sub: `${compact(peak.value)} PV`,
              },
            ].map((item) => (
              <div key={item.label} className="min-w-0 px-4 py-2.5">
                <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
                  {item.label}
                </div>
                <div className="mt-1 truncate font-display text-[17px] font-semibold leading-none tracking-[0.02em] text-ink tabular-nums">
                  {analyticsQuery.isLoading ? "—" : item.value}
                </div>
                <div className="mt-1 truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                  {item.sub}
                </div>
              </div>
            ))}
          </div>

          <div className="min-h-[268px] flex-1 px-3 pb-1 pt-3">
            {analyticsQuery.isError ? (
              <div className="flex h-[268px] items-center justify-center">
                <div className="w-full max-w-md">
                  <ErrorBlock
                    title="趋势数据加载失败"
                    message={(analyticsQuery.error as Error)?.message ?? "未知错误"}
                    onRetry={() => void analyticsQuery.refetch()}
                  />
                </div>
              </div>
            ) : analyticsQuery.isLoading ? (
              <div className="h-[268px] animate-pulse bg-line/25" />
            ) : (
              <AreaTrend
                points={daily}
                fill
                height={268}
                ariaLabel={`${range} 天 PV 与会话趋势`}
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Meta>后半程环比</Meta>
              <DeltaChip value={pvDelta} label="PV" />
              <DeltaChip value={sessionDelta} label="会话" />
            </div>
            <Meta className="tabular-nums">
              峰值 <span className="text-ink">{peak.date ? peak.date.slice(5) : "—"}</span> · 数据
              /api/admin/analytics?days={range}
            </Meta>
          </div>
        </Panel>

        <Panel className="flex min-w-0 flex-col xl:col-span-4">
          <PanelHead
            title="系统健康"
            hint="read-only probes"
            icon={ShieldCheck}
            actions={
              <span className="inline-flex items-center gap-1.5 border border-line bg-void/40 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                <span
                  className={cn(
                    "h-1.5 w-1.5",
                    overall === "运行正常"
                      ? "bg-ion"
                      : overall === "探测中"
                        ? "bg-flare"
                        : "bg-ember",
                  )}
                />
                {overall}
              </span>
            }
          />

          <div className="flex items-end justify-between gap-4 border-b border-line px-4 py-4">
            <div className="min-w-0">
              <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                probe status
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className={cn("font-display text-[25px] font-bold uppercase leading-none tracking-[0.04em]", overallTone)}>
                  {overall}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted">
                  {probeOk}/{probes.length}
                </span>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                API 往返
              </div>
              <div className="mt-1 font-display text-[19px] font-semibold leading-none text-ink tabular-nums">
                {statsLatency !== null ? statsLatency : "—"}
                <span className="ml-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                  ms
                </span>
              </div>
            </div>
          </div>

          <div className="divide-y divide-line/60">
            {healthRows.map((row) => (
              <HealthRow {...row} key={row.key} />
            ))}
          </div>

          <div className="mt-auto border-t border-line">
            <div className="flex items-center justify-between gap-2 px-4 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                最近审计
              </span>
              <Link
                to="/admin/audit"
                className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
              >
                全部 →
              </Link>
            </div>
            {auditQuery.isLoading ? (
              <SkeletonRows rows={3} className="pt-0" />
            ) : auditQuery.isError ? (
              <div className="px-4 pb-3">
                <ErrorBlock
                  title="审计流水加载失败"
                  message={(auditQuery.error as Error)?.message ?? "未知错误"}
                  onRetry={() => void auditQuery.refetch()}
                />
              </div>
            ) : auditLogs.length === 0 ? (
              <p className="border-t border-line/60 px-4 py-4 font-mono text-[12px] text-muted">
                暂无管理操作记录
              </p>
            ) : (
              <ul className="divide-y divide-line/50 border-t border-line/60">
                {auditLogs.map((log) => (
                  <li key={log.id} className="flex items-start gap-2.5 px-4 py-2.5">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 bg-ember/70" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate text-[12px] text-ink">
                          {auditLabel(log.action)}
                        </span>
                        <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted">
                          {fromNow(log.createdAt)}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                        {log.actorName || "系统"} · {log.detail || log.targetType || "—"}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>
      </div>

      {/* 第二行 6/6：队列与排期（旧 stats 口径，与新顶部「今日待办」区分）/ 最近报名 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="flex min-w-0 flex-col">
          <PanelHead
            title="队列与排期"
            hint="stats 口径"
            icon={ClipboardCheck}
            actions={
              <Meta>
                合计{" "}
                <span className="text-ink">{todoItems.reduce((sum, item) => sum + item.count, 0)}</span>{" "}
                项
              </Meta>
            }
          />
          <div className="divide-y divide-line/50">
            {todoItems.map((item) => {
              const idle = item.count === 0;
              return (
                <Link
                  key={item.key}
                  to={item.to}
                  className="group flex items-start gap-2.5 px-4 py-3 transition-colors hover:bg-panel-2/40"
                >
                  <span
                    className={cn(
                      "mt-0.5 grid h-5 w-5 shrink-0 place-items-center border font-mono text-[11px] tabular-nums",
                      idle
                        ? "border-line bg-void/30 text-muted/60"
                        : "border-ember/45 bg-ember/[0.07] text-ember",
                    )}
                  >
                    {idle ? "✓" : item.count}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12px] font-medium text-ink">{item.label}</span>
                      <span
                        className={cn(
                          "shrink-0 font-mono text-[11px] uppercase tracking-[0.16em]",
                          idle ? "text-muted/60" : "text-ember",
                        )}
                      >
                        {idle ? "done" : "pending"}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                      {item.hint}
                    </span>
                    <span className="mt-1.5 block">
                      <MiniBar value={(item.count / todoMax) * 100} tone={idle ? "muted" : "ember"} />
                    </span>
                  </span>
                  <ArrowUpRight className="mt-0.5 h-3 w-3 shrink-0 text-muted/50 transition-colors group-hover:text-ember" />
                </Link>
              );
            })}
          </div>
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
            <Meta>提醒 · 反馈与报名按时间倒序进入队列</Meta>
            <Link
              to="/admin/tournaments"
              className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
            >
              去处理 →
            </Link>
          </div>
        </Panel>

        <Panel className="flex min-w-0 flex-col">
          <PanelHead
            title="最近报名"
            hint={stats ? `共 ${breakdownTotal} 条` : undefined}
            icon={Inbox}
            actions={
              <Link
                to="/admin/tournaments"
                className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
              >
                全部 →
              </Link>
            }
          />
          <p className="border-b border-line px-4 py-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted sm:hidden">
            左右滑动查看状态与时间
          </p>
          {statsLoading ? (
            <SkeletonRows rows={6} />
          ) : recent.length === 0 ? (
            <div className="p-3">
              <EmptyBlock title="还没有报名记录" hint="队伍报名赛事后会出现在这里。" />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[460px]">
              <THead>
                <TH className="w-[34%]">战队</TH>
                <TH className="w-[32%]">赛事</TH>
                <TH className="w-20">状态</TH>
                <TH className="w-20 text-right">时间</TH>
              </THead>
              <tbody>
                {recent.slice(0, 6).map((row, index) => (
                  <TR key={`${row.teamName}-${row.createdAt}-${index}`}>
                    <TD className="max-w-[9rem] truncate text-ink">
                      {row.teamName || "未命名战队"}
                    </TD>
                    <TD className="max-w-[9rem] truncate text-muted">
                      {row.tournamentTitle || "——"}
                    </TD>
                    <TD>
                      <Badge
                        tone={
                          row.status === "confirmed"
                            ? "success"
                            : row.status === "waitlist"
                              ? "flare"
                              : "muted"
                        }
                      >
                        {regStatusLabel(row.status)}
                      </Badge>
                    </TD>
                    <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-muted">
                      {fromNow(row.createdAt)}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          )}
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
            <Meta>
              报名 = 已确认 <span className="text-ink">{confirmedRegs}</span> + 候补{" "}
              <span className="text-ink">{stats?.waitlist ?? 0}</span>
            </Meta>
          </div>
        </Panel>
      </div>

      {/* 第三行 5/4/3：Top 赛事 / 反馈队列 / 快捷操作 */}
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-12">
        <Panel className="flex min-w-0 flex-col lg:col-span-2 xl:col-span-5">
          <PanelHead
            title="Top 赛事"
            hint="按报名数"
            icon={Trophy}
            actions={
              <Link
                to="/admin/tournaments"
                className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
              >
                赛事台 →
              </Link>
            }
          />
          {tournamentsQuery.isLoading ? (
            <SkeletonRows rows={5} />
          ) : tournamentsQuery.isError ? (
            <div className="p-3">
              <ErrorBlock
                title="赛事列表加载失败"
                message={(tournamentsQuery.error as Error)?.message ?? "未知错误"}
                onRetry={() => void tournamentsQuery.refetch()}
              />
            </div>
          ) : topTournaments.length === 0 ? (
            <div className="p-3">
              <EmptyBlock title="还没有赛事" hint="创建赛事后，报名情况会在这里排序。" />
            </div>
          ) : (
            <div className="divide-y divide-line/50">
              {topTournaments.map((tournament, index) => {
                const capacity = pct(
                  tournament.confirmedCount ?? 0,
                  tournament.maxTeams ?? 0,
                );
                return (
                  <Link
                    key={tournament.id}
                    to="/admin/tournaments"
                    className="group block px-4 py-2.5 transition-colors hover:bg-panel-2/40"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "w-5 shrink-0 font-mono text-[12px] tabular-nums",
                          index === 0 ? "text-ember" : "text-muted",
                        )}
                      >
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                        {tournament.title}
                      </span>
                      <TournamentStatusBadge status={tournament.status} />
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 pl-7">
                      <MiniBar
                        value={capacity}
                        tone={index === 0 ? "ember" : "flare"}
                        className="flex-1"
                      />
                      <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink">
                        {tournament.confirmedCount ?? 0}/{tournament.maxTeams || "∞"}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                        · {tournament.registeredCount ?? 0} 报名
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
            <Meta>席位 = 已确认 / 上限 · 右侧为报名总数</Meta>
          </div>
        </Panel>

        <Panel className="flex min-w-0 flex-col xl:col-span-4">
          <PanelHead
            title="反馈队列"
            hint="status = new"
            icon={MessageSquareWarning}
            actions={
              <>
                <Meta>
                  <span className="text-ink">{feedback.length}</span> 待处理
                </Meta>
                <Link
                  to="/admin/analytics"
                  className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
                >
                  去分诊 →
                </Link>
              </>
            }
          />
          {feedbackQuery.isLoading ? (
            <SkeletonRows rows={5} />
          ) : feedbackQuery.isError ? (
            <div className="p-3">
              <ErrorBlock
                title="反馈队列加载失败"
                message={(feedbackQuery.error as Error)?.message ?? "未知错误"}
                onRetry={() => void feedbackQuery.refetch()}
              />
            </div>
          ) : feedback.length === 0 ? (
            <div className="p-3">
              <EmptyBlock title="收件箱已清空" hint="用户提交的反馈会先落在这里等待分诊。" />
            </div>
          ) : (
            <ul className="divide-y divide-line/50">
              {feedback.slice(0, 5).map((item) => (
                <li key={item.id} className="flex items-start gap-2 px-4 py-2.5">
                  <Badge tone={FEEDBACK_TYPE_TONES[item.type] ?? "muted"} className="mt-0.5 shrink-0">
                    {FEEDBACK_TYPE_LABELS[item.type] ?? item.type}
                  </Badge>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] text-ink" title={item.title}>
                      {item.title || "（无标题）"}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] tracking-[0.04em] text-muted">
                      {item.page || item.contact || "——"}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                    {fromNow(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
            <Meta>共 {feedback.length} 条</Meta>
          </div>
        </Panel>

        <Panel className="flex min-w-0 flex-col lg:col-span-2 xl:col-span-3">
          <PanelHead title="快捷操作" hint="常用入口" icon={Zap} />
          <div className="grid flex-1 grid-cols-1 gap-px bg-line sm:grid-cols-2">
            {quickActions.map((action) => {
              const Icon = action.icon;
              return (
                <Link
                  key={action.label}
                  to={action.to}
                  className="group flex min-h-[5.5rem] flex-col justify-between bg-panel px-4 py-3 transition-colors hover:bg-panel-2"
                >
                  <span className="flex items-center justify-between">
                    <Icon className="h-4 w-4 text-muted transition-colors group-hover:text-ember" />
                    <ArrowUpRight className="h-3 w-3 text-muted/50 transition-colors group-hover:text-ember" />
                  </span>
                  <span className="mt-3 block">
                    <span className="block font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
                      {action.label}
                    </span>
                    <span className="mt-0.5 block font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      {action.meta}
                    </span>
                    <span className="mt-1 block truncate text-[11px] leading-relaxed text-muted/80">
                      {action.desc}
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>
          <div className="mt-auto border-t border-line px-4 py-2.5">
            <Meta>全部后台页面 · 含草稿与只读视图</Meta>
          </div>
        </Panel>
      </div>

    </div>
  );
}

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowUpRight,
  BarChart3,
  ClipboardCheck,
  FileText,
  HeartPulse,
  Inbox,
  MessageSquareWarning,
  RefreshCw,
  Trophy,
  Users,
} from "lucide-react";

import { CountUp } from "@/components/fx/CountUp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TournamentStatusBadge } from "@/components/hud";
import { api, qk } from "@/lib/api";
import { formatTime, fromNow, regStatusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AdminStats, AnalyticsSummary, FeedbackItem, TournamentView } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  Metric,
  MiniBar,
  Panel,
  PanelHead,
  PageHeader,
  SkeletonRows,
  SkeletonTiles,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
} from "../components/AdminKit";
import { MiniTrend } from "../components/MiniTrend";

/** 后端 TournamentView 带 division，前端公共类型还没同步 —— 只在后台本地补。 */
type AdminTournamentRow = TournamentView & { division?: string };

interface TournamentListPayload {
  items?: AdminTournamentRow[];
}

async function fetchAdminTournaments(): Promise<AdminTournamentRow[]> {
  const payload = await api.get<TournamentListPayload | AdminTournamentRow[]>("/admin/tournaments");
  if (Array.isArray(payload)) return payload;
  return payload?.items ?? [];
}

const REG_BAR_TONE: Record<string, "ember" | "flare" | "ink" | "muted"> = {
  confirmed: "ember",
  waitlist: "flare",
  pending: "ink",
  disqualified: "muted",
  withdrawn: "muted",
};

const FEEDBACK_TYPE_LABELS: Record<FeedbackItem["type"], string> = {
  bug: "缺陷",
  feature: "需求",
  other: "其他",
};

const QUICK_LINKS = [
  { label: "新建资讯", hint: "/admin/news", icon: FileText, to: "/admin/news", external: false },
  { label: "赛事录分", hint: "/admin/tournaments", icon: Trophy, to: "/admin/tournaments", external: false },
  { label: "查看前台", hint: "/", icon: ArrowUpRight, to: "/", external: true },
  { label: "健康检查", hint: "/api/health", icon: HeartPulse, to: "/api/health", external: true },
];

export default function Dashboard() {
  const statsQuery = useQuery({
    queryKey: qk.admin("stats"),
    queryFn: () => api.get<AdminStats>("/admin/stats"),
  });

  const trendQuery = useQuery({
    queryKey: qk.adminAnalytics(14),
    queryFn: () => api.get<AnalyticsSummary>("/admin/analytics?days=14"),
    retry: false,
    staleTime: 60_000,
  });

  const feedbackQuery = useQuery({
    queryKey: qk.admin("feedback", "new"),
    queryFn: () => api.get<{ items: FeedbackItem[] }>("/admin/feedback?status=new"),
    retry: false,
  });

  const tournamentsQuery = useQuery({
    queryKey: qk.admin("tournaments"),
    queryFn: fetchAdminTournaments,
    retry: false,
  });

  const stats = statsQuery.data;
  const daily = trendQuery.data?.daily ?? [];
  const feedback = feedbackQuery.data?.items ?? [];
  const tournaments = tournamentsQuery.data ?? [];
  const loading = statsQuery.isLoading;

  const breakdown = stats?.statusBreakdown ?? [];
  const breakdownTotal = breakdown.reduce((sum, row) => sum + row.count, 0);
  const breakdownMax = breakdown.reduce((max, row) => Math.max(max, row.count), 0);
  const pendingRegs = breakdown.find((row) => row.status === "pending")?.count ?? 0;
  const recent = stats?.recentRegistrations ?? [];

  const todayEvents = useMemo(() => {
    const now = new Date();
    const isToday = (iso?: string | null) => {
      if (!iso) return false;
      const date = new Date(iso);
      return !Number.isNaN(date.getTime()) && date.toDateString() === now.toDateString();
    };
    return tournaments
      .filter((row) => isToday(row.startsAt) || row.status === "checkin" || row.status === "ongoing")
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
      .slice(0, 4);
  }, [tournaments]);

  const todoItems = [
    {
      key: "feedback",
      label: "反馈待分诊",
      count: feedback.length,
      hint: feedback.length > 0 ? `最新：${feedback[0].title || "无标题"}` : "收件箱已清空",
      to: "/admin/analytics",
      tone: "flare" as const,
    },
    {
      key: "pending",
      label: "报名待审核",
      count: pendingRegs,
      hint: pendingRegs > 0 ? "确认名单或转入候补" : "没有待审核报名",
      to: "/admin/tournaments",
      tone: "ember" as const,
    },
    {
      key: "waitlist",
      label: "候补待转正",
      count: stats?.waitlist ?? 0,
      hint: "有空位时按顺序转正",
      to: "/admin/tournaments",
      tone: "ember" as const,
    },
    {
      key: "live",
      label: "今日赛事",
      count: todayEvents.length,
      hint: todayEvents.length > 0 ? `最近：${todayEvents[0].title}` : "今天没有排期",
      to: "/admin/tournaments",
      tone: "ink" as const,
    },
  ];

  const metrics = [
    {
      label: "注册用户",
      value: stats?.users ?? 0,
      hint: stats ? `战队 ${stats.teams} 支` : "全部注册账号",
      icon: Users,
      tone: "ember" as const,
    },
    {
      label: "赛事报名",
      value: stats?.registrations ?? 0,
      hint: stats ? `候补 ${stats.waitlist} 条` : "全部报名记录",
      icon: ClipboardCheck,
      tone: "ember" as const,
    },
    {
      label: "进行中赛事",
      value: stats?.ongoing ?? 0,
      hint: stats ? `赛事总数 ${stats.tournaments} 场` : "签到 + 进行中",
      icon: Trophy,
      tone: "flare" as const,
    },
    {
      label: "待分诊反馈",
      value: feedback.length,
      hint: stats ? `资讯 ${stats.news} 篇` : "new 状态",
      icon: MessageSquareWarning,
      tone: "flare" as const,
    },
  ];

  const refreshing =
    statsQuery.isFetching ||
    trendQuery.isFetching ||
    feedbackQuery.isFetching ||
    tournamentsQuery.isFetching;

  const refreshAll = () => {
    void statsQuery.refetch();
    void trendQuery.refetch();
    void feedbackQuery.refetch();
    void tournamentsQuery.refetch();
  };

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="admin / dashboard"
        title="运营总览"
        description="全站计数、14 天流量趋势、今日待办与队列状态；数据来自 /api/admin/stats、/api/admin/analytics、/api/admin/feedback。"
        actions={
          <>
            <Meta className="hidden sm:inline">
              更新{" "}
              <span className="text-ink">
                {statsQuery.dataUpdatedAt
                  ? new Date(statsQuery.dataUpdatedAt).toLocaleTimeString("zh-CN", { hour12: false })
                  : "--:--:--"}
              </span>
            </Meta>
            <Button variant="outline" size="sm" onClick={refreshAll} disabled={refreshing}>
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              {refreshing ? "刷新中" : "刷新"}
            </Button>
          </>
        }
      />

      {statsQuery.isError ? (
        <ErrorBlock
          title="总览数据加载失败"
          message={(statsQuery.error as Error)?.message ?? "未知错误"}
          onRetry={() => void statsQuery.refetch()}
        />
      ) : null}

      {/* 核心指标 */}
      {loading ? (
        <SkeletonTiles count={4} />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {metrics.map((metric) => (
            <Metric
              key={metric.label}
              label={metric.label}
              hint={metric.hint}
              icon={metric.icon}
              tone={metric.tone}
              value={<CountUp to={metric.value} duration={700} />}
            />
          ))}
        </div>
      )}

      {/* 14 天趋势 mini chart */}
      <Panel>
        <PanelHead
          title="流量趋势"
          hint="14 天 · PV / 会话"
          icon={BarChart3}
          actions={
            <>
              <span className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
                <span className="inline-block h-1.5 w-3" style={{ background: "var(--accent)" }} />
                PV
              </span>
              <span className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
                <span className="inline-block h-1.5 w-3" style={{ background: "var(--accent-2)" }} />
                会话
              </span>
              <Link
                to="/admin/analytics"
                className="ml-1 font-mono text-[9px] uppercase tracking-[0.16em] text-muted transition-colors hover:text-ember"
              >
                站点分析 →
              </Link>
            </>
          }
        />
        <div className="px-3 pb-1 pt-2.5">
          {trendQuery.isLoading ? (
            <div className="h-[140px] animate-pulse bg-line/30" />
          ) : trendQuery.isError ? (
            <div className="flex h-[140px] items-center justify-center border border-dashed border-line bg-void/30 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              趋势数据不可用 · GET /api/admin/analytics
            </div>
          ) : (
            <MiniTrend points={daily} height={140} />
          )}
        </div>

        {/* 报名状态分布：压成一条横向条带 */}
        <Toolbar className="items-center gap-x-4 gap-y-1.5 border-b-0 border-t">
          <Meta>报名状态</Meta>
          {breakdown.length === 0 ? (
            <span className="font-mono text-[10px] text-muted">暂无报名数据</span>
          ) : (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5">
              {breakdown.map((row) => {
                const share = breakdownTotal > 0 ? Math.round((row.count / breakdownTotal) * 100) : 0;
                const width = breakdownMax > 0 ? Math.max(4, (row.count / breakdownMax) * 100) : 0;
                return (
                  <div
                    key={row.status}
                    className="flex min-w-[8.5rem] flex-1 basis-[8.5rem] items-center gap-2"
                  >
                    <span className="w-[3.75rem] shrink-0 truncate text-[10px] text-muted">
                      {regStatusLabel(row.status)}
                    </span>
                    <MiniBar value={width} tone={REG_BAR_TONE[row.status] ?? "muted"} className="flex-1" />
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink">
                      {row.count}
                    </span>
                    <span className="w-8 shrink-0 text-right font-mono text-[9px] tabular-nums text-muted">
                      {share}%
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Toolbar>
      </Panel>

      {/* 三栏：今日待办 / 最近报名 / 反馈队列 */}
      <div className="grid gap-2.5 lg:grid-cols-2 xl:grid-cols-3">
        <Panel className="flex flex-col">
          <PanelHead
            title="今日待办"
            hint="队列与排期"
            icon={ClipboardCheck}
            actions={
              <Meta>
                合计{" "}
                <span className="text-ink">
                  {todoItems.reduce((sum, item) => sum + item.count, 0)}
                </span>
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
                  className="group flex items-center gap-2.5 px-3 py-2 transition-colors hover:bg-panel-2/50"
                >
                  <span
                    className={cn(
                      "grid h-6 w-6 shrink-0 place-items-center border font-mono text-[9px] tabular-nums",
                      idle
                        ? "border-line bg-void/40 text-muted/60"
                        : item.tone === "flare"
                          ? "border-flare/40 bg-flare/10 text-flare"
                          : "border-ember/40 bg-ember/10 text-ember",
                    )}
                  >
                    {idle ? "✓" : String(item.count).padStart(2, "0")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-ink">
                      {item.label}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[9px] tracking-[0.06em] text-muted">
                      {item.hint}
                    </span>
                  </span>
                  <ArrowUpRight className="h-3 w-3 shrink-0 text-muted/60 transition-colors group-hover:text-ember" />
                </Link>
              );
            })}
          </div>

          <div className="mt-auto border-t border-line px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <Meta>今日排期</Meta>
              <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted">
                {tournamentsQuery.isLoading ? "…" : `${todayEvents.length} 场`}
              </span>
            </div>
            {todayEvents.length === 0 ? (
              <p className="mt-1.5 font-mono text-[10px] tracking-[0.06em] text-muted">
                今天没有签到或进行中的赛事。
              </p>
            ) : (
              <ul className="mt-1 space-y-1">
                {todayEvents.map((event) => (
                  <li key={event.id} className="flex items-center gap-2">
                    <span className="w-9 shrink-0 font-mono text-[10px] tabular-nums text-ink">
                      {formatTime(event.startsAt)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-muted">
                      {event.title}
                    </span>
                    <span className="shrink-0">
                      <TournamentStatusBadge status={event.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>

        <Panel className="flex flex-col">
          <PanelHead
            title="最近报名"
            hint={stats ? `共 ${breakdownTotal} 条` : undefined}
            icon={Inbox}
            actions={
              <Link
                to="/admin/tournaments"
                className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted transition-colors hover:text-ember"
              >
                全部 →
              </Link>
            }
          />
          {loading ? (
            <SkeletonRows rows={7} />
          ) : recent.length === 0 ? (
            <div className="p-3">
              <EmptyBlock title="还没有报名记录" hint="队伍报名赛事后会出现在这里。" />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[520px]">
              <THead>
                <TH className="w-[34%]">战队</TH>
                <TH>赛事</TH>
                <TH className="w-20">状态</TH>
                <TH className="w-20 text-right">时间</TH>
              </THead>
              <tbody>
                {recent.slice(0, 7).map((row, index) => (
                  <TR key={`${row.teamName}-${row.createdAt}-${index}`}>
                    <TD className="max-w-[11rem] truncate text-ink">
                      {row.teamName || "未命名战队"}
                    </TD>
                    <TD className="max-w-[13rem] truncate text-muted">
                      {row.tournamentTitle || "——"}
                    </TD>
                    <TD>
                      <Badge tone={row.status === "confirmed" ? "success" : row.status === "waitlist" ? "flare" : "muted"}>
                        {regStatusLabel(row.status)}
                      </Badge>
                    </TD>
                    <TD className="whitespace-nowrap text-right font-mono text-[10px] tabular-nums text-muted">
                      {fromNow(row.createdAt)}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>

        <Panel className="flex flex-col">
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
                  className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted transition-colors hover:text-ember"
                >
                  处理 →
                </Link>
              </>
            }
          />
          {feedbackQuery.isLoading ? (
            <SkeletonRows rows={6} />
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
              {feedback.slice(0, 6).map((item) => (
                <li key={item.id} className="flex items-start gap-2 px-3 py-2">
                  <Badge
                    tone={item.type === "bug" ? "ember" : item.type === "feature" ? "ion" : "muted"}
                    className="mt-0.5 shrink-0"
                  >
                    {FEEDBACK_TYPE_LABELS[item.type] ?? item.type}
                  </Badge>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] text-ink" title={item.title}>
                      {item.title || "（无标题）"}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[9px] tracking-[0.06em] text-muted">
                      {item.page || item.contact || "——"}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[9px] tabular-nums text-muted">
                    {fromNow(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* 快捷入口：一行 4 格 */}
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_LINKS.map((item) => {
          const Icon = item.icon;
          const body = (
            <>
              <span className="grid h-6 w-6 shrink-0 place-items-center border border-line bg-void/40 text-ember transition-colors group-hover:border-ember/50">
                <Icon className="h-3 w-3" />
              </span>
              <span className="min-w-0 flex-1 truncate font-display text-[12px] font-semibold tracking-[0.06em] text-ink">
                {item.label}
              </span>
              <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.14em] text-muted/70">
                {item.hint}
              </span>
              <ArrowUpRight className="h-3 w-3 shrink-0 text-muted/60 transition-colors group-hover:text-ember" />
            </>
          );
          const className =
            "group flex items-center gap-2 border border-line bg-panel px-2.5 py-2 transition-colors hover:border-ember/40 hover:bg-panel-2/50";

          return item.external ? (
            <a key={item.label} href={item.to} target="_blank" rel="noreferrer" className={className}>
              {body}
            </a>
          ) : (
            <Link key={item.label} to={item.to} className={className}>
              {body}
            </Link>
          );
        })}
      </div>

      <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/stats · GET /api/admin/analytics?days=14 · GET
        /api/admin/feedback?status=new · 进行中计数含「签到中」赛事
      </p>
    </div>
  );
}

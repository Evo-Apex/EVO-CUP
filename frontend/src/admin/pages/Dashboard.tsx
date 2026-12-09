import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  ClipboardCheck,
  FileText,
  HeartPulse,
  RefreshCw,
  Trophy,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { CountUp } from "@/components/fx/CountUp";
import { RegStatusBadge } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { formatDateTime, fromNow, regStatusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AdminStats } from "@/lib/types";

/** 状态条颜色：只走 token，三皮肤 / 明暗自动跟随。 */
const BAR_TONES: Record<string, string> = {
  confirmed: "bg-gradient-to-r from-ember to-ember-soft",
  waitlist: "bg-flare",
  pending: "bg-ion",
  disqualified: "bg-muted/50",
  withdrawn: "bg-muted/30",
};

interface StatCard {
  label: string;
  hint: string;
  value: number;
  icon: LucideIcon;
  accent: string;
}

interface QuickLink {
  title: string;
  hint: string;
  icon: LucideIcon;
  to: string;
  external: boolean;
}

const QUICK_LINKS: QuickLink[] = [
  { title: "新建资讯", hint: "写草稿、发布到前台", icon: FileText, to: "/admin/news", external: false },
  { title: "赛事管理", hint: "建赛、推进状态、录分", icon: Trophy, to: "/admin/tournaments", external: false },
  { title: "查看前台", hint: "新标签打开站点首页", icon: ArrowUpRight, to: "/", external: true },
  { title: "健康检查", hint: "GET /api/health", icon: HeartPulse, to: "/api/health", external: true },
];

function StatsSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {Array.from({ length: 5 }).map((_, index) => (
        <Card key={index} className="p-4">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="mt-3 h-7 w-20" />
          <Skeleton className="mt-2.5 h-2 w-24" />
        </Card>
      ))}
    </div>
  );
}

function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-sm font-semibold tracking-wide text-ink">
            总览数据加载失败
          </div>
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

function EmptyPanel({ text }: { text: string }) {
  return (
    <div className="border border-dashed border-line/80 bg-void/40 px-4 py-8 text-center text-xs text-muted">
      {text}
    </div>
  );
}

export default function Dashboard() {
  const statsQuery = useQuery({
    queryKey: qk.admin("stats"),
    queryFn: () => api.get<AdminStats>("/admin/stats"),
  });

  const stats = statsQuery.data;
  const loading = statsQuery.isLoading;

  const cards: StatCard[] = stats
    ? [
        { label: "用户", hint: "全部注册账号", value: stats.users, icon: Users, accent: "text-ember" },
        { label: "战队", hint: "含未满员队伍", value: stats.teams, icon: UsersRound, accent: "text-ion" },
        {
          label: "赛事",
          hint: `进行中 ${stats.ongoing}`,
          value: stats.tournaments,
          icon: Trophy,
          accent: "text-flare",
        },
        {
          label: "报名",
          hint: `候补 ${stats.waitlist}`,
          value: stats.registrations,
          icon: ClipboardCheck,
          accent: "text-ember",
        },
        { label: "资讯", hint: "草稿 + 已发布", value: stats.news, icon: FileText, accent: "text-ion" },
      ]
    : [];

  const breakdown = stats?.statusBreakdown ?? [];
  const breakdownTotal = breakdown.reduce((sum, row) => sum + row.count, 0);
  const breakdownMax = breakdown.reduce((max, row) => Math.max(max, row.count), 0);
  const recent = stats?.recentRegistrations ?? [];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / DASHBOARD
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">总览</h1>
          <p className="mt-1 text-xs text-muted">
            全站计数、最近报名与报名状态分布，数据来自 GET /api/admin/stats。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {stats ? (
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
              报名合计 <span className="text-ink">{breakdownTotal}</span>
            </span>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void statsQuery.refetch()}
            disabled={statsQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", statsQuery.isFetching && "animate-spin")} />
            {statsQuery.isFetching ? "刷新中" : "刷新"}
          </Button>
        </div>
      </header>

      {statsQuery.isError ? (
        <PanelError
          message={(statsQuery.error as Error)?.message ?? "未知错误"}
          onRetry={() => void statsQuery.refetch()}
        />
      ) : null}

      {loading ? <StatsSkeleton /> : null}

      {stats ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {cards.map((card) => {
            const Icon = card.icon;
            return (
              <Card
                key={card.label}
                className="group p-4 transition-colors hover:border-ember/40"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
                      {card.label}
                    </div>
                    <div className="mt-1.5 font-display text-3xl font-bold leading-none text-ink">
                      <CountUp to={card.value} duration={900} />
                    </div>
                    <div className="mt-2 truncate text-[10px] text-muted">{card.hint}</div>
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

      <div className={cn("grid gap-4 lg:grid-cols-12", statsQuery.isError && "hidden")}>
        <Card className="lg:col-span-8">
          <CardHeader className="flex-row items-center justify-between gap-3 p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardCheck className="h-4 w-4 text-ember" />
              最近报名
            </CardTitle>
            <Link
              to="/admin/tournaments"
              className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted transition-colors hover:text-ember"
            >
              全部赛事 →
            </Link>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            {loading ? (
              <div className="space-y-1.5">
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} className="h-8 w-full" />
                ))}
              </div>
            ) : recent.length === 0 ? (
              <EmptyPanel text="还没有报名记录。" />
            ) : (
              <div className="-mx-1 overflow-x-auto px-1">
                <table className="w-full min-w-[560px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                      <th className="py-2 pr-3 font-medium">队名</th>
                      <th className="py-2 pr-3 font-medium">赛事</th>
                      <th className="py-2 pr-3 font-medium">状态</th>
                      <th className="py-2 text-right font-medium">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((row, index) => (
                      <tr
                        key={`${row.teamName}-${row.createdAt}-${index}`}
                        className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                      >
                        <td className="max-w-[12rem] truncate py-2 pr-3 text-ink">
                          {row.teamName || "未命名战队"}
                        </td>
                        <td className="max-w-[16rem] truncate py-2 pr-3 text-muted">
                          {row.tournamentTitle || "——"}
                        </td>
                        <td className="py-2 pr-3">
                          <RegStatusBadge status={row.status} />
                        </td>
                        <td
                          className="whitespace-nowrap py-2 text-right font-mono text-[10px] tabular-nums text-muted"
                          title={formatDateTime(row.createdAt)}
                        >
                          {fromNow(row.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Trophy className="h-4 w-4 text-flare" />
              报名状态分布
            </CardTitle>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
              statusBreakdown · 赛事报名 · {breakdownTotal} 条
            </p>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            {loading ? (
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, index) => (
                  <div key={index}>
                    <Skeleton className="h-2.5 w-24" />
                    <Skeleton className="mt-1.5 h-1.5 w-full" />
                  </div>
                ))}
              </div>
            ) : breakdown.length === 0 ? (
              <EmptyPanel text="暂无报名数据。" />
            ) : (
              <div className="space-y-3">
                {breakdown.map((row) => {
                  const share = breakdownTotal > 0 ? Math.round((row.count / breakdownTotal) * 100) : 0;
                  const width = breakdownMax > 0 ? Math.max(3, (row.count / breakdownMax) * 100) : 0;
                  return (
                    <div key={row.status}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[11px] text-ink">
                          {regStatusLabel(row.status)}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
                          {row.count} · {share}%
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden bg-line/50">
                        <div
                          className={cn(
                            "h-full transition-[width] duration-700",
                            BAR_TONES[row.status] ?? "bg-muted/40",
                          )}
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_LINKS.map((item) => {
          const Icon = item.icon;
          const body = (
            <>
              <span className="grid h-8 w-8 shrink-0 place-items-center border border-line/70 bg-void/50 text-ember transition-colors group-hover:border-ember/40">
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-display text-sm font-semibold tracking-wide text-ink">
                  {item.title}
                </span>
                <span className="mt-0.5 block truncate text-[10px] text-muted">{item.hint}</span>
              </span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted transition-colors group-hover:text-ember" />
            </>
          );
          const className =
            "group flex items-center gap-3 border border-line/80 bg-panel/70 px-3.5 py-3 transition-colors hover:border-ember/40 hover:bg-panel-2/70";

          return item.external ? (
            <a
              key={item.title}
              href={item.to}
              target="_blank"
              rel="noreferrer"
              className={className}
            >
              {body}
            </a>
          ) : (
            <Link key={item.title} to={item.to} className={className}>
              {body}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

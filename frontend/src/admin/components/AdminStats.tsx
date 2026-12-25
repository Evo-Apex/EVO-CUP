import { useQuery } from "@tanstack/react-query";

import { api, qk } from "@/lib/api";
import type { AdminPlayerStatsSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * 后台数据栏（波 P19 抽共享，波 P19.1 分域）：
 *
 * 原来只有用户管理页顶部那一条，波 P19 抽成组件挂到了四个页面——但赛事战队管理、
 * 赛事管理、战队管理挂上去的是「总用户 / 超管 / 维护者 / 玩家」这种**用户域**计数，
 * 跟页面干的活（赛事 / 战队 / 报名）对不上。波 P19.1 拆成两个域：
 * - variant="users"：用户管理页——总用户 / 超管 / 维护者 / 玩家 / 待审核 / 佣兵市场；
 * - variant="tournaments"：赛事 / 战队域页面——赛事 / 进行中 / 战队 / 报名 / 待审核 / 佣兵市场，
 *   走 /admin/stats 一份回包（波 P19.1 后端补了 mercenaryOpen 字段）。
 */
export function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | string;
  tone?: "warning" | "ember";
}) {
  return (
    <div className="border border-line/70 bg-panel/60 px-3 py-2.5">
      <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-2xl font-bold tabular-nums",
          tone === "warning" ? "text-warning" : tone === "ember" ? "text-ember" : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

const STRIP_GRID = "grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6";
// 用户域五格专用（波 P103.2）：赛事域变体是六格，五格塞六列栅格会留空位。
const STRIP_GRID_USERS = "grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5";

interface AdminUsersStats {
  total: number;
  roleCounts?: Record<string, number>;
  mercenaryCount?: number;
  /** 已通过资料审核的玩家数（波 P103.2）。 */
  approvedCount?: number;
  /** 自由人玩家数：不属于任何战队（波 P103.2）。 */
  freelanceCount?: number;
}

/**
 * 用户域五格（波 P103.2 爸爸定调）：总用户 / 已通过审核玩家 / 待审核玩家 /
 * 佣兵市场开放玩家 / 自由人玩家。超管与维护者是治理域计数，不进看板。
 */
function UsersStatsStrip({ className }: { className?: string }) {
  const usersQuery = useQuery({
    queryKey: qk.admin("users", "stats-strip"),
    queryFn: () => api.get<AdminUsersStats>("/admin/users?limit=1"),
    staleTime: 60_000,
  });
  // 与用户管理页的待审计数同 queryKey：同屏时共用缓存不重复打。
  const pendingQuery = useQuery({
    queryKey: qk.admin("player-verifications", "pending-count"),
    queryFn: () =>
      api.get<{ total: number }>("/admin/player-verifications?status=pending&limit=1"),
    staleTime: 60_000,
    retry: false,
  });

  return (
    <div className={cn(STRIP_GRID_USERS, className)}>
      <StatCard label="总用户" value={usersQuery.data?.total ?? 0} />
      <StatCard label="已通过审核玩家" value={usersQuery.data?.approvedCount ?? 0} />
      <StatCard label="待审核玩家" value={pendingQuery.data?.total ?? 0} tone="warning" />
      <StatCard label="佣兵市场开放玩家" value={usersQuery.data?.mercenaryCount ?? 0} tone="ember" />
      <StatCard label="自由人玩家" value={usersQuery.data?.freelanceCount ?? 0} />
    </div>
  );
}

interface AdminStatsPayload {
  tournaments: number;
  ongoing: number;
  teams: number;
  registrations: number;
  mercenaryOpen: number;
  statusBreakdown?: { status: string; count: number }[];
  /** 波 P113：verify_status=pending 战队数——teams 域数据栏「战队待审」专用。 */
  teamPending?: number;
}

/**
 * 赛事 / 战队域：赛事 / 进行中 / 战队 / 报名 / 待审核 / 佣兵市场开放。
 * 一份 /admin/stats 回包全有（mercenaryOpen 是波 P19.1 后端补的）；
 * 待审核 = 报名状态分布里 status=pending 的计数。
 * 波 P113：teams 域（战队管理页）把「待审核」换成 teamPending——与「战队审核」
 * tab 同源的 verify_status=pending 计数，不再拿报名口径误导运营。
 */
function TournamentStatsStrip({ className, variant }: { className?: string; variant?: "tournaments" | "teams" }) {
  const statsQuery = useQuery({
    queryKey: qk.admin("stats", "strip"),
    queryFn: () => api.get<AdminStatsPayload>("/admin/stats"),
    staleTime: 60_000,
  });
  const data = statsQuery.data;
  const pending = data?.statusBreakdown?.find((row) => row.status === "pending")?.count ?? 0;
  const isTeams = variant === "teams";

  return (
    <div className={cn(STRIP_GRID, className)}>
      <StatCard label="赛事" value={data?.tournaments ?? 0} />
      <StatCard label="进行中" value={data?.ongoing ?? 0} tone="ember" />
      <StatCard label="战队" value={data?.teams ?? 0} />
      <StatCard label="报名" value={data?.registrations ?? 0} />
      <StatCard
        label={isTeams ? "战队待审" : "待审核"}
        value={isTeams ? (data?.teamPending ?? 0) : pending}
        tone="warning"
      />
      <StatCard label="佣兵市场开放" value={data?.mercenaryOpen ?? 0} tone="ember" />
    </div>
  );
}

/**
 * 成绩域（波 P20 用户成绩管理页）：参赛玩家 / 对局 / 总击杀 / 总积分 / ELO 均分 /
 * 佣兵市场开放。前五项走 /admin/player-stats 的 summary，佣兵市场走 /admin/stats
 * 的 mercenaryOpen。tournamentId 传入时跟表格同口径（选中那场），不传 = 全赛事。
 */
function StatsStrip({ tournamentId, className }: { tournamentId?: string; className?: string }) {
  const scope = tournamentId ?? "";
  const statsQuery = useQuery({
    queryKey: qk.admin("player-stats", `strip|${scope || "all"}`),
    queryFn: () =>
      api.get<{ total: number; summary: AdminPlayerStatsSummary }>(
        `/admin/player-stats?tournamentId=${encodeURIComponent(scope)}&limit=1`,
      ),
    staleTime: 60_000,
  });
  const adminStatsQuery = useQuery({
    queryKey: qk.admin("stats", "strip"),
    queryFn: () => api.get<{ mercenaryOpen: number }>("/admin/stats"),
    staleTime: 60_000,
  });
  const s = statsQuery.data?.summary;

  return (
    <div className={cn(STRIP_GRID, className)}>
      <StatCard label="参赛玩家" value={s?.players ?? 0} />
      <StatCard label="对局" value={s?.matches ?? 0} tone="ember" />
      <StatCard label="总击杀" value={s?.kills ?? 0} />
      <StatCard label="总积分" value={s?.points ?? 0} />
      <StatCard label="ELO 均分" value={(s?.avgElo ?? 0) > 0 ? Math.round(s?.avgElo ?? 0) : "——"} tone="warning" />
      <StatCard label="佣兵市场开放" value={adminStatsQuery.data?.mercenaryOpen ?? 0} tone="ember" />
    </div>
  );
}

/** 数据栏入口：variant 选域——用户管理挂 users，赛事/战队域挂 tournaments，成绩管理挂 stats。 */
export function AdminStatsStrip({
  variant = "users",
  tournamentId,
  className,
}: {
  variant?: "users" | "tournaments" | "teams" | "stats";
  tournamentId?: string;
  className?: string;
}) {
  if (variant === "tournaments" || variant === "teams") {
    return <TournamentStatsStrip className={className} variant={variant} />;
  }
  if (variant === "stats") {
    return <StatsStrip tournamentId={tournamentId} className={className} />;
  }
  return <UsersStatsStrip className={className} />;
}
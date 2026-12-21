import { useQuery } from "@tanstack/react-query";

import { api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * 后台数据栏（波 P19 抽共享）：用户管理页顶部那条「总用户 / 超级管理员 / 维护者 /
 * 玩家 / 待审核 / 佣兵市场开放」原来是 Users.tsx 和 TeamManageDialog.tsx 各抄一份的
 * StatCard，波 P19 抽到这里统一口径，数据栏组件 AdminStatsStrip 自取数，
 * 任何后台页挂一行就能用。
 */
export function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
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

interface AdminUsersStats {
  total: number;
  roleCounts?: Record<string, number>;
  mercenaryCount?: number;
}

/**
 * 六格数据栏：全量口径（不是当前页计数）——角色分布走 roleCounts（关键词全量），
 * 待审走审核队列 total，佣兵市场走后端 MercenaryOpenCount。limit=1 只为拿计数头。
 */
export function AdminStatsStrip({ className }: { className?: string }) {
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

  const roleCounts = usersQuery.data?.roleCounts ?? {};

  return (
    <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6", className)}>
      <StatCard label="总用户" value={usersQuery.data?.total ?? 0} />
      <StatCard label="超级管理员" value={roleCounts.admin ?? 0} />
      <StatCard label="维护者" value={roleCounts.maintainer ?? 0} />
      <StatCard label="玩家" value={roleCounts.player ?? 0} />
      <StatCard label="待审核" value={pendingQuery.data?.total ?? 0} tone="warning" />
      <StatCard label="佣兵市场开放" value={usersQuery.data?.mercenaryCount ?? 0} tone="ember" />
    </div>
  );
}
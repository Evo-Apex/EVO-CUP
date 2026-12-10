import { useQuery } from "@tanstack/react-query";
import { FileClock, MessageSquareQuote, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/misc";
import { applicationKeys, fetchMyApplications } from "@/features/applications/api";
import {
  APPLICATION_STATUS_LABELS,
  applicationStatusLabel,
  applicationStatusTone,
} from "@/features/applications/meta";
import { formatDateTime, formatLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/**
 * 页头下方的「我的办赛申请」状态条：
 * 每条申请一行，展示 pending / approved / rejected 与管理员备注。
 * 未登录时不渲染；登录但没提过申请时给一条引导行。
 */
export function MyApplicationsStrip() {
  const token = useAuthStore((state) => state.token);
  const enabled = Boolean(token);

  const query = useQuery({
    queryKey: applicationKeys.mine(),
    queryFn: fetchMyApplications,
    enabled,
    staleTime: 30_000,
  });

  if (!enabled) return null;

  const items = query.data?.items ?? [];
  const pendingCount = items.filter((item) => item.status === "pending").length;

  return (
    <section
      aria-label="我的办赛申请"
      className="hud-frame clip-notch-sm border border-line/70 bg-panel/60 px-3.5 py-2.5 [[data-mode=light]_&]:bg-panel/80"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line/50 pb-2">
        <span className="flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.24em] text-ember">
          <FileClock className="h-3 w-3" />
          MY APPLICATIONS / 我的办赛申请
        </span>
        <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
          共 <span className="tabular-nums text-ink">{items.length}</span> 条
          {pendingCount > 0 ? (
            <span className="ml-1 text-ember">· {pendingCount} 条待审核</span>
          ) : null}
        </span>
        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
          className="ml-auto inline-flex items-center gap-1 font-mono text-[13px] uppercase tracking-[0.16em] text-muted transition-colors hover:text-ember disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3 w-3", query.isFetching && "animate-spin")} />
          刷新
        </button>
      </div>

      {query.isLoading ? (
        <div className="space-y-1.5 pt-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      ) : query.isError ? (
        <p className="pt-2 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          我的办赛申请加载失败：{(query.error as Error)?.message ?? "未知错误"}
        </p>
      ) : items.length === 0 ? (
        <p className="pt-2 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          还没有提交过办赛申请 —— 点上方「申请办赛」开始，审核通过后会自动生成一场 draft 赛事。
        </p>
      ) : (
        <ul className="divide-y divide-line/50">
          {items.map((item) => (
            <li key={item.id} className="py-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <Badge
                  tone={applicationStatusTone(item.status)}
                  title={APPLICATION_STATUS_LABELS[item.status]}
                >
                  {applicationStatusLabel(item.status)}
                </Badge>
                <span className="min-w-0 truncate font-display text-sm tracking-[0.04em] text-ink">
                  {item.title}
                </span>
                <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                  {formatLabel(item.format)} · 上限 {item.maxTeams} 队 · 计划{" "}
                  {formatDateTime(item.scheduledAt)}
                </span>
                <span className="ml-auto font-mono text-[12px] tabular-nums tracking-[0.12em] text-muted/80">
                  提交 {formatDateTime(item.createdAt)}
                </span>
              </div>
              {item.reviewNote ? (
                <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-muted">
                  <MessageSquareQuote className="mt-0.5 h-3 w-3 shrink-0 text-ember" />
                  <span className="break-words">
                    <span className="text-ink/80">审核备注：</span>
                    {item.reviewNote}
                  </span>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default MyApplicationsStrip;

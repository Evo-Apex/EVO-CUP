import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import {
  applicationKeys,
  fetchAdminApplications,
  reviewApplication,
  type ApplicationAdminFilter,
} from "@/features/applications/api";
import {
  applicationStatusLabel,
  applicationStatusTone,
} from "@/features/applications/meta";
import { formatDateTime, formatLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * 社区办赛申请审核台：
 * GET   /api/admin/tournament-applications?status=  → {items}
 * PATCH /api/admin/tournament-applications/:id     → {application, tournamentId}
 * 通过后后端自动建一场 draft 赛事，这里只提示赛事草稿 id。
 */

const TABS: { key: ApplicationAdminFilter; label: string }[] = [
  { key: "pending", label: "待审核" },
  { key: "approved", label: "已通过" },
  { key: "rejected", label: "已拒绝" },
  { key: "all", label: "全部" },
];

/** 申请人只拿得到 uuid，后台显示前 8 位便于核对。 */
function shortId(id: string): string {
  return id ? `${id.slice(0, 8)}…` : "——";
}

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="shrink-0 text-muted/80">{label}</dt>
      <dd className="min-w-0 truncate text-ink">{value}</dd>
    </div>
  );
}

export default function Applications() {
  const [status, setStatus] = useState<ApplicationAdminFilter>("pending");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: applicationKeys.admin(status),
    queryFn: () => fetchAdminApplications(status),
  });

  const review = useMutation({
    mutationFn: (input: { id: string; status: "approved" | "rejected"; note: string }) =>
      reviewApplication(input.id, input.status, input.note),
    onSuccess: (result, variables) => {
      if (variables.status === "approved") {
        toast.success(
          result.tournamentId
            ? `已通过，赛事草稿 ${shortId(result.tournamentId)} 已创建`
            : "已通过该办赛申请",
        );
      } else {
        toast.success("已拒绝该办赛申请");
      }
      setNotes((prev) => {
        const next = { ...prev };
        delete next[variables.id];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: applicationKeys.all });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const items = query.data?.items ?? [];
  const busyId = review.isPending ? review.variables?.id : undefined;
  const busyStatus = review.isPending ? review.variables?.status : undefined;

  const setNote = (id: string, value: string) =>
    setNotes((prev) => ({ ...prev, [id]: value }));

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / APPLICATIONS
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">
            办赛申请
          </h1>
          <p className="mt-1 text-xs text-muted">
            通过即自动创建 draft 赛事（slug 自动、赛制与队伍上限沿用申请）；驳回理由会同步到申请人的状态条与站内通知。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            共 <span className="tabular-nums text-ink">{items.length}</span> 条
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")} />
            刷新
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-0.5 border border-line/70 bg-void/60 p-0.5">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatus(tab.key)}
              className={cn(
                "px-3 py-1 font-display text-[11px] font-semibold uppercase tracking-[0.14em] transition-colors",
                status === tab.key
                  ? "bg-ember text-[color:var(--on-accent)]"
                  : "text-muted hover:bg-white/5 hover:text-ink",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {query.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                办赛申请加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted">
                {(query.error as Error)?.message ?? "未知错误"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </Card>
      ) : null}

      {query.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <Card key={index} className="space-y-2 p-4">
              <Skeleton className="h-5 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-14 w-full" />
            </Card>
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card className="px-4 py-14 text-center">
          <ClipboardList className="mx-auto h-6 w-6 text-muted/70" />
          <p className="mt-2 font-display text-sm tracking-wide text-ink">
            {status === "pending" ? "没有待审核的办赛申请" : "此状态下没有申请"}
          </p>
          <p className="mt-1 text-xs text-muted">
            换个状态看看，或等社区玩家在赛事页提交新的办赛申请。
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {items.map((item) => {
            const note = notes[item.id] ?? "";
            const isPendingItem = item.status === "pending";
            const thisBusy = busyId === item.id;
            return (
              <Card key={item.id} className="p-4">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <Badge tone={applicationStatusTone(item.status)}>
                    {applicationStatusLabel(item.status)}
                  </Badge>
                  <h2 className="min-w-0 flex-1 break-words font-display text-base font-semibold tracking-[0.04em] text-ink">
                    {item.title}
                  </h2>
                  <span className="font-mono text-[10px] tabular-nums tracking-[0.14em] text-muted">
                    {formatDateTime(item.createdAt)}
                  </span>
                </div>

                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-[0.14em] sm:grid-cols-2 lg:grid-cols-3">
                  <MetaItem label="赛制" value={formatLabel(item.format)} />
                  <MetaItem label="队伍上限" value={`${item.maxTeams} 队`} />
                  <MetaItem label="计划开赛" value={formatDateTime(item.scheduledAt)} />
                  <MetaItem label="联系方式" value={item.contact || "——"} />
                  <MetaItem label="申请人" value={shortId(item.applicantId)} />
                  <MetaItem label="申请单号" value={shortId(item.id)} />
                </dl>

                <p className="mt-2 max-h-32 overflow-y-auto whitespace-pre-line break-words border-l border-line/70 pl-2.5 text-xs leading-relaxed text-muted">
                  {item.description || "（未填写说明）"}
                </p>

                {item.reviewNote ? (
                  <p className="mt-2 break-words border border-line/60 bg-panel-2/50 px-2.5 py-1.5 text-xs leading-relaxed text-muted">
                    <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink/80">
                      审核备注：
                    </span>
                    {item.reviewNote}
                  </p>
                ) : null}

                {isPendingItem ? (
                  <div className="mt-3 space-y-2 border-t border-line/60 pt-3">
                    <Textarea
                      value={note}
                      onChange={(event) => setNote(item.id, event.target.value)}
                      maxLength={500}
                      rows={2}
                      className="min-h-16 text-xs"
                      placeholder="审核备注（驳回时建议写清理由，最多 500 字）"
                      aria-label={`${item.title} 的审核备注`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                        {note.length}/500
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={thisBusy || item.status !== "pending"}
                          onClick={() =>
                            review.mutate({ id: item.id, status: "rejected", note })
                          }
                        >
                          {thisBusy && busyStatus === "rejected" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5" />
                          )}
                          拒绝
                        </Button>
                        <Button
                          size="sm"
                          disabled={thisBusy || item.status !== "pending"}
                          onClick={() =>
                            review.mutate({ id: item.id, status: "approved", note })
                          }
                        >
                          {thisBusy && busyStatus === "approved" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          通过并建赛
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/tournament-applications?status= · PATCH /api/admin/tournament-applications/:id
      </p>
    </div>
  );
}

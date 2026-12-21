import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Loader2,
  RefreshCw,
  Trash2,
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
  bulkDeleteApplications,
  bulkReviewApplications,
  deleteApplication,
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

import { PageHeader } from "../components/AdminKit";

/**
 * 社区办赛申请审核台：
 * GET    /api/admin/tournament-applications?status=  → {items}
 * PATCH  /api/admin/tournament-applications/:id     → {application, tournamentId}
 * DELETE /api/admin/tournament-applications/:id     → 删记录（波 P11）
 * POST   /api/admin/tournament-applications/bulk-review / bulk-delete（波 P11）
 * 通过后后端自动建赛事（娱乐 / 竞技场直接报名中），这里只提示赛事 id。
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
  // 波 P11：批量操作——勾选集合 + 批量备注。
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkNote, setBulkNote] = useState("");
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
            ? `已通过，赛事 ${shortId(result.tournamentId)} 已创建`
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

  const bulk = useMutation({
    mutationFn: async (input: {
      action: "approve" | "reject" | "delete";
      ids: string[];
      note: string;
    }) => {
      if (input.action === "delete") {
        return bulkDeleteApplications(input.ids);
      }
      return bulkReviewApplications(
        input.ids,
        input.action === "approve" ? "approved" : "rejected",
        input.note,
      );
    },
    onSuccess: (result, variables) => {
      const failed = Object.keys((result as { failed?: Record<string, string> }).failed ?? {}).length;
      if (variables.action === "delete") {
        const deleted = (result as { deleted?: number }).deleted ?? 0;
        toast.success(`已删除 ${deleted} 条申请${failed ? `，${failed} 条失败` : ""}`);
      } else {
        const reviewed = (result as { reviewed?: number }).reviewed ?? 0;
        toast.success(
          `已${variables.action === "approve" ? "通过" : "拒绝"} ${reviewed} 条${failed ? `，${failed} 条失败` : ""}`,
        );
      }
      setSelected(new Set());
      setBulkNote("");
      void queryClient.invalidateQueries({ queryKey: applicationKeys.all });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteApplication(id),
    onSuccess: () => {
      toast.success("已删除该申请记录");
      void queryClient.invalidateQueries({ queryKey: applicationKeys.all });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const items = query.data?.items ?? [];
  const busyId = review.isPending ? review.variables?.id : undefined;
  const busyStatus = review.isPending ? review.variables?.status : undefined;

  const setNote = (id: string, value: string) =>
    setNotes((prev) => ({ ...prev, [id]: value }));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(items.map((item) => item.id)));

  // 勾选集合收敛到当前列表：切 tab 或刷新后不残留看不见的选中项。
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(items.map((item) => item.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visible.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [items]);

  const bulkBusy = bulk.isPending;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / applications"
        title="办赛申请"
        description="通过即自动建赛（娱乐 / 竞技场直接报名中）；驳回理由同步给申请人；删除只删申请记录，不动已落地的赛事。"
        actions={
          <>
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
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
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-0.5 border border-line/70 bg-void/60 p-0.5">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatus(tab.key)}
              className={cn(
                "px-3 py-1 font-display text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors",
                status === tab.key
                  ? "bg-ember text-[color:var(--on-accent)]"
                  : "text-muted hover:bg-white/5 hover:text-ink",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {items.length > 0 ? (
          <Button variant="ghost" size="sm" type="button" onClick={toggleAll}>
            {allSelected ? "清空选择" : `全选（${items.length}）`}
          </Button>
        ) : null}
      </div>

      {/* 波 P11：批量操作条——同意 / 拒绝 / 删除。 */}
      {selected.size > 0 ? (
        <Card className="space-y-2 border-ember/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-ink">
              已选 <span className="tabular-nums text-ember">{selected.size}</span> 条
            </span>
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              批量备注用于拒绝理由（可留空）
            </span>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={bulkBusy}
                onClick={() =>
                  bulk.mutate({
                    action: "approve",
                    ids: [...selected],
                    note: "",
                  })
                }
              >
                {bulkBusy && bulk.variables?.action === "approve" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                批量通过
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={bulkBusy}
                onClick={() =>
                  bulk.mutate({
                    action: "reject",
                    ids: [...selected],
                    note: bulkNote,
                  })
                }
              >
                {bulkBusy && bulk.variables?.action === "reject" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <XCircle className="h-3.5 w-3.5" />
                )}
                批量拒绝
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={bulkBusy}
                onClick={() => {
                  if (!window.confirm(`删除选中的 ${selected.size} 条申请记录？已落地的赛事不受影响。`)) return;
                  bulk.mutate({ action: "delete", ids: [...selected], note: "" });
                }}
              >
                {bulkBusy && bulk.variables?.action === "delete" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                批量删除
              </Button>
            </div>
          </div>
          <Textarea
            value={bulkNote}
            onChange={(event) => setBulkNote(event.target.value)}
            maxLength={500}
            rows={2}
            className="min-h-14 text-xs"
            placeholder="批量拒绝理由（最多 500 字）"
            aria-label="批量拒绝理由"
          />
        </Card>
      ) : null}

      {query.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                办赛申请加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[12px] leading-relaxed text-muted">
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
            换个状态，或等社区玩家在赛事页提交新的办赛申请。
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {items.map((item) => {
            const note = notes[item.id] ?? "";
            const isPendingItem = item.status === "pending";
            const thisBusy = busyId === item.id;
            const checked = selected.has(item.id);
            const deleteBusy = remove.isPending && remove.variables === item.id;
            return (
              <Card key={item.id} className="p-4">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(item.id)}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-[color:var(--accent)]"
                    aria-label={`选择「${item.title}」`}
                  />
                  <Badge tone={applicationStatusTone(item.status)}>
                    {applicationStatusLabel(item.status)}
                  </Badge>
                  <h2 className="min-w-0 flex-1 break-words font-display text-base font-semibold tracking-[0.04em] text-ink">
                    {item.title}
                  </h2>
                  <span className="font-mono text-[12px] tabular-nums tracking-[0.14em] text-muted">
                    {formatDateTime(item.createdAt)}
                  </span>
                </div>

                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 font-mono text-[12px] uppercase tracking-[0.14em] sm:grid-cols-2 lg:grid-cols-3">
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
                    <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-ink/80">
                      审核备注：
                    </span>
                    {item.reviewNote}
                  </p>
                ) : null}

                <div className="mt-3 space-y-2 border-t border-line/60 pt-3">
                  {isPendingItem ? (
                    <Textarea
                      value={note}
                      onChange={(event) => setNote(item.id, event.target.value)}
                      maxLength={500}
                      rows={2}
                      className="min-h-16 text-xs"
                      placeholder="审核备注（驳回时建议写清理由，最多 500 字）"
                      aria-label={`${item.title} 的审核备注`}
                    />
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                      {isPendingItem ? `${note.length}/500` : "已处理记录可删除"}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {/* 波 P11：任何状态都能删记录（删申请不动已落地赛事）。 */}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={deleteBusy}
                        onClick={() => {
                          if (!window.confirm(`删除「${item.title}」的申请记录？已落地的赛事不受影响。`)) return;
                          remove.mutate(item.id);
                        }}
                      >
                        {deleteBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        删除
                      </Button>
                      {isPendingItem ? (
                        <>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={thisBusy}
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
                            disabled={thisBusy}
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
                        </>
                      ) : null}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <p className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/tournament-applications?status= · PATCH /:id · DELETE /:id · POST bulk-review / bulk-delete
      </p>
    </div>
  );
}
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Loader2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label } from "@/components/ui/form";
import { overstatMatchText, overstatProfileUrl } from "@/features/overstat/shared";
import { api } from "@/lib/api";
import type { OverstatClaimView } from "@/lib/types";

import { refreshElo } from "./elo/shared";

const CLAIMS_KEY = ["admin", "overstat-claims"] as const;

/** 等确认的 Overstat 账号；没有 ELO 权限的人拿到的是空列表。 */
export function useOverstatClaims(enabled = true): OverstatClaimView[] {
  const query = useQuery({
    enabled,
    queryKey: CLAIMS_KEY,
    queryFn: () => api.get<{ items: OverstatClaimView[] }>("/admin/elo/claims"),
    retry: false,
    staleTime: 30_000,
  });
  return enabled ? query.data?.items ?? [] : [];
}

/** 一个待确认账号的核对信息：Overstat 名字、和 EA ID 一不一样、打过哪场。 */
export function OverstatClaimInfo({ claim }: { claim: OverstatClaimView }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={overstatProfileUrl(claim)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-ink hover:text-ember"
        >
          <span className="truncate">{claim.name || claim.overstatId}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="在 Overstat 打开" />
        </a>
        {claim.boundTo ? (
          <Badge tone="danger">已经绑给 {claim.boundTo}</Badge>
        ) : claim.sameName ? (
          <Badge tone="success">和 EA ID 一样</Badge>
        ) : (
          <Badge tone="warning">和 EA ID 不一样</Badge>
        )}
      </div>
      <div className="mt-0.5 text-[12px] text-muted">
        {claim.overstatId} · {overstatMatchText(claim)}
      </div>
    </div>
  );
}

/**
 * 选手自己填的 Overstat 账号，等管理员确认（2026-12-16）。
 * 资料还在待审的人，通过资料时会一起通过；这里主要处理资料早就通过、后来才填的。没有待确认的就不显示。
 */
export function OverstatClaimsPanel() {
  const queryClient = useQueryClient();
  const claims = useOverstatClaims();
  const [rejecting, setRejecting] = useState<OverstatClaimView | null>(null);
  const [note, setNote] = useState("");

  const review = useMutation({
    mutationFn: (vars: { claim: OverstatClaimView; approve: boolean; note?: string }) =>
      api.patch<{ items: OverstatClaimView[] }>(`/admin/elo/claims/${vars.claim.id}`, {
        approve: vars.approve,
        note: vars.note ?? "",
      }),
    onSuccess: (data, vars) => {
      queryClient.setQueryData(CLAIMS_KEY, data);
      void queryClient.invalidateQueries({ queryKey: ["admin", "todos"] });
      setRejecting(null);
      setNote("");
      if (vars.approve) refreshElo(queryClient);
      toast.success(vars.approve ? `已绑定到 ${vars.claim.username}，成绩已经归过去` : "已驳回，原因已发给选手");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (claims.length === 0) return null;
  return (
    <section className="mb-4">
      <h2 className="mb-2 font-display text-lg font-bold text-ink">待确认的 Overstat 账号（{claims.length}）</h2>
      <Card className="p-0">
        <ul className="divide-y divide-line/60">
          {claims.map((claim) => {
            const busy = review.isPending && review.variables?.claim.id === claim.id;
            return (
              <li key={claim.id} className="grid items-center gap-3 p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto]">
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-semibold text-ink">{claim.nickname || claim.username}</div>
                  <div className="truncate text-[12px] text-muted">EA ID：{claim.eaId || "没填"}</div>
                </div>
                <OverstatClaimInfo claim={claim} />
                <div className="flex gap-2 md:justify-end">
                  <Button
                    size="sm"
                    disabled={review.isPending || Boolean(claim.boundTo)}
                    onClick={() => review.mutate({ claim, approve: true })}
                  >
                    {busy && review.variables?.approve ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    通过
                  </Button>
                  <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => setRejecting(claim)}>
                    <X className="h-3.5 w-3.5" />
                    驳回
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      <Dialog
        open={Boolean(rejecting)}
        onOpenChange={(open) => (open ? null : setRejecting(null))}
        title="驳回 Overstat 账号"
        description={rejecting ? `${rejecting.nickname || rejecting.username} · ${rejecting.name || rejecting.overstatId}` : undefined}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setRejecting(null)}>
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={!rejecting || !note.trim() || review.isPending}
              onClick={() => rejecting && review.mutate({ claim: rejecting, approve: false, note: note.trim() })}
            >
              确认驳回
            </Button>
          </>
        }
      >
        <Field>
          <Label htmlFor="claim-note">原因（会发给选手）</Label>
          <Input
            id="claim-note"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例如：这个账号不是你的"
          />
        </Field>
      </Dialog>
    </section>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { MercenaryContractView } from "@/lib/types";

import { MERCENARY_QUERY_ROOT, MERCENARY_TEAM_LIMIT, mercenaryKeys } from "./shared";

/**
 * 个人档案里的「我当雇佣兵的战队」（2026-12-15 维护者定的）：
 * 收到的邀请在这里接受或拒绝；一人最多 3 支战队，满了要先解除一个才能接受新的。
 * 通知里的链接是 /profile#mercenary，所以卡片带 id="mercenary"。
 */
export function MyMercenaryCard({ available }: { available: boolean }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<MercenaryContractView | null>(null);

  const query = useQuery({
    queryKey: mercenaryKeys.mine(),
    queryFn: () => api.get<{ items: MercenaryContractView[]; limit: number }>("/me/mercenary-contracts"),
  });
  const items = query.data?.items ?? [];
  const limit = query.data?.limit ?? MERCENARY_TEAM_LIMIT;
  const active = items.filter((item) => item.status === "active");
  const pending = items.filter((item) => item.status === "pending");
  const full = active.length >= limit;

  const refresh = () => void queryClient.invalidateQueries({ queryKey: MERCENARY_QUERY_ROOT });
  const action = useMutation({
    mutationFn: ({ item, kind }: { item: MercenaryContractView; kind: "accept" | "decline" | "end" }) =>
      api.post(`/mercenary-contracts/${item.id}/${kind}`),
    onSuccess: (_data, { item, kind }) => {
      toast.success(
        kind === "accept"
          ? `你现在是 ${item.teamName} 的雇佣兵了`
          : kind === "decline"
            ? "已拒绝邀请"
            : `已解除和 ${item.teamName} 的雇佣兵关系`,
      );
      setConfirming(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const busy = action.isPending;

  return (
    <Card id="mercenary" className="scroll-mt-24 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember">我当雇佣兵的战队</span>
        <Badge tone={full ? "flare" : "muted"}>
          {active.length}/{limit} 队
        </Badge>
      </div>

      {query.isLoading ? (
        <p className="mt-3 text-xs text-muted">正在加载…</p>
      ) : query.isError ? (
        <p className="mt-3 text-xs text-ember">{(query.error as Error).message}</p>
      ) : items.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {available ? "还没有战队邀请你。" : "打开「可接雇佣兵」并保存，队长才能邀请你。"}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line/60 border border-line/70 bg-panel-2/40">
          {pending.map((item) => (
            <li key={item.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <TeamLogo src={item.teamLogoUrl} name={item.teamName} size="sm" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/teams/${item.teamId}`}
                      className="truncate text-sm font-semibold text-ink hover:text-ember"
                    >
                      {item.teamName}
                    </Link>
                    <Badge tone="ion">邀请你</Badge>
                  </div>
                  {item.message ? (
                    <div className="mt-0.5 truncate text-[12px] text-muted">「{item.message}」</div>
                  ) : null}
                  {full ? (
                    <div className="mt-0.5 text-[12px] text-flare">已满 {limit} 队，先解除一个才能接受</div>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-2 sm:justify-end">
                <Button
                  size="sm"
                  disabled={busy || full}
                  onClick={() => action.mutate({ item, kind: "accept" })}
                >
                  <Check className="h-3.5 w-3.5" />
                  接受
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => action.mutate({ item, kind: "decline" })}
                >
                  <X className="h-3.5 w-3.5" />
                  拒绝
                </Button>
              </div>
            </li>
          ))}
          {active.map((item) => (
            <li key={item.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <TeamLogo src={item.teamLogoUrl} name={item.teamName} size="sm" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/teams/${item.teamId}`}
                      className="truncate text-sm font-semibold text-ink hover:text-ember"
                    >
                      {item.teamName}
                    </Link>
                    <span className="font-mono text-[12px] text-muted">{item.teamTag}</span>
                    {item.lockedBy ? <Badge tone="flare">比赛中</Badge> : null}
                  </div>
                  {item.lockedBy ? (
                    <div className="mt-0.5 truncate text-[12px] text-muted">
                      「{item.lockedBy}」结束后才能解除
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-2 sm:justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || Boolean(item.lockedBy)}
                  onClick={() => setConfirming(item)}
                >
                  解除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={Boolean(confirming)}
        onOpenChange={(open) => (open ? null : setConfirming(null))}
        title="解除雇佣兵关系"
        description={confirming ? `解除后你不再是 ${confirming.teamName} 的雇佣兵。` : undefined}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setConfirming(null)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={!confirming || busy}
              onClick={() => confirming && action.mutate({ item: confirming, kind: "end" })}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              确认解除
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
    </Card>
  );
}

export default MyMercenaryCard;

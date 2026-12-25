import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IdCard, Loader2, Search, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/form";
import { EloCell, MemberAvatar } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { rankLabel } from "@/lib/ranks";
import type { MercenaryCandidateView, MercenaryContractView } from "@/lib/types";

import {
  MERCENARY_QUERY_ROOT,
  MERCENARY_TEAM_LIMIT,
  formatMercenaryElo,
  mercenaryKeys,
  mercenaryName,
} from "./shared";

/**
 * 战队页的「雇佣兵」一节（2026-12-15 维护者定的）：
 * - 生效中的雇佣兵谁都能看，没有时也显示这一节（2026-12-16 维护者定的）；待回复的邀请队长和网站管理员能看（后端只发给他们）；
 * - 「邀请雇佣兵」「撤回邀请」按钮只有队长有；
 * - 队长、雇佣兵本人都能解除；雇佣兵在还没结束的赛事上场名单里时按钮是灰的。
 */
export function TeamMercenaries({
  teamId,
  isCaptain,
  viewerId,
  onOpenPlayer,
}: {
  teamId: string;
  isCaptain: boolean;
  viewerId?: string;
  /** 点雇佣兵打开选手卡片，和点队员一样。 */
  onOpenPlayer: (item: MercenaryContractView) => void;
}) {
  const queryClient = useQueryClient();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [confirming, setConfirming] = useState<MercenaryContractView | null>(null);

  const query = useQuery({
    queryKey: mercenaryKeys.team(teamId),
    queryFn: () => api.get<{ items: MercenaryContractView[] }>(`/teams/${teamId}/mercenaries`),
    enabled: Boolean(teamId),
  });
  const items = query.data?.items ?? [];
  const active = items.filter((item) => item.status === "active");
  const pending = items.filter((item) => item.status === "pending");

  const endMutation = useMutation({
    mutationFn: (item: MercenaryContractView) => api.post(`/mercenary-contracts/${item.id}/end`),
    onSuccess: (_data, item) => {
      toast.success(item.status === "pending" ? "邀请已撤回" : `已解除和 ${mercenaryName(item)} 的雇佣兵关系`);
      setConfirming(null);
      void queryClient.invalidateQueries({ queryKey: MERCENARY_QUERY_ROOT });
      // 「我的战队」里带着雇佣兵人数（报名面板用它判断人数够不够）
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">03 / MERCENARIES</span>
            <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
          </div>
          <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">雇佣兵</h2>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Badge tone={active.length > 0 ? "ember" : "muted"}>{active.length} 人</Badge>
          {isCaptain ? (
            <Button size="sm" variant="secondary" onClick={() => setInviteOpen(true)}>
              <UserPlus className="h-4 w-4" />
              邀请雇佣兵
            </Button>
          ) : null}
        </div>
      </div>

      {query.isLoading ? (
        <Card className="p-4 text-xs text-muted">正在加载雇佣兵…</Card>
      ) : query.isError ? (
        <Card className="p-4 text-xs text-ember">{(query.error as Error).message}</Card>
      ) : items.length === 0 && !isCaptain ? (
        <Card className="p-4 text-[13px] text-muted">还没有雇佣兵</Card>
      ) : items.length === 0 ? (
        <EmptyState
          title="还没有雇佣兵"
          description="邀请其他选手当本队雇佣兵，对方同意后，报名时可以带他上场。"
          icon={<UserPlus className="h-6 w-6" />}
        />
      ) : (
        <Card className="divide-y divide-line/60 p-0">
          {[...active, ...pending].map((item) => {
            const waiting = item.status === "pending";
            const canEnd = isCaptain || (!waiting && viewerId === item.userId);
            return (
              <div key={item.id} className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <MercenaryIdentity item={item} onOpen={() => onOpenPlayer(item)} />
                  <EloCell rating={item.eloRating} games={item.eloGames} />
                </div>
                {canEnd ? (
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    {item.lockedBy ? (
                      <span className="text-[12px] text-muted">「{item.lockedBy}」结束后才能解除</span>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(item.lockedBy) || endMutation.isPending}
                      onClick={() => (waiting ? endMutation.mutate(item) : setConfirming(item))}
                    >
                      {waiting ? "撤回邀请" : "解除"}
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </Card>
      )}

      {isCaptain ? (
        <InviteMercenaryDialog open={inviteOpen} onOpenChange={setInviteOpen} teamId={teamId} />
      ) : null}

      <Dialog
        open={Boolean(confirming)}
        onOpenChange={(open) => (open ? null : setConfirming(null))}
        title="解除雇佣兵关系"
        description={
          confirming
            ? isCaptain
              ? `解除后 ${mercenaryName(confirming)} 不再是本队雇佣兵，报名时不能再带他上场。`
              : `解除后你不再是 ${confirming.teamName} 的雇佣兵。`
            : undefined
        }
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setConfirming(null)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={!confirming || endMutation.isPending}
              onClick={() => confirming && endMutation.mutate(confirming)}
            >
              {endMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              确认解除
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
    </section>
  );
}

/** 雇佣兵的名字和所在战队，整块能点，打开选手卡片。 */
function MercenaryIdentity({ item, onOpen }: { item: MercenaryContractView; onOpen: () => void }) {
  const name = mercenaryName(item);
  const waiting = item.status === "pending";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`查看 ${name} 的选手卡片`}
      className="group flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
    >
      <MemberAvatar
        name={name}
        avatarUrl={item.avatarUrl}
        className="h-11 w-11 text-sm transition-colors group-hover:border-ember/60"
      />
      <span className="block min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink transition-colors group-hover:text-ember">
            {name}
          </span>
          <Badge tone={waiting ? "muted" : "ember"}>{waiting ? "等对方回复" : "雇佣兵"}</Badge>
          {item.lockedBy ? <Badge tone="flare">比赛中</Badge> : null}
          <IdCard className="h-3 w-3 shrink-0 text-muted/40 transition-colors group-hover:text-ember" aria-hidden />
        </span>
        <span className="mt-0.5 block truncate text-[12px] text-muted">
          所在战队：{item.homeTeam ? item.homeTeam.name : "自由身"}
        </span>
      </span>
    </button>
  );
}

/** 队长邀请雇佣兵：搜打开了「可接雇佣兵」的选手，一人一个「邀请」按钮。 */
function InviteMercenaryDialog({
  open,
  onOpenChange,
  teamId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamId: string;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [keyword, setKeyword] = useState("");

  // 停手 300ms 再搜，打字时不用每个字发一次请求。
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(text.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [text]);

  const query = useQuery({
    queryKey: mercenaryKeys.candidates(teamId, keyword),
    queryFn: () =>
      api.get<{ items: MercenaryCandidateView[]; limit: number }>(
        `/teams/${teamId}/mercenary-candidates?limit=200&q=${encodeURIComponent(keyword)}`,
      ),
    enabled: open && Boolean(teamId),
  });
  const limit = query.data?.limit ?? MERCENARY_TEAM_LIMIT;
  const candidates = query.data?.items ?? [];

  const invite = useMutation({
    mutationFn: (candidate: MercenaryCandidateView) =>
      api.post(`/teams/${teamId}/mercenaries`, { userId: candidate.userId }),
    onSuccess: (_data, candidate) => {
      toast.success(`已邀请 ${mercenaryName(candidate)}，等对方同意`);
      void queryClient.invalidateQueries({ queryKey: MERCENARY_QUERY_ROOT });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="邀请雇佣兵"
      footer={
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="搜昵称或用户名"
            className="pl-9"
            aria-label="搜索选手"
          />
        </div>

        {query.isLoading ? (
          <p className="py-6 text-center text-xs text-muted">正在加载…</p>
        ) : query.isError ? (
          <p className="py-6 text-center text-xs text-ember">{(query.error as Error).message}</p>
        ) : candidates.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">没有找到可以邀请的选手</p>
        ) : (
          <ul className="max-h-80 divide-y divide-line/60 overflow-y-auto border border-line/70 bg-panel-2/40">
            {candidates.map((candidate) => {
              const name = mercenaryName(candidate);
              const full = candidate.teams >= limit;
              const sending = invite.isPending && invite.variables?.userId === candidate.userId;
              return (
                <li key={candidate.userId} className="flex items-center gap-3 px-3 py-2.5">
                  <MemberAvatar name={name} className="h-9 w-9 text-xs" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink">{name}</div>
                    <div className="truncate font-mono text-[12px] text-muted">
                      {rankLabel(candidate.rankTier)} · ELO {formatMercenaryElo(candidate.eloRating)}
                    </div>
                  </div>
                  <Badge tone={full ? "flare" : "muted"} title="他现在是几支战队的雇佣兵">
                    {candidate.teams}/{limit} 队
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    variant={candidate.invited ? "ghost" : "secondary"}
                    disabled={candidate.invited || invite.isPending}
                    onClick={() => invite.mutate(candidate)}
                  >
                    {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {candidate.invited ? "已邀请" : "邀请"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

export default TeamMercenaries;

/**
 * 队长的「邀请入队」弹窗（波 O4）：转会选人旁边的新入口。
 *
 * 两个页签：
 *   - 自由选手：复用 /transfers/pool（波 O3 之后自由身默认进池），前端再按 teamId 为空
 *     过滤一道——池子里还混着开了「接受转会」的在队选手（那是被挖角位），入队邀请只该
 *     发给自由身；走 POST /teams/:id/invites 直邀，不吃任何开关。
 *   - 雇佣兵：走 /teams/:id/mercenary-candidates（列打开「可接雇佣兵」的选手），
 *     邀请打 POST /teams/:id/mercenaries，对方在佣兵收件箱接受。
 *
 * 「已邀请」徽标：队侧没有「我发过哪些邀请」的列表端点，弹窗会话内本地记一份；
 * 关掉重开会重新拉列表，重复邀请由后端唯一性兜底回 409。
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserRoundPlus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/form";
import { api } from "@/lib/api";

/** /transfers/pool 的一行：只声明本弹窗用得上的字段。 */
interface InvitePoolRow {
  userId: string;
  username: string;
  nickname?: string;
  eaId?: string;
  rankTierLabel?: string;
  eloRating?: number;
  teamId?: string;
  teamName?: string;
}

/** /teams/:id/mercenary-candidates 的一行。 */
interface InviteMercRow {
  userId: string;
  username: string;
  nickname?: string;
  rankTier?: string;
  eloRating?: number;
  teams: number;
  invited: boolean;
}

function displayName(row: { nickname?: string; username: string }): string {
  return (row.nickname ?? "").trim() || row.username;
}

export function TeamInviteDialog({
  teamId,
  open,
  onOpenChange,
}: {
  teamId: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"free" | "merc">("free");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  // 弹窗会话内的「已邀请」标记：后端队侧没有邀请列表端点，见文件头。
  const [invitedLocal, setInvitedLocal] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 320);
    return () => window.clearTimeout(timer);
  }, [search]);

  const params = new URLSearchParams();
  if (term) params.set("q", term);
  params.set("limit", "200");

  const poolQuery = useQuery({
    queryKey: ["team-invite-pool", teamId, term],
    queryFn: () => api.get<{ items: InvitePoolRow[] }>(`/transfers/pool?${params.toString()}`),
    enabled: open && tab === "free",
  });
  // 池子还混着开了接受转会的在队选手（被挖角位）；入队只邀自由身。
  const freePlayers = (poolQuery.data?.items ?? []).filter((row) => !row.teamId);

  const mercQuery = useQuery({
    queryKey: ["team-invite-merc", teamId, term],
    queryFn: () => api.get<{ items: InviteMercRow[] }>(`/teams/${teamId}/mercenary-candidates?limit=200&${params.toString()}`),
    enabled: open && tab === "merc",
  });
  const mercs = mercQuery.data?.items ?? [];

  const markInvited = (userId: string) => setInvitedLocal((prev) => ({ ...prev, [userId]: true }));

  const freeInvite = useMutation({
    mutationFn: (userId: string) => api.post(`/teams/${teamId}/invites`, { userId }),
    onSuccess: (_data, userId) => {
      markInvited(userId);
      toast.success("邀请已发出，等对方在收件箱接受");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const mercInvite = useMutation({
    mutationFn: (userId: string) => api.post(`/teams/${teamId}/mercenaries`, { userId }),
    onSuccess: (_data, userId) => {
      markInvited(userId);
      toast.success("佣兵邀请已发出，等对方接受");
      void queryClient.invalidateQueries({ queryKey: ["team-invite-merc", teamId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const pendingFree = freeInvite.isPending ? freeInvite.variables : "";
  const pendingMerc = mercInvite.isPending ? mercInvite.variables : "";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="邀请入队"
      description="搜自由人直接邀，或切到雇佣兵页签挑可接雇佣兵的选手。"
      className="max-w-2xl"
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Button variant={tab === "free" ? "primary" : "secondary"} size="sm" onClick={() => setTab("free")}>
            自由选手
          </Button>
          <Button variant={tab === "merc" ? "primary" : "secondary"} size="sm" onClick={() => setTab("merc")}>
            雇佣兵
          </Button>
          <div className="relative ml-auto w-full max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜昵称 / 用户名 / EA ID"
              className="pl-9"
            />
          </div>
        </div>

        <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
          {tab === "free" ? (
            poolQuery.isError ? (
              <p className="px-1 py-6 text-sm text-muted">{(poolQuery.error as Error).message}</p>
            ) : freePlayers.length === 0 ? (
              <p className="px-1 py-6 text-sm text-muted">
                {term ? "没有匹配的自由选手，换个关键词试试。" : "市场里还没有自由身选手。"}
              </p>
            ) : (
              freePlayers.map((row) => {
                const invited = invitedLocal[row.userId];
                return (
                  <div key={row.userId} className="flex items-center gap-3 rounded-lg border border-line/70 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">{displayName(row)}</p>
                      <p className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                        @{row.username}
                        {row.eaId ? ` · EA ${row.eaId}` : ""}
                        {row.rankTierLabel ? ` · ${row.rankTierLabel}` : ""}
                        {row.eloRating ? ` · ELO ${Math.round(row.eloRating)}` : ""}
                      </p>
                    </div>
                    {invited ? (
                      <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">已邀请 · 等回复</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={pendingFree === row.userId}
                        onClick={() => freeInvite.mutate(row.userId)}
                      >
                        <UserRoundPlus className="h-3.5 w-3.5 text-ion" />
                        邀请入队
                      </Button>
                    )}
                  </div>
                );
              })
            )
          ) : mercQuery.isError ? (
            <p className="px-1 py-6 text-sm text-muted">{(mercQuery.error as Error).message}</p>
          ) : mercs.length === 0 ? (
            <p className="px-1 py-6 text-sm text-muted">
              {term ? "没有匹配的雇佣兵候选人。" : "还没有人打开「可接雇佣兵」。"}
            </p>
          ) : (
            mercs.map((row) => {
              const invited = row.invited || invitedLocal[row.userId];
              return (
                <div key={row.userId} className="flex items-center gap-3 rounded-lg border border-line/70 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{displayName(row)}</p>
                    <p className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                      @{row.username}
                      {row.rankTier ? ` · ${row.rankTier}` : ""}
                      {row.eloRating ? ` · ELO ${Math.round(row.eloRating)}` : ""}
                      {" · "}
                      {row.teams}/3 支战队
                    </p>
                  </div>
                  {invited ? (
                    <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">已邀请 · 等回复</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pendingMerc === row.userId}
                      onClick={() => mercInvite.mutate(row.userId)}
                    >
                      <UserRoundPlus className="h-3.5 w-3.5 text-ion" />
                      邀佣兵
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <p className="text-xs leading-relaxed text-muted">
          自由选手走直邀（不吃开关），对方在通知与收件箱接受即入队；雇佣兵要对方档案里开着「可接雇佣兵」，一人最多 3 支战队。
        </p>
      </div>
    </Dialog>
  );
}
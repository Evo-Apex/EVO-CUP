/**
 * 邀请弹窗（波 P6.2 + 波 P10 合并队列）：挂 AppShell，跟公告弹窗同一套打法——
 * 进站只要有「待回应」的邀请就弹一次；关掉按 invite id 记进
 * localStorage 不再骚扰，右下角留一枚浮动胶囊做找回入口。
 *
 * 波 P10 起队列有两种来源：
 *   - team invite：队员入队邀请（P6.2 原有），回应走 /invites/:id/accept|decline；
 *   - tournament invite：主办邀请我的战队参赛（P10 新增），回应走
 *     /me/tournament-invites/:id/accept|decline，接受即自动报名。
 * 两种邀请共用同一套 dismiss / 排队 / 胶囊逻辑，按 id 去重排队。
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Handshake, Loader2, MailOpen, Trophy } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { api, qk } from "@/lib/api";
import { fromNow } from "@/lib/format";
import type { InviteView, TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const DISMISS_KEY = "apexnexus:invite-dismissed";

/** 队邀回显（P10）：主办邀请我的战队。 */
interface TournamentInviteView {
  id: string;
  tournamentId: string;
  teamId: string;
  status: string;
  createdAt: string;
  tournament?: { id: string; title: string; mode: string; startsAt: string } | null;
  team?: { id: string; name: string; tag?: string } | null;
}

/** 队列里的一格：两种来源按 id 排队。 */
interface QueueItem {
  id: string;
  kind: "team" | "tournament";
  createdAt: string;
  team?: InviteView["team"];
  invite?: TournamentInviteView;
}

function readDismissed(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export function InvitePopup() {
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed());
  // 胶囊手动点开的邀请 id：有值时弹窗无视 dismissed 集合显示这一条。
  const [reopened, setReopened] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["me", "invites"],
    queryFn: () => api.get<{ items: InviteView[] }>("/me/invites"),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  const { data: tournamentData } = useQuery({
    queryKey: ["me", "tournament-invites"],
    queryFn: () => api.get<{ items: TournamentInviteView[] }>("/me/tournament-invites"),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  const pending = useMemo<QueueItem[]>(() => {
    const teamItems: QueueItem[] = (data?.items ?? []).map((item) => ({
      id: item.id,
      kind: "team",
      createdAt: item.createdAt,
      team: item.team,
    }));
    const tournamentItems: QueueItem[] = (tournamentData?.items ?? []).map((item) => ({
      id: item.id,
      kind: "tournament",
      createdAt: item.createdAt,
      invite: item,
    }));
    // 新的排前面：邀请是决定，越新鲜越该先看到。
    return [...teamItems, ...tournamentItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [data, tournamentData]);

  const current = useMemo(() => {
    if (reopened) return pending.find((item) => item.id === reopened) ?? null;
    return pending.find((item) => !dismissed.includes(item.id)) ?? null;
  }, [pending, dismissed, reopened]);

  const respond = useMutation({
    mutationFn: (vars: { item: QueueItem; accept: boolean }) =>
      vars.item.kind === "team"
        ? api.post<TeamView>(`/invites/${vars.item.id}/${vars.accept ? "accept" : "decline"}`)
        : api.post<unknown>(
            `/me/tournament-invites/${vars.item.id}/${vars.accept ? "accept" : "decline"}`,
          ),
    onSuccess: (_data, vars) => {
      if (vars.item.kind === "team") {
        toast.success(vars.accept ? "已加入战队，欢迎入队！" : "已拒绝这条邀请");
        void queryClient.invalidateQueries({ queryKey: ["me", "invites"] });
        void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      } else {
        toast.success(vars.accept ? "战队已报名，主办会看到名单" : "已拒绝这条赛事邀请");
        void queryClient.invalidateQueries({ queryKey: ["me", "tournament-invites"] });
        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      }
    },
    onError: (error) => toast.error((error as Error).message || "操作失败"),
  });

  if (!user || pending.length === 0) return null;

  const dismiss = (inviteId: string) => {
    const next = dismissed.includes(inviteId) ? dismissed : [...dismissed, inviteId];
    setDismissed(next);
    try {
      window.localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式写不进：弹窗下次还会弹，可接受。
    }
  };

  const closeCurrent = () => {
    if (!current) return;
    if (reopened === current.id) setReopened(null);
    else dismiss(current.id);
  };

  const team = current?.team;
  const tournament = current?.invite?.tournament;
  return (
    <>
      {current && current.kind === "team" && team ? (
        <Dialog
          open
          onOpenChange={(next) => {
            if (next) return;
            closeCurrent();
          }}
          title={`${team.name} 邀请你加入`}
          description={`${fromNow(current.createdAt)} 发出 · 等你回应`}
          className="max-w-md"
        >
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <TeamLogo src={team.logoUrl} name={team.name} size="lg" className="h-16 w-16 text-lg" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{team.tag}</Badge>
                  <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                    team invite
                  </span>
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-ink">
                  队长想让你进阵容。接受后立即入队，队长会收到入队提醒；
                  想先看战队档案就关掉弹窗，右下角的胶囊随时找回。
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Button
                className="flex-1"
                disabled={respond.isPending}
                onClick={() => respond.mutate({ item: current, accept: true })}
              >
                {respond.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Handshake className="h-4 w-4" />
                )}
                接受邀请
              </Button>
              <Button
                variant="secondary"
                disabled={respond.isPending}
                onClick={() => respond.mutate({ item: current, accept: false })}
              >
                拒绝
              </Button>
            </div>
            <p className="text-center font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
              {pending.length} 条待回应邀请
            </p>
          </div>
        </Dialog>
      ) : null}
      {current && current.kind === "tournament" && tournament ? (
        <Dialog
          open
          onOpenChange={(next) => {
            if (next) return;
            closeCurrent();
          }}
          title="赛事邀请：你的战队被点名了"
          description={`${fromNow(current.createdAt)} 发出 · 等队长回应`}
          className="max-w-md"
        >
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <span className="flex h-16 w-16 shrink-0 items-center justify-center border border-ember/50 bg-ember/10">
                <Trophy className="h-7 w-7 text-ember" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{tournament.mode === "arena" ? "竞技场" : tournament.mode === "casual" ? "娱乐赛" : "大逃杀"}</Badge>
                  <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                    tournament invite
                  </span>
                </div>
                <p className="mt-1.5 truncate text-sm font-semibold text-ink">「{tournament.title}」</p>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">
                  主办邀请你的战队参赛。接受后战队直接报名进名单；
                  拒绝只留痕。关掉弹窗右下角的胶囊随时找回。
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Button
                className="flex-1"
                disabled={respond.isPending}
                onClick={() => respond.mutate({ item: current, accept: true })}
              >
                {respond.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Handshake className="h-4 w-4" />
                )}
                接受并报名
              </Button>
              <Button
                variant="secondary"
                disabled={respond.isPending}
                onClick={() => respond.mutate({ item: current, accept: false })}
              >
                拒绝
              </Button>
            </div>
            <p className="text-center font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
              {pending.length} 条待回应邀请
            </p>
          </div>
        </Dialog>
      ) : null}
      {pending.length > 0 && !current ? (
        <button
          type="button"
          onClick={() => setReopened(pending[0].id)}
          className="fixed bottom-20 right-6 z-50 flex items-center gap-2.5 border border-ember/50 bg-void/90 px-4 py-2.5 text-[13px] text-ink shadow-[0_0_24px_rgba(240,90,40,0.25)] backdrop-blur transition-colors hover:border-ember"
        >
          <MailOpen className="h-4 w-4 text-ember" />
          <span>{pending.length} 条邀请待回应</span>
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ember">查看</span>
        </button>
      ) : null}
    </>
  );
}
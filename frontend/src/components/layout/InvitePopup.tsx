/**
 * 战队邀请弹窗（波 P6.2）：挂 AppShell，跟公告弹窗同一套打法——
 * 进站只要有「待回应」的战队邀请就弹一次；关掉按 invite id 记进
 * localStorage 不再骚扰，右下角留一枚浮动胶囊做找回入口。
 *
 * 为什么是弹窗不是顶部横幅：邀请是一个**决定**，不是背景信息——
 * 横幅在队头会被眼睛滑过去，弹窗强制在「接受 / 拒绝」里选一个；
 * 关掉之后胶囊还在，想反悔随时点回来，不占队页版式。
 * 多条邀请排队：关一条弹下一条，全关完只剩胶囊。
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Handshake, Loader2, MailOpen } from "lucide-react";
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

  const pending = useMemo(() => data?.items ?? [], [data]);
  const current = useMemo(() => {
    if (reopened) return pending.find((item) => item.id === reopened) ?? null;
    return pending.find((item) => !dismissed.includes(item.id)) ?? null;
  }, [pending, dismissed, reopened]);

  const respond = useMutation({
    mutationFn: (vars: { inviteId: string; accept: boolean }) =>
      api.post<TeamView>(`/invites/${vars.inviteId}/${vars.accept ? "accept" : "decline"}`),
    onSuccess: (_data, vars) => {
      toast.success(vars.accept ? "已加入战队，欢迎入队！" : "已拒绝这条邀请");
      void queryClient.invalidateQueries({ queryKey: ["me", "invites"] });
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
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

  const team = current?.team;
  return (
    <>
      {current && team ? (
        <Dialog
          open
          onOpenChange={(next) => {
            if (next) return;
            if (reopened === current.id) setReopened(null);
            else dismiss(current.id);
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
                onClick={() => respond.mutate({ inviteId: current.id, accept: true })}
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
                onClick={() => respond.mutate({ inviteId: current.id, accept: false })}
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
          <span>{pending.length} 条战队邀请待回应</span>
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ember">查看</span>
        </button>
      ) : null}
    </>
  );
}
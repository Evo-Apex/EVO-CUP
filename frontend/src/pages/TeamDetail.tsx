import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Crown,
  Loader2,
  LogOut,
  ShieldAlert,
  Swords,
  Ticket,
  Trash2,
  UserRoundMinus,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";

import { EmptyState, PageHeader, Stat, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/misc";
import {
  InviteCodeChip,
  MemberAvatar,
  PositionBadge,
  RankTag,
  RoleBadge,
  TeamSlotGrid,
} from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { formatFullDateTime, fromNow } from "@/lib/format";
import type { TeamMemberView, TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

type MemberRole = "captain" | "member" | "sub";

interface PendingAction {
  title: string;
  description: string;
  confirmLabel: string;
  run: () => void;
}

export default function TeamDetail() {
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PendingAction | null>(null);

  const teamKey = useMemo(() => [...qk.myTeams(), "team", id ?? ""], [id]);

  const teamQuery = useQuery({
    queryKey: teamKey,
    queryFn: () => api.get<TeamView>(`/teams/${id}`),
    enabled: Boolean(id),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
    void queryClient.invalidateQueries({ queryKey: teamKey });
  };

  const roleMutation = useMutation({
    mutationFn: (vars: { userId: string; role: MemberRole }) =>
      api.patch<unknown>(`/teams/${id}/members/${vars.userId}`, { role: vars.role }),
    onSuccess: (_data, vars) => {
      refresh();
      if (vars.role === "captain") {
        toast.success("队长已转让，你已成为普通成员");
      } else if (vars.role === "sub") {
        toast.success("已调整到替补席位");
      } else {
        toast.success("已调整到主力席位");
      }
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const removeMutation = useMutation({
    mutationFn: (vars: { userId: string; self: boolean }) =>
      api.del<unknown>(`/teams/${id}/members/${vars.userId}`),
    onSuccess: (_data, vars) => {
      refresh();
      toast.success(vars.self ? "已退出战队" : "成员已移出战队");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const team = teamQuery.data;
  const isCaptain = Boolean(user && team && team.captainId === user.id);
  const isMember = Boolean(user && team && team.members.some((item) => item.userId === user.id));

  const starters = team ? team.members.filter((member) => member.role !== "sub") : [];
  const subs = team ? team.members.filter((member) => member.role === "sub") : [];
  const totalRp = team ? team.members.reduce((sum, member) => sum + (member.rankRp || 0), 0) : 0;

  const askChangeRole = (member: TeamMemberView, role: MemberRole) => {
    if (role === "captain") {
      setPending({
        title: "转让队长",
        description: `转让后你将变为普通主力成员，${member.username} 会获得邀请码与成员管理权限，此操作不可撤销。`,
        confirmLabel: "确认转让",
        run: () => roleMutation.mutate({ userId: member.userId, role }),
      });
      return;
    }
    roleMutation.mutate({ userId: member.userId, role });
  };

  const askRemove = (member: TeamMemberView, self: boolean) => {
    setPending({
      title: self ? "退出战队" : "移除成员",
      description: self
        ? `退出后你将被移出 ${team?.name ?? "该战队"}，如需归队需要队长重新发放邀请码。`
        : `移除后 ${member.username} 需要重新使用邀请码才能回到战队。`,
      confirmLabel: self ? "确认退出" : "确认移除",
      run: () => removeMutation.mutate({ userId: member.userId, self }),
    });
  };

  if (teamQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-40 w-full" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (teamQuery.isError || !team) {
    return (
      <EmptyState
        title="战队信息读取失败"
        description={
          teamQuery.isError
            ? (teamQuery.error as Error).message
            : "该战队可能已经解散，或链接已失效。"
        }
        icon={<ShieldAlert className="h-6 w-6" />}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link to="/teams">
              <Button variant="secondary">
                <ArrowLeft className="h-4 w-4" />
                返回战队列表
              </Button>
            </Link>
            <Button variant="ghost" onClick={() => void teamQuery.refetch()}>
              重新加载
            </Button>
          </div>
        }
      />
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="squad dossier"
        title="战队档案"
        description="阵容编制、席位可视化与成员权限管理。"
        actions={
          <Link to="/teams">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              全部战队
            </Button>
          </Link>
        }
      />

      <Card className="scanline relative overflow-hidden p-6 sm:p-8">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <TeamLogo
              src={team.logoUrl}
              name={team.name}
              size="lg"
              className="h-24 w-24 text-2xl sm:h-28 sm:w-28 sm:text-3xl"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="ember">{team.tag}</Badge>
                <Badge tone="muted">{team.memberCount}/4 人</Badge>
                {starters.length >= 3 ? (
                  <Badge tone="success">具备报名资格</Badge>
                ) : (
                  <Badge tone="flare">主力还差 {3 - starters.length} 人</Badge>
                )}
              </div>
              <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-[0.04em] text-white sm:text-4xl">
                {team.name}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                {team.description ? team.description : "队长还没有填写战术简介。"}
              </p>
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
                建立于 {formatFullDateTime(team.createdAt)}
              </p>
            </div>
          </div>

          <div className="flex flex-col items-start gap-3 lg:items-end">
            {isCaptain && team.inviteCode ? (
              <InviteCodeChip code={team.inviteCode} />
            ) : (
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted/70">
                {isCaptain ? "邀请码生成中" : "邀请码仅队长可见"}
              </span>
            )}
            <div className="flex flex-wrap gap-2">
              {isMember && !isCaptain ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!user) return;
                    const selfMember = team.members.find((member) => member.userId === user.id);
                    if (selfMember) askRemove(selfMember, true);
                  }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出战队
                </Button>
              ) : null}
              <Link to="/tournaments">
                <Button size="sm">
                  <Swords className="h-3.5 w-3.5" />
                  报名赛事
                </Button>
              </Link>
            </div>
          </div>
        </div>

        <div className="relative mt-6 grid gap-4 border-t border-line/70 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="阵容规模" value={team.memberCount} suffix="/ 4" accent="ember" />
          <Stat label="主力席位" value={starters.length} suffix="/ 3" />
          <Stat label="替补席位" value={subs.length} suffix="/ 1" accent="flare" />
          <Stat label="队伍总 RP" value={totalRp} accent="ion" />
        </div>
      </Card>

      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] tracking-[0.3em] text-ember/80">02 / SLOTS</span>
              <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
            </div>
            <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-white">
              席位编制
            </h2>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            3 主力 + 1 替补
          </span>
        </div>
        <TeamSlotGrid members={team.members} />
      </section>

      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] tracking-[0.3em] text-ember/80">03 / MEMBERS</span>
              <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
            </div>
            <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-white">
              成员名单
            </h2>
          </div>
          {isCaptain ? (
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
              队长可调整角色与移除成员
            </span>
          ) : null}
        </div>

        {team.members.length === 0 ? (
          <EmptyState
            title="阵容还是空的"
            description="把邀请码发给队友，让他们输入后直接入队。"
            icon={<Ticket className="h-6 w-6" />}
          />
        ) : (
          <Card className="divide-y divide-line/60 p-0">
            {team.members.map((member) => {
              const isTeamCaptain = member.userId === team.captainId;
              const isSelf = user ? user.id === member.userId : false;
              return (
                <div
                  key={member.userId}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <MemberAvatar
                      name={member.username}
                      avatarUrl={member.avatarUrl}
                      className="h-11 w-11 text-sm"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-display text-base font-semibold tracking-[0.06em] text-white">
                          {member.username}
                        </span>
                        <RoleBadge role={member.role} />
                        {isTeamCaptain ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-ember">
                            <Crown className="h-3 w-3" />
                            掌队
                          </span>
                        ) : null}
                        {isSelf ? (
                          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                            本人
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-mono text-[11px] text-muted">
                          EA ID：{member.eaId.length > 0 ? member.eaId : "未填写"}
                        </span>
                        <RankTag tier={member.rankTier} rp={member.rankRp} className="text-[11px]" />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {member.preferredRoles && member.preferredRoles.length > 0 ? (
                          member.preferredRoles.map((role) => (
                            <PositionBadge key={role} role={role} />
                          ))
                        ) : (
                          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60">
                            未填写定位
                          </span>
                        )}
                        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60">
                          入队 {fromNow(member.joinedAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {isCaptain && !isTeamCaptain ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant={member.role === "member" ? "primary" : "outline"}
                        disabled={roleMutation.isPending}
                        onClick={() => askChangeRole(member, "member")}
                      >
                        主力
                      </Button>
                      <Button
                        size="sm"
                        variant={member.role === "sub" ? "primary" : "outline"}
                        disabled={roleMutation.isPending}
                        onClick={() => askChangeRole(member, "sub")}
                      >
                        替补
                      </Button>
                      <Button
                        size="sm"
                        variant="ion"
                        disabled={roleMutation.isPending}
                        onClick={() => askChangeRole(member, "captain")}
                      >
                        <Crown className="h-3.5 w-3.5" />
                        转让
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`移除 ${member.username}`}
                        disabled={removeMutation.isPending}
                        onClick={() => askRemove(member, false)}
                      >
                        <UserRoundMinus className="h-4 w-4 text-ember" />
                      </Button>
                    </div>
                  ) : null}

                  {!isCaptain && isSelf ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={removeMutation.isPending}
                      onClick={() => askRemove(member, true)}
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      退出战队
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </Card>
        )}
      </section>

      {!isMember && user ? (
        <div className="flex flex-wrap items-center gap-2 border border-line/80 bg-white/[0.03] px-4 py-3">
          <ShieldAlert className="h-4 w-4 text-flare" />
          <span className="text-xs text-muted">
            你当前不是这支战队的成员，只能查看公开信息。想加入请向队长索取邀请码。
          </span>
        </div>
      ) : null}

      <Card className="flex flex-col items-start justify-between gap-4 border-ember/30 bg-ember/[0.06] p-6 sm:flex-row sm:items-center">
        <div>
          <h3 className="font-display text-xl font-bold uppercase tracking-[0.06em] text-white">
            阵容齐整？立刻进入赛道
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            {starters.length >= 3
              ? "已满 3 名主力，队长可直接在赛事页报名并锁定参赛名额。"
              : "补满 3 名主力后即可报名赛事，替补不占用主力名额。"}
          </p>
        </div>
        <Link to="/tournaments">
          <Button size="lg">
            <Swords className="h-4 w-4" />
            去赛事页报名
          </Button>
        </Link>
      </Card>

      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={pending?.title ?? "确认操作"}
        description={pending?.description}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPending(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={roleMutation.isPending || removeMutation.isPending}
              onClick={() => {
                const action = pending;
                setPending(null);
                action?.run();
              }}
            >
              {roleMutation.isPending || removeMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              {pending?.confirmLabel ?? "确认"}
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-muted">
          该操作会立即写入后端并刷新阵容数据，请再次确认目标成员无误。
        </p>
      </Dialog>
    </div>
  );
}

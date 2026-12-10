import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Inbox,
  Loader2,
  LogIn,
  Megaphone,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, SectionTitle, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { ShareMenu } from "@/components/share/ShareMenu";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { LftEditorDialog } from "@/features/team/dialogs";
import { MemberAvatar, POSITION_OPTIONS, PositionBadge, RankTag } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { fromNow, positionLabel } from "@/lib/format";
import type { InviteView, LFTView, Position, TeamView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

function RoleFilterButton({
  active,
  onClick,
  label,
  icon,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "clip-notch-sm flex items-center gap-1.5 border px-2.5 py-1.5 text-left font-display text-[13px] font-semibold uppercase tracking-[0.12em] transition-colors",
        active
          ? "border-ember bg-ember text-[color:var(--on-accent)]"
          : "border-line bg-white/[0.03] text-muted hover:border-line/80 hover:text-ink",
      )}
    >
      {icon ? <span aria-hidden>{icon}</span> : null}
      {label}
    </button>
  );
}

function LftCard({
  item,
  loggedIn,
  inviteEnabled,
  sent,
  inviting,
  onInvite,
}: {
  item: LFTView;
  loggedIn: boolean;
  inviteEnabled: boolean;
  sent: boolean;
  inviting: boolean;
  onInvite: () => void;
}) {
  return (
    <article className="mb-4 break-inside-avoid">
      <Card className="hud-frame group relative overflow-hidden p-4 transition-colors hover:border-ember/40">
        <div className="pointer-events-none absolute inset-0 hud-grid opacity-15" />
        <div className="relative flex items-start gap-3">
          <MemberAvatar name={item.username} avatarUrl={item.avatarUrl} className="h-11 w-11 text-sm" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-lg font-semibold uppercase tracking-[0.06em] text-ink">
              {item.username}
            </div>
            <div className="truncate font-mono text-[12px] text-muted">
              EA ID：{item.eaId.length > 0 ? item.eaId : "未填写"}
            </div>
            <div className="mt-1">
              <RankTag tier={item.rankTier} rp={null} />
            </div>
          </div>
          <Badge tone="flare">求组队</Badge>
        </div>

        <div className="relative mt-2.5 flex flex-wrap gap-1.5">
          {item.preferredRoles && item.preferredRoles.length > 0 ? (
            item.preferredRoles.map((role) => <PositionBadge key={role} role={role} />)
          ) : (
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">未填写常用定位</span>
          )}
        </div>

        <p className="relative mt-2.5 line-clamp-5 text-xs leading-relaxed text-ink/90">
          {item.note.length > 0 ? item.note : "这位玩家还没有填写求组队说明。"}
        </p>

        <div className="relative mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-2.5">
          <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
            {fromNow(item.createdAt)}发布
          </span>
          {!loggedIn ? (
            <Link to="/login">
              <Button size="sm" variant="outline">
                <LogIn className="h-3.5 w-3.5" />
                登录后邀请
              </Button>
            </Link>
          ) : sent ? (
            <Badge tone="success">已发送</Badge>
          ) : inviteEnabled ? (
            <Button size="sm" variant="ion" disabled={inviting} onClick={onInvite}>
              {inviting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              邀请入队
            </Button>
          ) : (
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">队长可发邀请</span>
          )}
        </div>
      </Card>
    </article>
  );
}

export default function Lft() {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [role, setRole] = useState<"all" | Position>("all");
  const [tierInput, setTierInput] = useState("");
  const [tier, setTier] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [localSent, setLocalSent] = useState<string[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => setTier(tierInput.trim()), 400);
    return () => window.clearTimeout(timer);
  }, [tierInput]);

  const listQuery = useQuery({
    queryKey: qk.lft(role === "all" ? undefined : role, tier.length > 0 ? tier : undefined),
    queryFn: () => {
      const params = new URLSearchParams();
      if (role !== "all") params.set("role", role);
      if (tier.length > 0) params.set("tier", tier);
      const query = params.toString();
      return api.get<{ items: LFTView[] }>(query.length > 0 ? `/lft?${query}` : "/lft");
    },
  });

  const myLftQuery = useQuery({
    queryKey: qk.myLft(),
    queryFn: () => api.get<LFTView | null>("/me/lft"),
    enabled: Boolean(token),
  });

  const myTeamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const invitesQuery = useQuery({
    queryKey: qk.invites(),
    queryFn: () => api.get<{ items: InviteView[] }>("/me/invites"),
    enabled: Boolean(token),
  });

  const myTeams = myTeamsQuery.data?.items ?? [];
  const invites = invitesQuery.data?.items ?? [];

  const captainTeams = useMemo(
    () => myTeams.filter((team) => team.captainId === user?.id),
    [myTeams, user?.id],
  );

  const myTeamIds = useMemo(() => new Set(myTeams.map((team) => team.id)), [myTeams]);

  const activeTeamId = useMemo(() => {
    if (selectedTeamId.length > 0 && captainTeams.some((team) => team.id === selectedTeamId)) {
      return selectedTeamId;
    }
    return captainTeams[0]?.id ?? "";
  }, [captainTeams, selectedTeamId]);

  const sentUserIds = useMemo(() => {
    const ids = new Set<string>(localSent);
    for (const invite of invites) {
      if (invite.status !== "pending") continue;
      if (invite.team && invite.user && myTeamIds.has(invite.team.id)) {
        ids.add(invite.user.id);
      }
    }
    return ids;
  }, [invites, localSent, myTeamIds]);

  const receivedInvites = useMemo(
    () =>
      invites.filter(
        (invite) => invite.status === "pending" && invite.team !== null && !myTeamIds.has(invite.team.id),
      ),
    [invites, myTeamIds],
  );

  const inviteMutation = useMutation({
    mutationFn: (vars: { teamId: string; userId: string }) => api.post<InviteView>("/lft/invites", vars),
    onSuccess: (_data, vars) => {
      setLocalSent((prev) => (prev.includes(vars.userId) ? prev : [...prev, vars.userId]));
      void queryClient.invalidateQueries({ queryKey: qk.invites() });
      toast.success("邀请已发出，等待对方确认");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const acceptMutation = useMutation({
    mutationFn: (inviteId: string) => api.post<TeamView>(`/invites/${inviteId}/accept`),
    onSuccess: (team) => {
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      void queryClient.invalidateQueries({ queryKey: qk.invites() });
      toast.success(`已加入 ${team.name}`);
      navigate(`/teams/${team.id}`);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const declineMutation = useMutation({
    mutationFn: (inviteId: string) => api.post<unknown>(`/invites/${inviteId}/decline`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.invites() });
      toast.success("已拒绝该邀请");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const closeLftMutation = useMutation({
    mutationFn: () => api.del<unknown>("/me/lft"),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.myLft() });
      void queryClient.invalidateQueries({ queryKey: ["lft"] });
      toast.success("已关闭求组队招募");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const myLft = myLftQuery.data ?? null;
  const list = listQuery.data?.items ?? [];
  const inviteEnabled = Boolean(token) && captainTeams.length > 0 && activeTeamId.length > 0;
  const busy = acceptMutation.isPending || declineMutation.isPending;

  return (
    <div className="space-y-8">
      {/* 页头 */}
      <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <img
          src="/assets/covers/rookie-ladder.webp"
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-20"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/40" />
        <Aurora className="absolute inset-0" intensity={0.45} />
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative px-4 pb-8 pt-8 sm:px-6 sm:pb-10 sm:pt-10 lg:px-10">
          <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0 lg:max-w-2xl">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.32em] text-ember">
                <span className="h-px w-8 bg-ember" />
                FREE AGENT BOARD · 自由人市场
              </div>
              <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl xl:text-6xl">
                <GradientText>自由人市场</GradientText>
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
                没有队伍的玩家在这里挂牌：定位、段位与说明一目了然，队长可直接发出入队邀请。左侧筛选，右侧实时出人。
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2">
                {token ? (
                  <>
                    <Button size="lg" onClick={() => setEditorOpen(true)}>
                      <Plus className="h-4 w-4" />
                      {myLft ? "编辑挂牌" : "发布挂牌"}
                    </Button>
                    <Link to="/teams">
                      <Button size="lg" variant="secondary">
                        <Users className="h-4 w-4" />
                        我的战队
                      </Button>
                    </Link>
                    <ShareMenu title="ApexNexus 自由人市场" text="缺人的队长看过来：这里有正在找队的自由人" />
                  </>
                ) : (
                  <Link to="/login">
                    <Button size="lg">
                      <LogIn className="h-4 w-4" />
                      登录后挂牌
                    </Button>
                  </Link>
                )}
              </div>
            </div>

            <div className="grid w-full grid-cols-3 gap-px border border-line/60 bg-line/40 lg:max-w-md">
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">当前命中</div>
                <CountUp
                  to={list.length}
                  className="mt-1 block font-display text-3xl font-bold leading-none text-ink tabular-nums"
                />
              </div>
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">待处理邀请</div>
                <CountUp
                  to={receivedInvites.length}
                  className="mt-1 block font-display text-3xl font-bold leading-none text-flare tabular-nums"
                />
              </div>
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">可发邀请队</div>
                <CountUp
                  to={captainTeams.length}
                  className="mt-1 block font-display text-3xl font-bold leading-none text-ion tabular-nums"
                />
              </div>
            </div>
          </div>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* 左侧筛选栏 */}
        <aside className="space-y-4 lg:col-span-3 lg:sticky lg:top-20 lg:self-start">
          <Card className="p-4">
            <div className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-ember" />
              <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">筛选条件</span>
            </div>

            <div className="mt-3">
              <div className="mb-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted/80">常用定位</div>
              <div className="grid grid-cols-2 gap-1.5">
                <RoleFilterButton active={role === "all"} onClick={() => setRole("all")} label="全部" icon="◇" />
                {POSITION_OPTIONS.map((option) => (
                  <RoleFilterButton
                    key={option.value}
                    active={role === option.value}
                    onClick={() => setRole(option.value)}
                    label={positionLabel(option.value)}
                    icon={option.icon}
                  />
                ))}
              </div>
            </div>

            <div className="mt-3">
              <Label htmlFor="lft-tier-filter">段位筛选</Label>
              <Input
                id="lft-tier-filter"
                value={tierInput}
                onChange={(event) => setTierInput(event.target.value)}
                placeholder="例如 大师"
                maxLength={16}
                className="h-9"
              />
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-line/70 pt-3">
              <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                命中 {list.length} 人
              </span>
              <button
                type="button"
                className="font-mono text-[13px] uppercase tracking-[0.18em] text-muted transition-colors hover:text-ember"
                onClick={() => {
                  setRole("all");
                  setTierInput("");
                }}
              >
                重置筛选
              </button>
            </div>
          </Card>

          {token && captainTeams.length > 0 ? (
            <Card className="border-ember/30 bg-ember/[0.05] p-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember">邀请身份</div>
              <Select
                value={activeTeamId}
                onChange={(event) => setSelectedTeamId(event.target.value)}
                className="mt-2 h-9"
                aria-label="选择发送邀请的战队"
              >
                {captainTeams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}（{team.tag}）
                  </option>
                ))}
              </Select>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                以该战队名义向右侧自由人发出邀请，对方在「收到的邀请」确认后自动入队。
              </p>
            </Card>
          ) : token ? (
            <Card className="p-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">邀请身份</div>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                你目前不是任何战队的队长，暂时无法发出邀请。建队并满 3 名主力后即可在这里招募。
              </p>
              <Link to="/teams" className="mt-3 block">
                <Button size="sm" variant="secondary" className="w-full">
                  去创建战队
                </Button>
              </Link>
            </Card>
          ) : (
            <Card className="p-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">只读浏览</div>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                登录后可发布挂牌、接收队长邀请；队长还能直接向自由人发出入队邀请。
              </p>
              <Link to="/login" className="mt-3 block">
                <Button size="sm" className="w-full">
                  <LogIn className="h-3.5 w-3.5" />
                  登录账号
                </Button>
              </Link>
            </Card>
          )}

          <SpotlightCard
            className="relative overflow-hidden border border-line/80 bg-panel/80"
            spotlightColor="rgba(255,46,67,0.16)"
          >
            <div className="relative p-4">
              <div className="flex items-center gap-2">
                <Megaphone className="h-3.5 w-3.5 text-ember" />
                <span className="font-display text-sm font-semibold uppercase tracking-[0.08em] text-ink">
                  还没挂牌？
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                写清定位、段位与在线时段，缺人的队长会主动找上门。
              </p>
              <Button size="sm" className="mt-3 w-full" onClick={() => (token ? setEditorOpen(true) : navigate("/login"))}>
                <Plus className="h-3.5 w-3.5" />
                {myLft ? "更新挂牌" : "发布挂牌"}
              </Button>
            </div>
          </SpotlightCard>
        </aside>

        {/* 右侧主区 */}
        <div className="space-y-5 lg:col-span-9">
          {token ? (
            <div className="grid gap-4 md:grid-cols-2">
              {/* 我的求组队 */}
              <Card className="flex flex-col p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="clip-notch-sm flex h-7 w-7 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                      <Megaphone className="h-3.5 w-3.5" />
                    </span>
                    <h2 className="font-display text-sm font-semibold uppercase tracking-[0.1em] text-ink">我的求组队</h2>
                  </div>
                  {myLft ? <Badge tone="success">已上架</Badge> : <Badge tone="muted">未挂牌</Badge>}
                </div>

                {myLftQuery.isLoading ? (
                  <div className="mt-3 space-y-2">
                    <Skeleton className="h-3 w-1/3" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : myLft ? (
                  <div className="mt-2.5 flex flex-1 flex-col">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RankTag tier={myLft.rankTier} rp={null} />
                      {myLft.preferredRoles && myLft.preferredRoles.length > 0 ? (
                        myLft.preferredRoles.map((preferred) => <PositionBadge key={preferred} role={preferred} />)
                      ) : (
                        <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">未填写定位</span>
                      )}
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-ink/90">{myLft.note}</p>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-2.5">
                      <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                        {fromNow(myLft.createdAt)}发布 ·{" "}
                        {myLft.status === "open" ? "招募中" : myLft.status === "closed" ? "已关闭" : "已上架"}
                      </span>
                      <div className="flex gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => setEditorOpen(true)}>
                          <Pencil className="h-3 w-3" />
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={closeLftMutation.isPending}
                          onClick={() => closeLftMutation.mutate()}
                        >
                          {closeLftMutation.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                          关闭
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 flex flex-1 flex-col items-start gap-2">
                    <p className="text-[13px] leading-relaxed text-muted">
                      你还没有发布求组队信息。挂牌后，缺人的队长会在自由人市场里直接看到你的定位、段位与说明。
                    </p>
                    <Button size="sm" className="mt-auto" onClick={() => setEditorOpen(true)}>
                      <Plus className="h-3.5 w-3.5" />
                      立即挂牌
                    </Button>
                  </div>
                )}
              </Card>

              {/* 收到的邀请 */}
              <Card className="flex flex-col p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="clip-notch-sm flex h-7 w-7 items-center justify-center border border-ion/40 bg-ion/10 text-ion">
                      <Inbox className="h-3.5 w-3.5" />
                    </span>
                    <h2 className="font-display text-sm font-semibold uppercase tracking-[0.1em] text-ink">收到的邀请</h2>
                  </div>
                  <Badge tone={receivedInvites.length > 0 ? "flare" : "muted"}>{receivedInvites.length} 条待处理</Badge>
                </div>

                {invitesQuery.isLoading ? (
                  <div className="mt-3 space-y-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : invitesQuery.isError ? (
                  <p className="mt-3 text-xs text-ember">{(invitesQuery.error as Error).message}</p>
                ) : receivedInvites.length === 0 ? (
                  <p className="mt-2.5 text-[13px] leading-relaxed text-muted">
                    暂无待处理邀请。保持挂牌状态，队长发出邀请后会出现在这里。
                  </p>
                ) : (
                  <ul className="mt-2.5 max-h-[132px] space-y-1.5 overflow-y-auto pr-1">
                    {receivedInvites.map((invite) => (
                      <li
                        key={invite.id}
                        className="clip-notch-sm flex items-center gap-2 border border-line/80 bg-void/50 px-2.5 py-2"
                      >
                        <TeamLogo src={invite.team?.logoUrl ?? null} name={invite.team?.name ?? "未知战队"} size="xs" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-display text-xs font-semibold uppercase tracking-[0.06em] text-ink">
                              {invite.team?.name ?? "未知战队"}
                            </span>
                            {invite.team ? <Badge tone="ember">{invite.team.tag}</Badge> : null}
                          </div>
                          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                            {fromNow(invite.createdAt)}发出
                          </span>
                        </div>
                        <div className="flex gap-1">
                          <Button size="sm" className="h-7 px-2 text-[13px]" disabled={busy} onClick={() => acceptMutation.mutate(invite.id)}>
                            接受
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-[13px]"
                            disabled={busy}
                            onClick={() => declineMutation.mutate(invite.id)}
                          >
                            拒绝
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          ) : (
            <Card className="flex flex-wrap items-center gap-3 border-line/80 bg-white/[0.03] p-4">
              <LogIn className="h-4 w-4 text-ember" />
              <p className="text-xs text-muted">
                当前为只读浏览模式。登录后可以发布求组队、接收队长邀请，队长还能直接发出入队邀请。
              </p>
              <Link to="/login" className="ml-auto">
                <Button size="sm" variant="secondary">
                  登录账号
                </Button>
              </Link>
            </Card>
          )}

          <section>
            <SectionTitle
              index="01 / AGENTS"
              title="自由人列表"
              hint={`当前筛选命中 ${list.length} 位玩家，按发布时间倒序展示。`}
              action={
                <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                  role={role === "all" ? "all" : role} · tier={tier.length > 0 ? tier : "any"}
                </span>
              }
            />

            {listQuery.isLoading ? (
              <div className="columns-1 gap-4 sm:columns-2 2xl:columns-3">
                <Skeleton className="mb-4 h-56 w-full break-inside-avoid" />
                <Skeleton className="mb-4 h-64 w-full break-inside-avoid" />
                <Skeleton className="mb-4 h-48 w-full break-inside-avoid" />
                <Skeleton className="mb-4 h-60 w-full break-inside-avoid" />
              </div>
            ) : listQuery.isError ? (
              <EmptyState
                title="自由人列表加载失败"
                description={(listQuery.error as Error).message}
                icon={<Users className="h-6 w-6" />}
                action={
                  <Button variant="secondary" onClick={() => void listQuery.refetch()}>
                    重新加载
                  </Button>
                }
              />
            ) : list.length === 0 ? (
              <EmptyState
                title="没有符合条件的自由人"
                description="换一个定位或清空段位筛选再看看，也可以自己挂牌让队长来找你。"
                icon={<Users className="h-6 w-6" />}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setRole("all");
                        setTierInput("");
                      }}
                    >
                      重置筛选
                    </Button>
                    {token ? <Button onClick={() => setEditorOpen(true)}>发布挂牌</Button> : null}
                  </div>
                }
              />
            ) : (
              <div className="columns-1 gap-4 sm:columns-2 2xl:columns-3">
                {list.map((item) => (
                  <LftCard
                    key={item.id}
                    item={item}
                    loggedIn={Boolean(token)}
                    inviteEnabled={inviteEnabled}
                    sent={sentUserIds.has(item.userId)}
                    inviting={inviteMutation.isPending && inviteMutation.variables?.userId === item.userId}
                    onInvite={() => {
                      if (!activeTeamId) {
                        toast.error("请先选择一支你担任队长的战队");
                        return;
                      }
                      inviteMutation.mutate({ teamId: activeTeamId, userId: item.userId });
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <LftEditorDialog open={editorOpen} onOpenChange={setEditorOpen} initial={myLft} />
    </div>
  );
}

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

import { EmptyState, PageHeader, SectionTitle, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { LftEditorDialog } from "@/features/team/dialogs";
import {
  MemberAvatar,
  POSITION_OPTIONS,
  PositionBadge,
  RankTag,
} from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { fromNow, positionLabel } from "@/lib/format";
import type { InviteView, LFTView, Position, TeamView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

function RoleFilterChip({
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
        "clip-notch-sm inline-flex items-center gap-1.5 border px-3 py-1.5 font-display text-xs font-semibold uppercase tracking-[0.14em] transition-colors",
        active
          ? "border-ember bg-ember text-white"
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
    <Card className="hud-frame flex h-full flex-col p-5">
      <div className="flex items-start gap-3">
        <MemberAvatar name={item.username} avatarUrl={item.avatarUrl} className="h-12 w-12 text-sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-lg font-semibold uppercase tracking-[0.06em] text-white">
            {item.username}
          </div>
          <div className="truncate font-mono text-[10px] text-muted">
            EA ID：{item.eaId.length > 0 ? item.eaId : "未填写"}
          </div>
          <div className="mt-1">
            <RankTag tier={item.rankTier} rp={null} />
          </div>
        </div>
        <Badge tone="flare">求组队</Badge>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {item.preferredRoles && item.preferredRoles.length > 0 ? (
          item.preferredRoles.map((role) => <PositionBadge key={role} role={role} />)
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60">
            未填写常用定位
          </span>
        )}
      </div>

      <p className="mt-3 line-clamp-4 flex-1 text-sm leading-relaxed text-ink/90">
        {item.note.length > 0 ? item.note : "这位玩家还没有填写求组队说明。"}
      </p>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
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
            {inviting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            邀请入队
          </Button>
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60">
            队长可发邀请
          </span>
        )}
      </div>
    </Card>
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
        (invite) =>
          invite.status === "pending" && invite.team !== null && !myTeamIds.has(invite.team.id),
      ),
    [invites, myTeamIds],
  );

  const inviteMutation = useMutation({
    mutationFn: (vars: { teamId: string; userId: string }) =>
      api.post<InviteView>("/lft/invites", vars),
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
      <PageHeader
        eyebrow="free agent board"
        title="自由人市场"
        description="没有队伍的玩家在这里挂牌：填写定位与段位，队长可直接发出入队邀请。"
        actions={
          token ? (
            <>
              <Link to="/teams">
                <Button variant="secondary" size="md">
                  <Users className="h-4 w-4" />
                  我的战队
                </Button>
              </Link>
              <Button onClick={() => setEditorOpen(true)}>
                <Plus className="h-4 w-4" />
                {myLft ? "编辑挂牌" : "发布挂牌"}
              </Button>
            </>
          ) : (
            <Link to="/login">
              <Button>
                <LogIn className="h-4 w-4" />
                登录后挂牌
              </Button>
            </Link>
          )
        }
      />

      <Card className="flex flex-col gap-4 p-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 text-ember" />
            <span className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
              按常用定位筛选
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <RoleFilterChip
              active={role === "all"}
              onClick={() => setRole("all")}
              label="全部"
              icon="◇"
            />
            {POSITION_OPTIONS.map((option) => (
              <RoleFilterChip
                key={option.value}
                active={role === option.value}
                onClick={() => setRole(option.value)}
                label={positionLabel(option.value)}
                icon={option.icon}
              />
            ))}
          </div>
        </div>

        <div className="w-full lg:w-56">
          <Label htmlFor="lft-tier-filter">段位筛选</Label>
          <Input
            id="lft-tier-filter"
            value={tierInput}
            onChange={(event) => setTierInput(event.target.value)}
            placeholder="例如 大师"
            maxLength={16}
          />
        </div>
      </Card>

      {token ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="flex flex-col p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="clip-notch-sm flex h-8 w-8 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                  <Megaphone className="h-4 w-4" />
                </span>
                <h2 className="font-display text-lg font-semibold uppercase tracking-[0.1em] text-white">
                  我的求组队
                </h2>
              </div>
              {myLft ? <Badge tone="success">已上架</Badge> : <Badge tone="muted">未挂牌</Badge>}
            </div>

            {myLftQuery.isLoading ? (
              <div className="mt-4 space-y-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ) : myLft ? (
              <div className="mt-4 flex flex-1 flex-col">
                <div className="flex flex-wrap items-center gap-2">
                  <RankTag tier={myLft.rankTier} rp={null} />
                  {myLft.preferredRoles && myLft.preferredRoles.length > 0 ? (
                    myLft.preferredRoles.map((preferred) => (
                      <PositionBadge key={preferred} role={preferred} />
                    ))
                  ) : (
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60">
                      未填写定位
                    </span>
                  )}
                </div>
                <p className="mt-3 flex-1 text-sm leading-relaxed text-ink/90">{myLft.note}</p>
                <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                  {fromNow(myLft.createdAt)}发布 ·{" "}
                  {myLft.status === "open"
                    ? "招募中"
                    : myLft.status === "closed"
                      ? "已关闭"
                      : "已上架"}
                </p>
                <div className="mt-3 flex flex-wrap gap-2 border-t border-line/70 pt-3">
                  <Button size="sm" variant="secondary" onClick={() => setEditorOpen(true)}>
                    <Pencil className="h-3.5 w-3.5" />
                    编辑资料
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={closeLftMutation.isPending}
                    onClick={() => closeLftMutation.mutate()}
                  >
                    {closeLftMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    关闭招募
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex flex-1 flex-col items-start gap-3">
                <p className="text-xs leading-relaxed text-muted">
                  你还没有发布求组队信息。挂上牌后，缺人的队长会在自由人市场里直接看到你的定位、段位与说明。
                </p>
                <Button size="sm" onClick={() => setEditorOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  立即挂牌
                </Button>
              </div>
            )}
          </Card>

          <Card className="flex flex-col p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="clip-notch-sm flex h-8 w-8 items-center justify-center border border-ion/40 bg-ion/10 text-ion">
                  <Inbox className="h-4 w-4" />
                </span>
                <h2 className="font-display text-lg font-semibold uppercase tracking-[0.1em] text-white">
                  收到的邀请
                </h2>
              </div>
              <Badge tone={receivedInvites.length > 0 ? "flare" : "muted"}>
                {receivedInvites.length} 条待处理
              </Badge>
            </div>

            {invitesQuery.isLoading ? (
              <div className="mt-4 space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : invitesQuery.isError ? (
              <p className="mt-4 text-xs text-ember">{(invitesQuery.error as Error).message}</p>
            ) : receivedInvites.length === 0 ? (
              <p className="mt-4 text-xs leading-relaxed text-muted">
                暂无待处理邀请。保持挂牌状态，队长发出邀请后会出现在这里。
              </p>
            ) : (
              <ul className="mt-4 space-y-2">
                {receivedInvites.map((invite) => (
                  <li
                    key={invite.id}
                    className="clip-notch-sm flex items-center gap-3 border border-line/80 bg-black/30 p-3"
                  >
                    <TeamLogo
                      src={invite.team?.logoUrl ?? null}
                      name={invite.team?.name ?? "未知战队"}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-display text-sm font-semibold uppercase tracking-[0.06em] text-white">
                          {invite.team?.name ?? "未知战队"}
                        </span>
                        {invite.team ? <Badge tone="ember">{invite.team.tag}</Badge> : null}
                      </div>
                      <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                        {fromNow(invite.createdAt)}发出
                      </span>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => acceptMutation.mutate(invite.id)}
                      >
                        接受
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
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

      {token && captainTeams.length > 0 ? (
        <Card className="flex flex-col gap-3 border-ember/30 bg-ember/[0.05] p-4 sm:flex-row sm:items-center">
          <span className="font-mono text-[10px] uppercase tracking-[0.24em] text-ember">
            邀请身份
          </span>
          <Select
            value={activeTeamId}
            onChange={(event) => setSelectedTeamId(event.target.value)}
            className="sm:max-w-xs"
            aria-label="选择发送邀请的战队"
          >
            {captainTeams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}（{team.tag}）
              </option>
            ))}
          </Select>
          <span className="text-xs leading-relaxed text-muted">
            以该战队名义向下方自由人发送邀请，对方在「收到的邀请」中确认后自动入队。
          </span>
        </Card>
      ) : null}

      <section>
        <SectionTitle
          index="01 / AGENTS"
          title="自由人列表"
          hint={`当前筛选命中 ${list.length} 位玩家，按发布时间倒序展示。`}
          action={
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
              role={role === "all" ? "all" : role} · tier={tier.length > 0 ? tier : "any"}
            </span>
          }
        />

        {listQuery.isLoading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-56 w-full" />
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
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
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

      <LftEditorDialog open={editorOpen} onOpenChange={setEditorOpen} initial={myLft} />
    </div>
  );
}

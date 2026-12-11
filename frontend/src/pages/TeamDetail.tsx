import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  Crown,
  IdCard,
  ListOrdered,
  Loader2,
  LogOut,
  MessagesSquare,
  Pencil,
  ShieldAlert,
  Swords,
  Ticket,
  Timer,
  Trash2,
  Trophy,
  UserRoundMinus,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, TeamLogo } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { ShareMenu } from "@/components/share/ShareMenu";
import { DetailErrorState } from "@/components/ux/DetailErrorState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { Progress, Skeleton } from "@/components/ui/misc";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import {
  InviteCodeChip,
  MemberAvatar,
  PositionBadge,
  RankTag,
  RoleBadge,
  TeamSlotGrid,
} from "@/features/team/shared";
import { ApiError, api, qk } from "@/lib/api";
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

const BRIEFS = [
  {
    title: "招募话术",
    text: "把邀请码、训练时段和常打地图一起发进群，比一句「缺人」有效得多。",
  },
  {
    title: "赛事须知",
    text: "满 3 名主力才具备报名资格；签到通常在开赛前 30 分钟开启，未签到会被候补顶替。",
  },
  {
    title: "替补轮换",
    text: "替补席位独立于主力编制，可在成员名单里随时切换主力 / 替补，不改变入队时间。",
  },
];

/* -------------------------------------------------------------------------- */
/* 编辑战队资料（仅队长）                                                       */
/* -------------------------------------------------------------------------- */

/** PATCH /teams/:id 的可写字段，只带真正改动的那几个。 */
interface TeamPatchPayload {
  name?: string;
  tag?: string;
  logoUrl?: string;
  description?: string;
}

/** 队名 / 简介长度按「字」算：中文与 emoji 都算一个字，跟运营数的数一致。 */
function countChars(value: string): number {
  return Array.from(value).length;
}

/** 与 POST /teams 的建队校验保持一致，避免建队能过、改名反而被拒。 */
const TEAM_NAME_MIN = 3;
const TEAM_NAME_MAX = 24;
const TEAM_TAG_RE = /^[A-Z0-9]{2,5}$/;
const TEAM_DESC_MAX = 280;

const PATCH_FIELD_LABELS: Record<keyof TeamPatchPayload, string> = {
  name: "队名",
  tag: "标签",
  logoUrl: "队徽",
  description: "简介",
};

/**
 * 队长编辑战队资料。
 *
 * 为什么写在页面文件里而不是 features/team/dialogs.tsx：
 * 这个弹窗只服务战队详情页，初值就是页面上那份 TeamView，
 * 放进公共 dialogs 还得为它另造一套查询参数，反而更难维护。
 *
 * 父组件只在打开时挂载它，所以表单初值直接吃 useState 初始化，
 * 不需要 useEffect 重置 —— 也顺带避免后台静默 refetch 把正在输入的内容冲掉。
 */
function EditTeamDialog({
  team,
  onSaved,
  onClose,
}: {
  team: TeamView;
  onSaved: (updated: TeamView) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(team.name);
  const [tag, setTag] = useState(team.tag);
  const [logoUrl, setLogoUrl] = useState(team.logoUrl ?? "");
  const [description, setDescription] = useState(team.description ?? "");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (payload: TeamPatchPayload) => api.patch<TeamView>(`/teams/${team.id}`, payload),
    onSuccess: (updated) => {
      toast.success("战队资料已更新");
      onSaved(updated);
      onClose();
    },
    onError: (cause) => {
      // 后端已经把原因说清楚了（队名被占 / 标签格式 / 无权限），原样展示，前端不另编一套文案
      const text = (cause as Error).message || "保存失败";
      setError(text);
      toast.error(text);
    },
  });

  /**
   * 只收集改动过的字段：
   * 空 PATCH 后端会当成无效请求拒掉；只发差异字段也免得覆盖别处刚改的内容。
   */
  const buildPatch = (): TeamPatchPayload => {
    const patch: TeamPatchPayload = {};
    const nextName = name.trim();
    const nextTag = tag.trim().toUpperCase();
    const nextLogo = logoUrl.trim();
    const nextDesc = description.trim();
    if (nextName !== team.name) patch.name = nextName;
    if (nextTag !== team.tag) patch.tag = nextTag;
    if (nextLogo !== (team.logoUrl ?? "")) patch.logoUrl = nextLogo;
    if (nextDesc !== (team.description ?? "")) patch.description = nextDesc;
    return patch;
  };

  const patch = buildPatch();
  const changedKeys = Object.keys(patch) as (keyof TeamPatchPayload)[];
  const changed = changedKeys.length > 0;
  const pending = mutation.isPending;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextName = name.trim();
    const nextTag = tag.trim().toUpperCase();
    if (countChars(nextName) < TEAM_NAME_MIN) {
      setError(`战队名称至少 ${TEAM_NAME_MIN} 个字符`);
      return;
    }
    if (countChars(nextName) > TEAM_NAME_MAX) {
      setError(`战队名称最多 ${TEAM_NAME_MAX} 个字符`);
      return;
    }
    if (!TEAM_TAG_RE.test(nextTag)) {
      setError("标签必须是 2-5 位大写字母或数字");
      return;
    }
    if (countChars(description.trim()) > TEAM_DESC_MAX) {
      setError(`简介最多 ${TEAM_DESC_MAX} 个字符`);
      return;
    }
    if (!changed) {
      setError("还没有任何改动");
      return;
    }
    setError(null);
    mutation.mutate(patch);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="编辑战队资料"
      description="只提交你改动过的字段；队名重复、标签格式不对都由后端返回具体原因。"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="edit-team-form" disabled={pending || !changed}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
            {pending ? "保存中" : "保存修改"}
          </Button>
        </>
      }
    >
      <form id="edit-team-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <Field>
          <Label htmlFor="edit-team-name">战队名称</Label>
          <Input
            id="edit-team-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={TEAM_NAME_MAX}
            placeholder="例如 Neon Wraiths"
            autoComplete="off"
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {countChars(name.trim())}/{TEAM_NAME_MAX} · 会同步到战队名录与赛事报名页
          </p>
        </Field>

        <Field>
          <Label htmlFor="edit-team-tag">战队标签（2-5 位大写）</Label>
          <Input
            id="edit-team-tag"
            value={tag}
            // 输入即转大写：标签在积分榜、对阵表里都按大写显示，先统一比事后报错友好
            onChange={(event) => setTag(event.target.value.toUpperCase())}
            maxLength={5}
            placeholder="NEO"
            autoComplete="off"
            className="font-mono uppercase tracking-[0.3em]"
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            仅限字母与数字，输入自动转大写
          </p>
        </Field>

        <Field>
          <ImageUpload
            kind="team-logo"
            label="队徽"
            value={logoUrl}
            onChange={setLogoUrl}
            disabled={pending}
            hint="建议 1:1 正方形，单张不超过 2MB；换图会立刻用新地址"
          />
        </Field>

        <Field>
          <Label htmlFor="edit-team-desc">战术简介</Label>
          <Textarea
            id="edit-team-desc"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={TEAM_DESC_MAX}
            placeholder="惯用打法、训练时段、招募要求……"
            className="min-h-28"
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {countChars(description.trim())}/{TEAM_DESC_MAX} · 留空则不显示简介
          </p>
        </Field>

        {error ? (
          <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{error}</span>
          </p>
        ) : null}

        <p className="border border-line/70 bg-panel-2/40 px-3 py-2 text-[12px] leading-relaxed text-muted">
          本次将提交：
          {changed ? changedKeys.map((key) => PATCH_FIELD_LABELS[key]).join(" · ") : "（还没有改动）"}
        </p>
      </form>
    </Dialog>
  );
}

export default function TeamDetail() {
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PendingAction | null>(null);
  // 编辑资料弹窗：只在打开时挂载，初值取当前 team，关掉即卸载（见 EditTeamDialog 注释）
  const [editing, setEditing] = useState(false);
  // 选手卡片弹窗状态：成员行点击后按 userId 拉取，列表里的公开字段作为兜底。
  const playerCard = usePlayerCardDialog();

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
  const captain = team ? team.members.find((member) => member.userId === team.captainId) ?? null : null;
  const qualified = starters.length >= 3;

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
        <Skeleton className="h-64 w-full" />
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
          <Skeleton className="h-80 w-full lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (teamQuery.isError || !team) {
    const notFound = teamQuery.error instanceof ApiError && teamQuery.error.status === 404;
    const errorTitle = notFound ? "战队不存在" : "战队信息读取失败";
    return (
      <>
        <Seo
          title={errorTitle}
          description="这支战队可能已经解散，或者链接里的 ID 不正确。去战队名录看看还在招募的队伍吧。"
          canonicalPath="/teams"
          noIndex
        />
        <DetailErrorState
          eyebrow={notFound ? "SQUAD / 404" : "SQUAD / LOAD FAILED"}
          title={errorTitle}
          description={
            notFound
              ? "这支战队可能已经解散，或者链接里的 ID 不正确。去战队名录看看还在招募的队伍吧。"
              : (teamQuery.error as Error | null)?.message || "该战队可能已经解散，或链接已失效。"
          }
          backTo="/teams"
          backLabel="返回战队列表"
          onRetry={() => void teamQuery.refetch()}
          retrying={teamQuery.isFetching}
          icon={<ShieldAlert className="h-6 w-6" />}
        />
      </>
    );
  }

  const selfMember = user ? team.members.find((member) => member.userId === user.id) ?? null : null;

  return (
    <div className="space-y-8">
      <Seo
        title={team.name}
        description={
          team.description ||
          `${team.name}（${team.tag}）· ApexNexus 战队档案：阵容 ${team.memberCount}/4 人，主力 ${starters.length}/3，替补 ${subs.length}/1。`
        }
        canonicalPath={`/teams/${team.id}`}
        type="profile"
      />
      {/* 队头大横幅 */}
      <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <img
          src="/assets/hero-arena.webp"
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-30 [[data-mode=light]_&]:opacity-18"
          loading="eager"
          decoding="async"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/88 to-void/45 [[data-mode=light]_&]:via-void/78 [[data-mode=light]_&]:to-void/25" />
        <div className="absolute inset-0 bg-gradient-to-t from-void via-transparent to-void/60 [[data-mode=light]_&]:to-void/45" />
        <Aurora className="absolute inset-0" intensity={0.35} />
        <div className="scanline absolute inset-0 opacity-60" />

        <div className="relative px-4 pb-7 pt-6 sm:px-6 sm:pb-8 sm:pt-8 lg:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              to="/teams"
              className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.22em] text-muted transition-colors hover:text-ember"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              全部战队
            </Link>
            <span className="font-mono text-[12px] uppercase tracking-[0.3em] text-muted/80">
              squad dossier · 战队档案 · {team.tag}
            </span>
          </div>

          <div className="mt-5 flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <TeamLogo
                src={team.logoUrl}
                name={team.name}
                size="lg"
                className="h-24 w-24 border-ember/40 text-2xl sm:h-28 sm:w-28 sm:text-3xl"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{team.tag}</Badge>
                  <Badge tone="muted">{team.memberCount}/4 人</Badge>
                  {qualified ? (
                    <Badge tone="success">具备报名资格</Badge>
                  ) : (
                    <Badge tone="flare">主力还差 {3 - starters.length} 人</Badge>
                  )}
                </div>
                <h1 className="mt-2 font-display text-4xl font-bold uppercase leading-none tracking-[0.04em] text-ink sm:text-5xl">
                  <GradientText>{team.name}</GradientText>
                </h1>
                <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-muted">
                  {team.description ? team.description : "队长还没有填写战术简介。"}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                  <span>队长 {captain ? captain.username : "待指定"}</span>
                  <span className="text-line">|</span>
                  <span>建立于 {formatFullDateTime(team.createdAt)}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col items-start gap-2.5 lg:items-end">
              {isCaptain && team.inviteCode ? (
                <InviteCodeChip code={team.inviteCode} />
              ) : (
                <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted/70">
                  {isCaptain ? "邀请码生成中" : "邀请码仅队长可见"}
                </span>
              )}
              <div className="flex flex-wrap gap-2">
                {isCaptain ? (
                  <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                    <Pencil className="h-3.5 w-3.5 text-ember" />
                    编辑战队
                  </Button>
                ) : null}
                {isMember ? (
                  <Link to={`/chat?room=team&roomId=${encodeURIComponent(team.id)}`}>
                    <Button variant="secondary" size="sm">
                      <MessagesSquare className="h-3.5 w-3.5 text-ember" />
                      战队频道
                    </Button>
                  </Link>
                ) : null}
                {isMember && !isCaptain && selfMember ? (
                  <Button variant="outline" size="sm" onClick={() => askRemove(selfMember, true)}>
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
                <ShareMenu title={`${team.name} · ${team.tag}`} text={`来看看 ${team.name} 的 ApexNexus 战队主页`} compact />
              </div>
            </div>
          </div>

          <div className="mt-6 grid gap-4 border-t border-line/60 pt-5 sm:grid-cols-3">
            <div className="flex items-baseline gap-2">
              <CountUp to={team.memberCount} className="font-display text-3xl font-bold leading-none text-ink tabular-nums" />
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">阵容 / 4</span>
            </div>
            <div className="flex items-baseline gap-2">
              <CountUp to={starters.length} className="font-display text-3xl font-bold leading-none text-ember tabular-nums" />
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">主力 / 3</span>
            </div>
            <div className="flex items-baseline gap-2">
              <CountUp to={subs.length} className="font-display text-3xl font-bold leading-none text-flare tabular-nums" />
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">替补 / 1</span>
            </div>
          </div>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* 主列 */}
        <div className="space-y-6 lg:col-span-8">
          <section>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">01 / SLOTS</span>
                  <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
                </div>
                <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                  席位编制
                </h2>
              </div>
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">3 主力 + 1 替补</span>
            </div>
            <TeamSlotGrid members={team.members} />
          </section>

          <section>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">02 / MEMBERS</span>
                  <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
                </div>
                <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                  成员名单
                </h2>
              </div>
              {isCaptain ? (
                <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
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
                      className="flex flex-col gap-3 p-3.5 transition-colors hover:bg-white/[0.02] sm:flex-row sm:items-center"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {/* 身份区整体做成 button：点开选手卡片，键盘 Enter / Space 也能触发 */}
                        <button
                          type="button"
                          onClick={() =>
                            playerCard.openPlayer(member.userId, {
                              username: member.username,
                              avatarUrl: member.avatarUrl,
                              rankTier: member.rankTier,
                              teamName: team.name,
                            })
                          }
                          aria-label={`查看 ${member.username} 的选手卡片`}
                          className="group flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
                        >
                          <MemberAvatar
                            name={member.username}
                            avatarUrl={member.avatarUrl}
                            className="h-11 w-11 text-sm transition-colors group-hover:border-ember/60"
                          />
                          <span className="block min-w-0">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink transition-colors group-hover:text-ember">
                                {member.username}
                              </span>
                              <RoleBadge role={member.role} />
                              {isTeamCaptain ? (
                                <span className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.18em] text-ember">
                                  <Crown className="h-3 w-3" />
                                  掌队
                                </span>
                              ) : null}
                              {isSelf ? (
                                <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">本人</span>
                              ) : null}
                              <IdCard className="h-3 w-3 shrink-0 text-muted/40 transition-colors group-hover:text-ember" />
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="font-mono text-[12px] text-muted">
                                EA ID：{member.eaId.length > 0 ? member.eaId : "未填写"}
                              </span>
                              <RankTag tier={member.rankTier} className="text-[12px]" />
                            </span>
                            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {member.preferredRoles && member.preferredRoles.length > 0 ? (
                                member.preferredRoles.map((role) => (
                                  <PositionBadge key={role} role={role} />
                                ))
                              ) : (
                                <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">
                                  未填写定位
                                </span>
                              )}
                              <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">
                                入队 {fromNow(member.joinedAt)}
                              </span>
                            </span>
                          </span>
                        </button>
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

          <div className="grid gap-3 sm:grid-cols-3">
            {BRIEFS.map((brief) => (
              <div key={brief.title} className="border border-line/70 bg-panel/50 p-4">
                <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember/80">{brief.title}</div>
                <p className="mt-2 text-[13px] leading-relaxed text-muted">{brief.text}</p>
              </div>
            ))}
          </div>
        </div>

        {/* 右侧信息栏 */}
        <aside className="space-y-4 lg:col-span-4 lg:sticky lg:top-20 lg:self-start">
          <SpotlightCard
            className="relative overflow-hidden border border-line/80 bg-panel/80"
            spotlightColor="rgba(62,231,224,0.14)"
          >
            <div className="relative p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display text-lg font-bold uppercase tracking-[0.08em] text-ink">战队信息</h2>
                <Badge tone={qualified ? "success" : "flare"}>{qualified ? "可报名" : "缺主力"}</Badge>
              </div>

              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-3 border-b border-line/60 pb-2.5">
                  <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">邀请码</span>
                  {isCaptain && team.inviteCode ? (
                    <InviteCodeChip code={team.inviteCode} label="code" />
                  ) : (
                    <span className="text-[12px] text-muted/70">仅队长可见</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 border-b border-line/60 pb-2.5">
                  <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">队长</span>
                  <span className="inline-flex items-center gap-1.5 text-xs text-ink">
                    <Crown className="h-3 w-3 text-ember" />
                    {captain ? captain.username : "待指定"}
                  </span>
                </div>

                {/* 队徽现在队长能自己换：PATCH /teams/:id 收 logoUrl，入口在页头的「编辑战队」 */}
                <div className="flex items-start justify-between gap-3 border-b border-line/60 pb-2.5">
                  <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.22em] text-muted">队徽</span>
                  <span className="text-right text-[12px] leading-relaxed text-muted">
                    {isCaptain ? "可在「编辑战队」里更换" : "建队时设置"}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3 border-b border-line/60 pb-2.5">
                  <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.22em] text-muted">创建时间</span>
                  <span className="text-right text-[12px] leading-relaxed text-ink">{formatFullDateTime(team.createdAt)}</span>
                </div>

                <div>
                  <div className="flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                    <span>主力席位</span>
                    <span className="text-ember">
                      {starters.length} / 3
                    </span>
                  </div>
                  <Progress value={(starters.length / 3) * 100} className="mt-1.5 h-1" />
                  <div className="mt-3 flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                    <span>替补席位</span>
                    <span className="text-flare">{subs.length} / 1</span>
                  </div>
                  <Progress value={subs.length * 100} className="mt-1.5 h-1" />
                </div>
              </div>
            </div>
          </SpotlightCard>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember">战绩入口</span>
              <ListOrdered className="h-4 w-4 text-muted" />
            </div>
            <div className="mt-3 space-y-1.5">
              <Link
                to="/tournaments"
                className="group flex items-center justify-between gap-2 border border-line/70 bg-void/45 px-3 py-2.5 transition-colors hover:border-ember/50"
              >
                <span className="inline-flex items-center gap-2 text-xs text-ink">
                  <Trophy className="h-3.5 w-3.5 text-ember" />
                  赛事大厅与积分榜
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-muted transition-colors group-hover:text-ember" />
              </Link>
              <Link
                to="/calendar"
                className="group flex items-center justify-between gap-2 border border-line/70 bg-void/45 px-3 py-2.5 transition-colors hover:border-ember/50"
              >
                <span className="inline-flex items-center gap-2 text-xs text-ink">
                  <Timer className="h-3.5 w-3.5 text-ion" />
                  作战日历与签到
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-muted transition-colors group-hover:text-ember" />
              </Link>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              队伍战绩随赛事积分同步，比赛结束后可在积分榜查看每局名次与击杀。
            </p>
          </Card>

          <SpotlightCard
            className="relative overflow-hidden border border-ember/30 bg-ember/[0.07]"
            spotlightColor="rgba(255,46,222,0.16)"
          >
            <div className="relative p-5">
              <h3 className="font-display text-lg font-bold uppercase tracking-[0.06em] text-ink">
                阵容齐整？立刻进入赛道
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                {qualified
                  ? "已满 3 名主力，队长可直接在赛事页报名并锁定参赛名额。"
                  : "补满 3 名主力后即可报名赛事，替补不占用主力名额。"}
              </p>
              <Link to="/tournaments" className="mt-4 block">
                <Button size="md" className="w-full">
                  <Swords className="h-4 w-4" />
                  去赛事页报名
                </Button>
              </Link>
            </div>
          </SpotlightCard>
        </aside>
      </div>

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

      {editing ? (
        <EditTeamDialog
          team={team}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            // 先把回包写进缓存，页面文案立刻变；再走 refresh 拉一次服务端权威数据
            queryClient.setQueryData(teamKey, updated);
            refresh();
          }}
        />
      ) : null}

      <PlayerCardDialog {...playerCard.dialogProps} />
    </div>
  );
}

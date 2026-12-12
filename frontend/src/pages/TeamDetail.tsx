import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  ChevronRight,
  Clock4,
  Crown,
  Handshake,
  History,
  IdCard,
  ListOrdered,
  Loader2,
  LogOut,
  MessagesSquare,
  Pencil,
  ShieldAlert,
  Swords,
  Timer,
  Trash2,
  Trophy,
  UserRoundMinus,
  UserRoundPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, TeamLogo } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { ShareMenu } from "@/components/share/ShareMenu";
import { DetailErrorState } from "@/components/ux/DetailErrorState";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { Progress, Skeleton } from "@/components/ui/misc";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { ApplyTeamDialog } from "@/features/team/dialogs";
import {
  MemberAvatar,
  PositionBadge,
  RankTag,
  RoleBadge,
  TeamSlotGrid,
} from "@/features/team/shared";
import { ApiError, api, qk } from "@/lib/api";
import { formatDateTime, formatFullDateTime, fromNow } from "@/lib/format";
import type {
  MercenaryLoanView,
  RankTier,
  TeamApplicationView,
  TeamMemberView,
  TeamView,
  VerifyStatus,
} from "@/lib/types";
import { useAuthStore } from "@/store/auth";

type MemberRole = "captain" | "member" | "sub";

interface PendingAction {
  title: string;
  description: string;
  /** 弹窗正文。不填沿用成员操作的默认提示；退队与移人的后果不一样，不能共用一句。 */
  body?: string;
  confirmLabel: string;
  run: () => void;
}

/**
 * 入队申请行。
 *
 * lib/types.ts 里的 TeamApplicationView 只声明了最小字段集，而后端在顶层
 * 还回了申请人昵称 / EA ID / 段位 / 审核状态与处理备注（队长审批要看的正是这些）。
 * 放本地扩展类型，既不改公共类型文件，也不用 any 抹掉字段。
 */
interface TeamApplicationRow extends TeamApplicationView {
  nickname?: string;
  eaId?: string;
  rankTier?: RankTier | "";
  rankTierLabel?: string;
  verifyStatus?: VerifyStatus;
  note?: string;
}

const VERIFY_META: Record<VerifyStatus, { label: string; tone: BadgeProps["tone"] }> = {
  none: { label: "未提交审核", tone: "muted" },
  pending: { label: "待审核", tone: "warning" },
  approved: { label: "审核通过", tone: "success" },
  rejected: { label: "已驳回", tone: "ember" },
};

/** 战队审核状态沿用同一套色系，但文案要和「选手审核」区分开，否则队长会以为自己没通过。 */
function teamVerifyMeta(status?: string | null): { label: string; tone: BadgeProps["tone"] } {
  if (status === "approved") return { label: "战队已通过审核", tone: "success" };
  if (status === "rejected") return { label: "战队审核未通过", tone: "ember" };
  return { label: "战队待赛事组审核", tone: "warning" };
}

const BRIEFS = [
  {
    title: "入队方式",
    text: "选手在战队主页提交入队申请，队长在审批面板里同意后自动占位，双方都留痕。",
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

/** 与 POST /teams 的建队校验保持一致（后端 teamNamePattern：3-24 位纯英文字母）。 */
const TEAM_NAME_MAX = 24;
const TEAM_NAME_RE = /^[A-Za-z]{3,24}$/;
const TEAM_TAG_RE = /^[A-Z0-9]{2,5}$/;
const TEAM_DESC_MAX = 280;

/* -------------------------------------------------------------------------- */
/* 雇佣兵租借的时间估算                                                          */
/*   · 后端 MercenaryLoanView 只有 tournamentId / tournamentTitle，没有结束时间；      */
/*     赛事详情才有 startsAt / totalMatches，按「开赛 + 总局数 × 40 分钟」估算。         */
/*   · 为什么是 40 分钟：一局含跳伞 / 准备 / 结算的约定时长，只用于倒计时展示；           */
/*     真正的归还以服务端在赛事结束时的处理为准，所以文案一律写「估算」。                 */
/* -------------------------------------------------------------------------- */

const MATCH_MINUTES = 40;

interface LoanTournamentEstimate {
  startsAt?: string;
  totalMatches?: number;
  /** 后端以后给了真实结束时间就直接用，不再估算。 */
  endsAt?: string | null;
}

/** 估算结束时间（毫秒）；拿不到开赛时间时返回 null，调用方显示「租借中」。 */
function loanEndAt(estimate: LoanTournamentEstimate | null | undefined): number | null {
  if (!estimate) return null;
  if (estimate.endsAt) {
    const direct = new Date(estimate.endsAt).getTime();
    if (!Number.isNaN(direct)) return direct;
  }
  if (!estimate.startsAt) return null;
  const start = new Date(estimate.startsAt).getTime();
  if (Number.isNaN(start)) return null;
  const matches = Math.max(1, estimate.totalMatches ?? 1);
  return start + matches * MATCH_MINUTES * 60_000;
}

/** 剩余时长的人话：不足 1 小时按「不足 1 小时」说，别显示「0 小时」。 */
function formatLoanRemaining(ms: number): string {
  const hours = ms / 3_600_000;
  if (hours < 1) return "不足 1 小时";
  if (hours < 24) return `${Math.ceil(hours)} 小时`;
  const days = Math.floor(hours / 24);
  const rest = Math.ceil(hours - days * 24);
  return rest > 0 ? `${days} 天 ${rest} 小时` : `${days} 天`;
}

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
    if (!TEAM_NAME_RE.test(nextName)) {
      setError("战队名只能包含英文字母，3-24 位");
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
      description="只提交改动过的字段；错误原因由后端返回。"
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
          <Label htmlFor="edit-team-name">战队名称（3-24 位英文字母）</Label>
          <Input
            id="edit-team-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={TEAM_NAME_MAX}
            placeholder="例如 NeonWraiths"
            autoComplete="off"
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {countChars(name.trim())}/{TEAM_NAME_MAX} · 只收英文字母，会同步到名录与报名页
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

/* -------------------------------------------------------------------------- */
/* 注销战队（仅队长）                                                           */
/* -------------------------------------------------------------------------- */

/**
 * 注销战队。
 *
 * 为什么要求手打队名：这是全站唯一「点了就回不去」的操作，成员、报名、跳点与租借
 * 会一起清掉；默认焦点落在确认按钮上的弹窗，很容易被手滑点中一次就清空整支队伍。
 *
 * 409 原样透传：后端用 409 表示「还有未结束的报名」，message 里已经写明是哪一场，
 * 前端再编一句「操作失败」只会把真正的原因盖掉，队长也不知道该先去哪里收尾。
 */
function DissolveTeamDialog({ team, onClose }: { team: TeamView; onClose: () => void }) {
  // 弹窗只在打开时挂载（父组件条件渲染），初值直接吃 useState，不必再 useEffect 重置
  const [confirmName, setConfirmName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const matched = confirmName.trim() === team.name;

  const mutation = useMutation({
    mutationFn: () =>
      api.post<void>(`/teams/${team.id}/dissolve`, { confirmName: confirmName.trim() }),
    onSuccess: () => {
      // 战队已经没了：把详情缓存整条删掉，否则浏览器后退还能用 10 分钟内的旧缓存
      // 渲染出一支不存在的战队（gcTime 默认 10 分钟）。
      queryClient.removeQueries({ queryKey: [...qk.myTeams(), "team", team.id] });
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      toast.success("战队已注销");
      onClose();
      navigate("/teams");
    },
    onError: (cause) => {
      // 409（还有未结束的报名）、403（不是队长）都带着后端原文，照原样展示
      const text = (cause as Error).message || "注销失败";
      setError(text);
      toast.error(text);
    },
  });

  const pending = mutation.isPending;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!matched || pending) return;
    setError(null);
    mutation.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title="注销战队"
      description="注销后战队与相关记录一并清空，无法恢复。"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="dissolve-team-form" variant="danger" disabled={!matched || pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            确认注销
          </Button>
        </>
      }
    >
      <form id="dissolve-team-form" className="space-y-3" onSubmit={onSubmit} noValidate>
        <p className="border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-[12px] leading-relaxed text-red-400 [[data-mode=light]_&]:text-red-700">
          会清空成员、报名、跳点与租借，不可恢复。
        </p>

        <Field>
          <Label htmlFor="dissolve-team-name">输入队名确认（{team.name}）</Label>
          <Input
            id="dissolve-team-name"
            value={confirmName}
            onChange={(event) => setConfirmName(event.target.value)}
            placeholder={team.name}
            autoComplete="off"
            autoFocus
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {matched ? "队名一致，可提交注销" : "队名不一致，无法注销"}
          </p>
        </Field>

        {error ? (
          <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{error}</span>
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

export default function TeamDetail() {
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState<PendingAction | null>(null);
  // 注销弹窗：队长专属，非队长点了也看不到入口（页面按 isCaptain 条件渲染）
  const [dissolving, setDissolving] = useState(false);
  // 编辑资料弹窗：只在打开时挂载，初值取当前 team，关掉即卸载（见 EditTeamDialog 注释）
  const [editing, setEditing] = useState(false);
  // 申请入队弹窗（非成员可见）与「拒绝理由」弹窗（队长可见）。
  const [applyOpen, setApplyOpen] = useState(false);
  const [rejecting, setRejecting] = useState<TeamApplicationRow | null>(null);
  const [rejectNote, setRejectNote] = useState("");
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

  const team = teamQuery.data;
  const isCaptain = Boolean(user && team && team.captainId === user.id);
  const isMember = Boolean(user && team && team.members.some((item) => item.userId === user.id));

  /*
   * 本队雇佣兵租借：只有队长能看（后端 TeamMercenaryLoans 对非队长回 403）。
   * 行类型直接用 lib/types 的 MercenaryLoanView（与后端同口径），
   * 「还在借」只由 releasedAt 判定 —— 后端的 status 也是这么推导的。
   * 查询键挂在 myTeams 前缀下，refresh() 刷战队时这片租借会跟着一起刷。
   */
  const mercenaryLoansQuery = useQuery({
    queryKey: [...qk.myTeams(), "team", id ?? "", "mercenary-loans"],
    queryFn: () => api.get<{ items: MercenaryLoanView[] }>(`/teams/${id}/mercenary-loans`),
    enabled: Boolean(id) && isCaptain,
  });

  // 只留「还在借」的租借（releasedAt 为空）：已归还的历史回答不了「本队现在挂了几个雇佣兵」。
  const activeMercenaries = (mercenaryLoansQuery.data?.items ?? []).filter(
    (loan) => !loan.releasedAt,
  );

  /*
   * 已归还的历史单独一组：队长要回查「这赛季借过谁、什么时候还的」，
   * 和在借名单混在一起会把「现在挂了几个雇佣兵」冲掉。
   */
  const releasedMercenaries = useMemo(
    () =>
      [...(mercenaryLoansQuery.data?.items ?? [])]
        .filter((loan) => Boolean(loan.releasedAt))
        .sort(
          (a, b) =>
            new Date(b.releasedAt ?? 0).getTime() - new Date(a.releasedAt ?? 0).getTime(),
        ),
    [mercenaryLoansQuery.data],
  );

  /*
   * 倒计时需要赛事的开赛时间与总局数，而租借记录只有 tournamentId：
   * 按去重后的赛事 id 各拉一次详情（通常 1-3 场），只取估算要用的三个字段。
   */
  const loanTournamentIds = useMemo(
    () =>
      Array.from(
        new Set(
          activeMercenaries
            .map((loan) => (loan.tournamentId ?? "").trim())
            .filter((id) => id.length > 0),
        ),
      ),
    [activeMercenaries],
  );

  const loanTournamentQueries = useQueries({
    queries: loanTournamentIds.map((tournamentId) => ({
      // 独立键：详情页的 qk.tournament 存的是完整 {tournament,registrations}，
      // 这里只缓存估算字段，不能和那边共用同一份缓存
      queryKey: [...qk.tournament(tournamentId), "loan-estimate"] as const,
      queryFn: async (): Promise<LoanTournamentEstimate> => {
        const payload = await api.get<{ tournament: LoanTournamentEstimate }>(
          `/tournaments/${tournamentId}`,
        );
        return {
          startsAt: payload.tournament.startsAt,
          totalMatches: payload.tournament.totalMatches,
          endsAt: payload.tournament.endsAt ?? null,
        };
      },
      // 倒计时只是辅助信息：赛事详情拉不到时退回「租借中」，不该让整块面板报错
      retry: false,
    })),
  });

  const loanEstimates = useMemo(() => {
    const map = new Map<string, LoanTournamentEstimate>();
    loanTournamentIds.forEach((tournamentId, index) => {
      const data = loanTournamentQueries[index]?.data;
      if (data) map.set(tournamentId, data);
    });
    return map;
  }, [loanTournamentIds, loanTournamentQueries]);

  /*
   * 每分钟重算一次剩余时长：倒计时不是「渲染时算一次就够」，
   * 页面开着不动时它会停在旧数字上，队长会以为租借还没到期。
   */
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // 队长审批面板：只有队长会请求，免得普通玩家每开一次详情页就吃一条 403。
  const applicationsQuery = useQuery({
    queryKey: ["team-applications", id ?? ""],
    queryFn: () => api.get<{ items: TeamApplicationRow[] }>(`/teams/${id}/applications`),
    enabled: Boolean(id) && isCaptain,
  });

  // 非成员需要知道「我是不是已经申请过」：按钮据此变成不可点的「申请已提交」。
  const myApplicationsQuery = useQuery({
    queryKey: ["my-team-applications"],
    queryFn: () => api.get<{ items: TeamApplicationView[] }>("/me/team-applications"),
    enabled: Boolean(user && id) && !isMember,
  });

  const pendingApplications = (applicationsQuery.data?.items ?? []).filter(
    (item) => item.status === "pending",
  );
  const myApplication = (myApplicationsQuery.data?.items ?? []).find((item) => item.teamId === id);
  const appliedPending = myApplication?.status === "pending";
  const teamVerify = teamVerifyMeta(team?.verifyStatus);

  const reviewMutation = useMutation({
    mutationFn: (vars: { appId: string; action: "approve" | "reject"; note?: string }) =>
      api.patch<unknown>(`/teams/${id}/applications/${vars.appId}`, {
        action: vars.action,
        note: vars.note,
      }),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["team-applications", id ?? ""] });
      void queryClient.invalidateQueries({ queryKey: ["my-team-applications"] });
      if (vars.action === "approve") {
        // 同意后成员与席位都变了：队伍、战队列表都要重拉一次。
        refresh();
        toast.success("已通过申请，该选手已入队");
      } else {
        toast.success("已拒绝该申请");
      }
      setRejecting(null);
      setRejectNote("");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const roleMutation = useMutation({
    mutationFn: (vars: { userId: string; role: MemberRole }) =>
      api.patch<unknown>(`/teams/${id}/members/${vars.userId}`, { role: vars.role }),
    onSuccess: (_data, vars) => {
      refresh();
      if (vars.role === "captain") {
        toast.success("队长已转让，当前账号变为普通成员");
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

  // 移出成员：队长把别人踢掉。自己退队不走这条 DELETE，见下面的 leaveMutation
  const removeMutation = useMutation({
    mutationFn: (userId: string) => api.del<unknown>(`/teams/${id}/members/${userId}`),
    onSuccess: () => {
      refresh();
      toast.success("成员已移出战队");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  /**
   * 退出战队（队员本人）。
   *
   * 为什么不复用 DELETE /teams/:id/members/:self：退队要在战队侧留一条「主动退出」的
   * 记录，而后端那条 DELETE 是队长的管理动作，混用会把退出记成被移除。
   * 204 没有响应体，api 直接返回 undefined，不需要再解析。
   */
  const leaveMutation = useMutation({
    mutationFn: () => api.post<void>(`/teams/${id}/leave`),
    onSuccess: () => {
      // staleTime 60s：只失效 /me/teams 的话，后退回详情页会继续拿旧缓存，
      // 仍然把当前账号画成在队成员，所以详情那份也要一起失效。
      void queryClient.invalidateQueries({ queryKey: [...qk.myTeams(), "team", id ?? ""] });
      void queryClient.invalidateQueries({ queryKey: ["my-team-applications"] });
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      toast.success("已退出战队");
      navigate("/teams");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const starters = team ? team.members.filter((member) => member.role !== "sub") : [];
  const subs = team ? team.members.filter((member) => member.role === "sub") : [];
  const captain = team ? team.members.find((member) => member.userId === team.captainId) ?? null : null;
  const qualified = starters.length >= 3;

  const askChangeRole = (member: TeamMemberView, role: MemberRole) => {
    if (role === "captain") {
      setPending({
        title: "转让队长",
        description: `转让后原队长变为普通主力成员，${member.username} 会获得成员管理与申请审批权限，此操作不可撤销。`,
        confirmLabel: "确认转让",
        run: () => roleMutation.mutate({ userId: member.userId, role }),
      });
      return;
    }
    roleMutation.mutate({ userId: member.userId, role });
  };

  const askRemove = (member: TeamMemberView) => {
    setPending({
      title: "移除成员",
      description: `移除后 ${member.username} 需要重新提交入队申请才能回到战队。`,
      body: "移除后席位立即空出，历史战绩不受影响。",
      confirmLabel: "确认移除",
      run: () => removeMutation.mutate(member.userId),
    });
  };

  // 退队走危险区：二次确认里再说明一次席位会立刻空出
  const askLeave = () => {
    setPending({
      title: "退出战队",
      description: `退出后离开 ${team?.name ?? "该战队"}，席位立即空出。`,
      body: "退出后需要重新提交入队申请，队长同意才能回到战队。",
      confirmLabel: "确认退出",
      run: () => leaveMutation.mutate(),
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
          description="这支战队可能已经解散，或链接里的 ID 不正确。"
          canonicalPath="/teams"
          noIndex
        />
        <DetailErrorState
          eyebrow={notFound ? "SQUAD / 404" : "SQUAD / LOAD FAILED"}
          title={errorTitle}
          description={
            notFound
              ? "这支战队可能已经解散，或链接里的 ID 不正确。"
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
              {/* 邀请码已废弃：入队走申请制，这里只回显赛事组对本队的审核结论 */}
              <Badge tone={teamVerify.tone}>{teamVerify.label}</Badge>
              <div className="flex flex-wrap gap-2">
                {isCaptain ? (
                  <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                    <Pencil className="h-3.5 w-3.5 text-ember" />
                    编辑战队
                  </Button>
                ) : null}
                {isCaptain ? (
                  <Link to="/transfers?tab=pool">
                    <Button variant="secondary" size="sm">
                      <ArrowLeftRight className="h-3.5 w-3.5 text-ion" />
                      转会选人
                    </Button>
                  </Link>
                ) : null}
                {isMember ? (
                  <Link to={`/chat?room=team&roomId=${encodeURIComponent(team.id)}`}>
                    <Button variant="secondary" size="sm">
                      <MessagesSquare className="h-3.5 w-3.5 text-ember" />
                      战队频道
                    </Button>
                  </Link>
                ) : null}
                {!isMember ? (
                  user ? (
                    appliedPending ? (
                      <Button size="sm" variant="outline" disabled title="申请已提交，等待队长审批">
                        <Check className="h-3.5 w-3.5" />
                        申请已提交
                      </Button>
                    ) : (
                      <Button size="sm" onClick={() => setApplyOpen(true)}>
                        <UserRoundPlus className="h-3.5 w-3.5" />
                        申请加入
                      </Button>
                    )
                  ) : (
                    <Link to="/login" state={{ from: `/teams/${team.id}` }}>
                      <Button size="sm" variant="secondary">
                        <UserRoundPlus className="h-3.5 w-3.5" />
                        登录后申请加入
                      </Button>
                    </Link>
                  )
                ) : null}
                <Link to="/tournaments">
                  <Button size="sm">
                    <Swords className="h-3.5 w-3.5" />
                    报名赛事
                  </Button>
                </Link>
                <ShareMenu title={`${team.name} · ${team.tag}`} text={`${team.name} · ApexNexus 战队主页`} compact />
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
                description="成员都是通过入队申请进来的，队长可在下方审批面板处理申请。"
                icon={<UserRoundPlus className="h-6 w-6" />}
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
                            onClick={() => askRemove(member)}
                          >
                            <UserRoundMinus className="h-4 w-4 text-ember" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </Card>
            )}
          </section>

          {/* 队长审批面板：只有队长挂载请求，队员与游客完全看不到这块 */}
          {isCaptain ? (
            <section>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">03 / APPLICATIONS</span>
                    <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
                  </div>
                  <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                    入队申请
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={pendingApplications.length > 0 ? "ember" : "muted"}>
                    {pendingApplications.length} 条待审批
                  </Badge>
                  <Link to="/transfers?tab=pool">
                    <Button variant="secondary" size="sm">
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      转会选人
                    </Button>
                  </Link>
                </div>
              </div>

              {applicationsQuery.isLoading ? (
                <Card className="space-y-2 p-4">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-4 w-1/2" />
                </Card>
              ) : applicationsQuery.isError ? (
                <EmptyState
                  title="申请列表读取失败"
                  description={(applicationsQuery.error as Error).message}
                  icon={<ShieldAlert className="h-6 w-6" />}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => void applicationsQuery.refetch()}>
                      重新加载
                    </Button>
                  }
                />
              ) : pendingApplications.length === 0 ? (
                <EmptyState
                  title="没有待审批的入队申请"
                  description="选手在战队页提交申请后会出现在这里，同意后自动占一个席位。"
                  icon={<UserRoundPlus className="h-6 w-6" />}
                />
              ) : (
                <Card className="divide-y divide-line/60 p-0">
                  {pendingApplications.map((application) => {
                    const name = application.nickname?.trim() || application.user?.username || "申请人";
                    const eaId = application.eaId || application.user?.eaId || "";
                    const rank = application.rankTier || application.user?.rankTier || "";
                    const verify =
                      VERIFY_META[(application.verifyStatus ?? "none") as VerifyStatus] ?? VERIFY_META.none;
                    return (
                      <div key={application.id} className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-start">
                        <MemberAvatar
                          name={name}
                          avatarUrl={application.user?.avatarUrl}
                          className="h-11 w-11 text-sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink">
                              {name}
                            </span>
                            <RankTag tier={rank} className="text-[12px]" />
                            <Badge tone={verify.tone}>{verify.label}</Badge>
                          </div>
                          <div className="mt-0.5 font-mono text-[12px] text-muted">
                            EA ID：{eaId.length > 0 ? eaId : "未填写"} · 提交于 {fromNow(application.createdAt)}
                          </div>
                          <p className="mt-1.5 text-xs leading-relaxed text-muted">
                            {application.message && application.message.trim().length > 0
                              ? application.message
                              : "没有填写申请说明。"}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            disabled={reviewMutation.isPending}
                            onClick={() =>
                              reviewMutation.mutate({ appId: application.id, action: "approve" })
                            }
                          >
                            {reviewMutation.isPending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            同意
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={reviewMutation.isPending}
                            onClick={() => {
                              setRejecting(application);
                              setRejectNote("");
                            }}
                          >
                            <X className="h-3.5 w-3.5" />
                            拒绝
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </Card>
              )}
            </section>
          ) : null}

          {/* 队长专属：本队雇佣兵 — 谁在为哪场赛事临时补位，以及从什么时候开始占用席位 */}
          {isCaptain ? (
            <section>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">
                      04 / MERCENARIES
                    </span>
                    <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
                  </div>
                  <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                    雇佣兵租借
                  </h2>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {releasedMercenaries.length > 0 ? (
                    <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      已归还 {releasedMercenaries.length}
                    </span>
                  ) : null}
                  <Badge tone={activeMercenaries.length > 0 ? "ember" : "muted"}>
                    在借 {activeMercenaries.length} 人
                  </Badge>
                </div>
              </div>

              {mercenaryLoansQuery.isLoading ? (
                <Card className="space-y-2 p-4">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-4 w-1/2" />
                </Card>
              ) : mercenaryLoansQuery.isError ? (
                <EmptyState
                  title="租借记录读取失败"
                  description={(mercenaryLoansQuery.error as Error).message}
                  icon={<ShieldAlert className="h-6 w-6" />}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void mercenaryLoansQuery.refetch()}
                    >
                      重新加载
                    </Button>
                  }
                />
              ) : activeMercenaries.length === 0 && releasedMercenaries.length === 0 ? (
                <EmptyState
                  title="暂无雇佣兵"
                  description="报名阵容里出现雇佣兵补位后，租借记录会在这里列出人物、赛事与开始时间；归还后的记录会进入「历史租借」。"
                  icon={<Handshake className="h-6 w-6" />}
                />
              ) : (
                <div className="space-y-3">
                  {activeMercenaries.length > 0 ? (
                    <Card className="divide-y divide-line/60 p-0">
                      {activeMercenaries.map((loan) => {
                        const name = (loan.nickname ?? "").trim() || loan.username || "雇佣兵";
                        const eaId = (loan.eaId ?? "").trim();
                        // 结束时间按「赛事开赛 + 总局数 × 40 分钟」估算；没拿到赛事详情就退回「在借」
                        const endAt = loanEndAt(
                          loanEstimates.get((loan.tournamentId ?? "").trim()),
                        );
                        const remaining = endAt === null ? null : endAt - nowTick;
                        const overdue = remaining !== null && remaining <= 0;
                        return (
                          <div
                            key={loan.id}
                            className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <MemberAvatar name={name} className="h-9 w-9 text-xs" />
                              <div className="min-w-0">
                                <div className="truncate font-display text-sm font-semibold tracking-[0.06em] text-ink">
                                  {name}
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                                  EA ID：{eaId.length > 0 ? eaId : "未填写"}
                                  {loan.username && loan.username !== name ? ` · ${loan.username}` : ""}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
                              <span
                                className="min-w-0 truncate text-[12px] text-ink"
                                title={loan.tournamentTitle}
                              >
                                {loan.tournamentTitle || "赛事待定"}
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                                <Clock4 className="h-3 w-3 text-ember" />
                                开始
                                <span
                                  className="text-ink"
                                  title={loan.createdAt ? formatFullDateTime(loan.createdAt) : undefined}
                                >
                                  {loan.createdAt ? fromNow(loan.createdAt) : "——"}
                                </span>
                              </span>
                              {/* 倒计时是估算：真正的归还由服务端在赛事结束时处理，所以「待释放」不代表已经还了 */}
                              {overdue ? (
                                <Badge
                                  tone="warning"
                                  title="按赛事开赛时间与总局数估算已结束，等待服务端释放席位"
                                >
                                  待释放
                                </Badge>
                              ) : remaining !== null ? (
                                <Badge
                                  tone="ember"
                                  title={`按赛事开赛时间 + 总局数 × ${MATCH_MINUTES} 分钟估算；实际以服务端归还为准`}
                                >
                                  距结束 {formatLoanRemaining(remaining)}
                                </Badge>
                              ) : (
                                <Badge tone="ember">在借</Badge>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </Card>
                  ) : null}

                  {/* 已归还的历史租借：与在借分开两张表，回查「借过谁、什么时候还的」 */}
                  {releasedMercenaries.length > 0 ? (
                    <Card className="p-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-3.5 py-2.5">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                          <History className="h-3.5 w-3.5 text-muted" />
                          历史租借
                        </span>
                        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                          已归还 {releasedMercenaries.length} 人
                        </span>
                      </div>
                      <div className="divide-y divide-line/60">
                        {releasedMercenaries.map((loan) => {
                          const name = (loan.nickname ?? "").trim() || loan.username || "雇佣兵";
                          const eaId = (loan.eaId ?? "").trim();
                          return (
                            <div
                              key={loan.id}
                              className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                <MemberAvatar
                                  name={name}
                                  className="h-8 w-8 text-[11px] opacity-70"
                                />
                                <div className="min-w-0">
                                  <div className="truncate font-display text-sm font-semibold tracking-[0.06em] text-muted">
                                    {name}
                                  </div>
                                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted/80">
                                    EA ID：{eaId.length > 0 ? eaId : "未填写"}
                                    {loan.username && loan.username !== name ? ` · ${loan.username}` : ""}
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
                                <span
                                  className="min-w-0 truncate text-[12px] text-muted"
                                  title={loan.tournamentTitle}
                                >
                                  {loan.tournamentTitle || "赛事待定"}
                                </span>
                                <span className="font-mono text-[11px] text-muted">
                                  借入 {loan.createdAt ? formatDateTime(loan.createdAt) : "——"}
                                </span>
                                <span
                                  className="font-mono text-[11px] text-muted"
                                  title={loan.releasedAt ? formatFullDateTime(loan.releasedAt) : undefined}
                                >
                                  归还{" "}
                                  {loan.releasedAt ? formatDateTime(loan.releasedAt) : "——"}
                                </span>
                                <Badge tone="muted">已归还</Badge>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  ) : null}
                </div>
              )}
            </section>
          ) : null}

          {!isMember && user ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border border-line/80 bg-white/[0.03] px-4 py-3">
              <span className="flex items-start gap-2 text-xs leading-relaxed text-muted">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-flare" />
                <span>
                  当前账号不是这支战队的成员，只能查看公开信息。入队需要在右侧 / 页头点「申请加入」，由队长审批。
                </span>
              </span>
              {appliedPending ? (
                <Badge tone="warning">申请已提交，等待队长审批</Badge>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setApplyOpen(true)}>
                  <UserRoundPlus className="h-3.5 w-3.5" />
                  申请加入
                </Button>
              )}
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
                  <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">入队方式</span>
                  <span className="text-[12px] text-muted">申请制 · 队长审批</span>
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
                阵容齐整后可提交报名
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

      {/*
        危险区：退出 / 注销都摊在页面最底部，红边框整块亮着。
        不做成下拉或「更多」里的短链接——这两个动作一个会丢掉席位、一个会丢掉整支战队，
        点开菜单才能看到反而更容易点错，也更难找到。
      */}
      {isMember ? (
        <section
          aria-labelledby="team-danger-title"
          className="border border-red-500/40 bg-red-500/[0.06] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.28em] text-red-400 [[data-mode=light]_&]:text-red-700">
                <ShieldAlert className="h-3.5 w-3.5" />
                05 / DANGER ZONE
              </div>
              <h2
                id="team-danger-title"
                className="mt-1.5 font-display text-lg font-bold uppercase tracking-[0.08em] text-ink"
              >
                危险区
              </h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                {isCaptain
                  ? "注销会清空成员、报名、跳点与租借，不可恢复。"
                  : "退出后席位立即空出，回队需队长重新审批。"}
              </p>
            </div>

            {isCaptain ? (
              <Button variant="danger" size="sm" onClick={() => setDissolving(true)}>
                <Trash2 className="h-3.5 w-3.5" />
                注销战队
              </Button>
            ) : (
              <Button variant="danger" size="sm" disabled={leaveMutation.isPending} onClick={askLeave}>
                {leaveMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogOut className="h-3.5 w-3.5" />
                )}
                退出战队
              </Button>
            )}
          </div>
        </section>
      ) : null}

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
              disabled={roleMutation.isPending || removeMutation.isPending || leaveMutation.isPending}
              onClick={() => {
                const action = pending;
                setPending(null);
                action?.run();
              }}
            >
              {roleMutation.isPending || removeMutation.isPending || leaveMutation.isPending ? (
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
          {pending?.body ?? "该操作立即生效，请确认目标成员无误。"}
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

      {/* 注销战队：队长专属，必须手打队名才放行 */}
      {dissolving && isCaptain ? (
        <DissolveTeamDialog team={team} onClose={() => setDissolving(false)} />
      ) : null}

      {/* 拒绝申请：理由会随通知发给申请人，所以留一个可填的输入框 */}
      <Dialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRejecting(null);
            setRejectNote("");
          }
        }}
        title="拒绝入队申请"
        description={rejecting ? `拒绝 ${rejecting.nickname || rejecting.user?.username || "该选手"} 的入队申请。` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRejecting(null)} disabled={reviewMutation.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={reviewMutation.isPending || !rejecting}
              onClick={() => {
                if (!rejecting) return;
                reviewMutation.mutate({
                  appId: rejecting.id,
                  action: "reject",
                  note: rejectNote.trim(),
                });
              }}
            >
              {reviewMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
              确认拒绝
            </Button>
          </>
        }
      >
        <Field>
          <Label htmlFor="reject-note">拒绝理由（选填，最多 300 字）</Label>
          <Textarea
            id="reject-note"
            value={rejectNote}
            onChange={(event) => setRejectNote(event.target.value)}
            placeholder="例如：主力席位已满，欢迎下赛季再来；或段位截图不清晰……"
            maxLength={300}
            className="min-h-24"
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            {rejectNote.trim().length}/300 · 申请人会在通知里看到这段理由
          </p>
        </Field>
      </Dialog>

      <ApplyTeamDialog
        open={applyOpen}
        onOpenChange={setApplyOpen}
        team={{ id: team.id, name: team.name, tag: team.tag, description: team.description }}
      />

      <PlayerCardDialog {...playerCard.dialogProps} />
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import {
  Check,
  ExternalLink,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldHalf,
  ShieldX,
  Trash2,
  TriangleAlert,
  UsersRound,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AdminStatsStrip } from "@/admin/components/AdminStats";
import { Pager } from "@/admin/components/Pager";
import type { BulkDeleteResult, TeamView, VerifyStatus } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";
import {
  VERIFY_FILTERS,
  VERIFY_META,
  VERIFY_VALUES,
  VerifyBadge,
  verifyLabel,
  verifyStatusOf,
} from "../components/verifyStatus";

/* -------------------------------------------------------------------------- */
/* 口径与文案                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 队名 / 缩写 / 简介 / 审核备注的校验口径全部照抄后端：
 * team.go 的 teamNamePattern（^[A-Za-z]{3,24}$）、teamTagPattern（^[A-Z0-9]{2,5}$）、
 * teamDescMaxRunes=280；team_apply.go 的 teamVerifyNoteMax=300。
 *
 * 为什么不自己发明文案：后端 failed 时会原样把这些中文句子回给用户，
 * 前后端两套说法时，运营看到「请输入字母」却收到「战队名只能包含英文字母」，
 * 只会以为是自己填错了地方。改这里必须同步改后端常量。
 */
const TEAM_NAME_RE = /^[A-Za-z]{3,24}$/;
const TEAM_TAG_RE = /^[A-Z0-9]{2,5}$/;
const TEAM_NAME_MSG = "战队名只能包含英文字母，3-24 位";
const TEAM_TAG_MSG = "战队标签需为 2-5 位大写字母或数字";
const TEAM_DESC_MAX = 280;
const VERIFY_NOTE_MAX = 300;

/** 用户 ID 是 uuid；后端只认 users.id，所以这串输入要能被判定成「ID 还是用户名」。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 队名点击后在新标签打开前台战队主页。 */
function teamHref(teamId: string) {
  return `/teams/${teamId}`;
}

function captainOf(team: TeamView) {
  return (
    team.members.find((member) => member.role === "captain") ??
    team.members.find((member) => member.userId === team.captainId) ??
    null
  );
}

/* -------------------------------------------------------------------------- */
/* 新建战队（代建）                                                             */
/* -------------------------------------------------------------------------- */

const createTeamSchema = z.object({
  // 后端只收 captainId（uuid），但运营手上通常只有用户名：这里允许写用户名，
  // 提交前在 onSubmit 里换成 ID（见下面的 candidates 匹配）。
  captain: z
    .string()
    .trim()
    .min(1, "请填队长账号（用户 ID 或用户名）")
    .max(64, "队长账号最多 64 个字符"),
  name: z.string().trim().regex(TEAM_NAME_RE, TEAM_NAME_MSG),
  // 缩写统一转大写：后端也转，前端先转能让运营一眼看到最终落库值。
  tag: z.string().trim().toUpperCase().regex(TEAM_TAG_RE, TEAM_TAG_MSG),
  logoUrl: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^(https?:\/\/|\/)/i.test(value),
      "请输入 http(s) 开头的图片链接或站内路径",
    ),
  description: z.string().trim().max(TEAM_DESC_MAX, `战队简介最多 ${TEAM_DESC_MAX} 字`),
});

type CreateTeamValues = z.infer<typeof createTeamSchema>;

/** /admin/users 回包的最小字段集：建队只需要知道「这串输入对应哪个人」。 */
interface CaptainCandidate {
  id: string;
  username: string;
  nickname?: string;
  eaId?: string;
}

const EMPTY_CREATE_VALUES: CreateTeamValues = {
  captain: "",
  name: "",
  tag: "",
  logoUrl: "",
  description: "",
};

function CreateTeamDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    control,
    formState: { errors },
  } = useForm<CreateTeamValues>({
    resolver: zodResolver(createTeamSchema),
    defaultValues: EMPTY_CREATE_VALUES,
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(EMPTY_CREATE_VALUES);
  }, [open, reset]);

  const captainInput = (watch("captain") ?? "").trim();
  const inputIsId = UUID_RE.test(captainInput);

  // 用户名 → ID 的现查。只在「不像 uuid 且够长」时发请求，避免边打字边打接口。
  const lookup = useQuery({
    queryKey: ["admin", "captain-lookup", captainInput],
    queryFn: () =>
      api.get<{ items: CaptainCandidate[] }>(
        `/admin/users?q=${encodeURIComponent(captainInput)}&limit=20`,
      ),
    enabled: open && captainInput.length >= 2 && !inputIsId,
    staleTime: 30_000,
    retry: false,
  });

  // 只认完整用户名：后端 q 是模糊匹配，写 "neo" 会同时命中 neox / neon，
  // 直接取第一个等于替运营猜队长是谁 —— 猜错就是把战队挂到别人名下。
  const candidates = useMemo(() => {
    if (inputIsId || !captainInput) return [];
    const keyword = captainInput.toLowerCase();
    return (lookup.data?.items ?? []).filter(
      (item) => (item.username ?? "").toLowerCase() === keyword,
    );
  }, [inputIsId, captainInput, lookup.data]);

  const mutation = useMutation({
    mutationFn: (payload: {
      captainId: string;
      name: string;
      tag: string;
      logoUrl: string;
      description: string;
    }) => api.post<TeamView>("/admin/teams", payload),
    onSuccess: (team) => {
      toast.success(`战队「${team.name}」已建成（直接记为已通过）`);
      // 前缀失效：列表按关键词分键，这里一次刷掉所有分页；用户页的「战队」列同键前缀。
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "建队失败");
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    const raw = values.captain.trim();
    let captainId = raw;

    if (!UUID_RE.test(raw)) {
      // 提交前现拉一次：运营常常「敲完用户名直接回车」，用防抖缓存里的旧结果
      // 会在刚建号 / 刚改名时误判成「没找到」。refetch 不受 enabled 限制。
      const fresh = await lookup.refetch();
      if (fresh.isError) {
        toast.error(`队长账号核对失败：${(fresh.error as Error)?.message ?? "未知错误"}`);
        return;
      }
      const hit = (fresh.data?.items ?? []).filter(
        (item) => (item.username ?? "").toLowerCase() === raw.toLowerCase(),
      );
      if (hit.length !== 1) {
        toast.error(
          hit.length === 0
            ? `没找到用户名为「${raw}」的账号，请检查拼写或直接填用户 ID`
            : `「${raw}」匹配到多个账号，请填用户 ID 精确指定`,
        );
        return;
      }
      captainId = hit[0].id;
    }

    mutation.mutate({
      captainId,
      name: values.name.trim(),
      tag: values.tag.trim().toUpperCase(),
      logoUrl: values.logoUrl.trim(),
      description: values.description.trim(),
    });
  });

  const pending = mutation.isPending;

  /** 队长输入框下方那一行实时反馈：四种状态各说一句人话。 */
  let captainHint = "填 32 位用户 ID；也可以直接写完整用户名，提交时自动换成 ID。";
  let captainHintTone = "text-muted";
  if (captainInput && UUID_RE.test(captainInput)) {
    captainHint = "已按用户 ID 提交。";
    captainHintTone = "text-ion";
  } else if (captainInput.length >= 2 && lookup.isFetching) {
    captainHint = "正在核对账号…";
  } else if (captainInput.length >= 2 && candidates.length === 1) {
    const hit = candidates[0];
    captainHint = `匹配到 ${hit.nickname?.trim() || hit.username}（${hit.username}）${
      hit.eaId ? ` · EA ID ${hit.eaId}` : ""
    }，将用它当队长。`;
    captainHintTone = "text-success";
  } else if (captainInput.length >= 2 && lookup.isError) {
    captainHint = `账号核对失败：${(lookup.error as Error)?.message ?? "未知错误"}`;
    captainHintTone = "text-ember";
  } else if (captainInput.length >= 2 && candidates.length === 0) {
    captainHint = "没找到同名账号，请检查拼写或改用用户 ID。";
    captainHintTone = "text-ember";
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="新建战队"
      description="运营代建：直接落库为「已通过」，队长账号必须与库里完全一致。"
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="admin-create-team-form" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {pending ? "创建中" : "创建战队"}
          </Button>
        </>
      }
    >
      <form id="admin-create-team-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <Field>
          <Label htmlFor="ct-captain">
            队长账号 <span className="text-ember">*</span>
          </Label>
          <Input
            id="ct-captain"
            maxLength={64}
            autoComplete="off"
            placeholder="用户 ID，或玩家用户名"
            className="font-mono text-[13px]"
            {...register("captain")}
          />
          <p className={cn("mt-1 font-mono text-[11px] leading-relaxed tracking-[0.1em]", captainHintTone)}>
            {captainHint}
          </p>
          <FieldError>{errors.captain?.message}</FieldError>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="ct-name">
              队名 <span className="text-ember">*</span>
            </Label>
            <Input
              id="ct-name"
              maxLength={24}
              autoComplete="off"
              placeholder="例如 Neon Wraiths"
              {...register("name")}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              仅英文字母，3-24 位
            </p>
            <FieldError>{errors.name?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="ct-tag">
              缩写 <span className="text-ember">*</span>
            </Label>
            <Input
              id="ct-tag"
              maxLength={5}
              autoComplete="off"
              placeholder="NEO"
              className="font-mono uppercase tracking-[0.3em]"
              {...register("tag")}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              2-5 位大写字母或数字，自动转大写
            </p>
            <FieldError>{errors.tag?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Controller
            control={control}
            name="logoUrl"
            render={({ field }) => (
              <ImageUpload
                kind="team-logo"
                label="队徽（可留空）"
                value={field.value}
                onChange={field.onChange}
                disabled={pending}
                hint="建议 1:1 正方形；这里定的队徽会直接进战队档案、排行榜与赛事记分表"
              />
            )}
          />
          <FieldError>{errors.logoUrl?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="ct-desc">简介（可留空）</Label>
          <Textarea
            id="ct-desc"
            maxLength={TEAM_DESC_MAX}
            placeholder="惯用打法、招人要求、领队联系方式……"
            className="min-h-20 text-[13px]"
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          建队会给队长发一条站内通知。该玩家如果已经在别的战队里，服务端会拒绝并说明队伍名。
        </p>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 编辑战队（资料 + 审核结论）                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 编辑态校验：只有「真的改了」的字段才按新口径校验。
 *
 * 为什么不能一律强校验：历史队名允许带空格（种子里的 "Neon Wraiths"）甚至中文，
 * 运营只想改简介时，队名原样提交会被 ^[A-Za-z]{3,24}$ 挡住 —— 那是把数据清洗
 * 变成了编辑的硬门槛。后端也是同一逻辑（同值不写库）。
 */
function editTeamSchema(team: TeamView | null) {
  const originalName = team?.name ?? "";
  const originalTag = (team?.tag ?? "").toUpperCase();
  return z.object({
    name: z
      .string()
      .trim()
      .refine((value) => value === originalName || TEAM_NAME_RE.test(value), TEAM_NAME_MSG),
    tag: z
      .string()
      .trim()
      .toUpperCase()
      .refine((value) => value === originalTag || TEAM_TAG_RE.test(value), TEAM_TAG_MSG),
    logoUrl: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || /^(https?:\/\/|\/)/i.test(value),
        "请输入 http(s) 开头的图片链接或站内路径",
      ),
    description: z.string().trim().max(TEAM_DESC_MAX, `战队简介最多 ${TEAM_DESC_MAX} 字`),
    verifyStatus: z.enum(VERIFY_VALUES),
    verifyNote: z.string().trim().max(VERIFY_NOTE_MAX, `审核备注最多 ${VERIFY_NOTE_MAX} 字`),
  });
}

type EditTeamValues = z.infer<ReturnType<typeof editTeamSchema>>;

function buildTeamDefaults(team: TeamView | null): EditTeamValues {
  return {
    name: team?.name ?? "",
    tag: (team?.tag ?? "").toUpperCase(),
    logoUrl: team?.logoUrl ?? "",
    description: team?.description ?? "",
    verifyStatus: team ? verifyStatusOf(team) : "none",
    verifyNote: team?.verifyNote ?? "",
  };
}

function EditTeamDialog({
  team,
  open,
  onOpenChange,
}: {
  team: TeamView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const schema = useMemo(() => editTeamSchema(team), [team]);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    control,
    formState: { errors },
  } = useForm<EditTeamValues>({
    resolver: zodResolver(schema),
    defaultValues: buildTeamDefaults(team),
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(buildTeamDefaults(team));
    // 只依赖 id：后台列表刷新会换掉 team 对象引用，那不该冲掉正在填的内容。
  }, [open, team?.id, reset]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; payload: Record<string, unknown> }) =>
      api.patch<TeamView>(`/admin/teams/${vars.id}`, vars.payload),
    onSuccess: (saved) => {
      toast.success(`「${saved.name}」已保存`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "保存失败");
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!team) return;
    // 只提交「真正变了」的字段：PATCH 语义下漏传等于不动，传同值会被后端丢掉，
    // 但把历史队名 / 缩写原样带上会先撞校验，白挨一个 400。
    const payload: Record<string, unknown> = {};
    const name = values.name.trim();
    const tag = values.tag.trim().toUpperCase();
    const logoUrl = values.logoUrl.trim();
    const description = values.description.trim();
    const verifyNote = values.verifyNote.trim();

    if (name !== team.name) payload.name = name;
    // 缩写按大写比较：库里可能是老的小写 tag，没动它就不该被「顺手」改掉。
    if (tag !== (team.tag ?? "").toUpperCase()) payload.tag = tag;
    if (logoUrl !== (team.logoUrl ?? "")) payload.logoUrl = logoUrl;
    if (description !== (team.description ?? "")) payload.description = description;
    if (verifyNote !== (team.verifyNote ?? "")) payload.verifyNote = verifyNote;
    if (values.verifyStatus !== verifyStatusOf(team)) payload.verifyStatus = values.verifyStatus;

    if (Object.keys(payload).length === 0) {
      toast.info("没有需要保存的改动");
      onOpenChange(false);
      return;
    }
    if (payload.verifyStatus === "rejected" && !verifyNote) {
      toast.error("驳回战队要写清理由，它会原样发给队长");
      return;
    }
    mutation.mutate({ id: team.id, payload });
  });

  const pending = mutation.isPending;
  const statusValue = watch("verifyStatus");
  const logoValue = (watch("logoUrl") ?? "").trim();
  const legacyName = Boolean(team && !TEAM_NAME_RE.test(team.name));

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑战队"
      description={team ? `${team.name} · ${team.tag || "无缩写"} · ${team.id.slice(0, 8)}` : undefined}
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="admin-edit-team-form" disabled={pending || !team}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
            {pending ? "保存中" : "保存修改"}
          </Button>
        </>
      }
    >
      <form id="admin-edit-team-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        {/* 复核块：队徽 + 行内信息——队徽是队长上传的图，复核时对着看。 */}
        {team ? (
          <div className="flex items-start gap-4 border border-line/70 bg-void/30 p-3">
            <TeamLogo src={team.logoUrl} name={team.name} size="lg" />
            <dl className="grid min-w-0 flex-1 gap-x-4 gap-y-1 text-[12px]">
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">缩写</dt>
                <dd className="min-w-0 truncate font-mono uppercase text-ink">{team.tag || "—"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">成员</dt>
                <dd className="min-w-0 truncate text-ink">{team.members?.length ?? 0} 人</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">简介</dt>
                <dd className="min-w-0 truncate text-ink">{team.description || "—"}</dd>
              </div>
            </dl>
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-name">队名</Label>
            <Input
              id="et-name"
              maxLength={24}
              autoComplete="off"
              {...register("name")}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              仅英文字母，3-24 位
            </p>
            <FieldError>{errors.name?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-tag">缩写</Label>
            <Input
              id="et-tag"
              maxLength={5}
              autoComplete="off"
              className="font-mono uppercase tracking-[0.3em]"
              {...register("tag")}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              2-5 位大写字母或数字
            </p>
            <FieldError>{errors.tag?.message}</FieldError>
          </Field>
        </div>

        {legacyName ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              历史队名「{team?.name}」不符合现在的命名口径。不改动这一栏就照旧保存；
              一旦修改，就必须改成 3-24 位纯英文字母。
            </span>
          </p>
        ) : null}

        <Field>
          <Controller
            control={control}
            name="logoUrl"
            render={({ field }) => (
              <ImageUpload
                kind="team-logo"
                label="队徽"
                value={field.value}
                onChange={field.onChange}
                disabled={pending}
                hint="清空后保存即移除队徽；单张不超过 2MB"
              />
            )}
          />
          <FieldError>{errors.logoUrl?.message}</FieldError>
          {/* ImageUpload 只负责上传，没有「清空」入口；而后端 PATCH 收空串等于移除队徽。
              这里补一个显式移除按钮，否则运营只能贴别的图覆盖，画错的队徽永远删不掉。 */}
          {logoValue ? (
            <div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-ember hover:bg-ember/10"
                onClick={() => setValue("logoUrl", "", { shouldDirty: true })}
              >
                <Trash2 className="h-3.5 w-3.5" />
                移除队徽
              </Button>
            </div>
          ) : null}
        </Field>

        <Field>
          <Label htmlFor="et-desc">简介</Label>
          <Textarea
            id="et-desc"
            maxLength={TEAM_DESC_MAX}
            className="min-h-20 text-[13px]"
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <div className="grid gap-4 border-t border-line/70 pt-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <Field>
            <Label htmlFor="et-verify">审核状态</Label>
            <Select id="et-verify" className="h-9 text-[13px]" {...register("verifyStatus")}>
              {VERIFY_VALUES.map((value) => (
                <option key={value} value={value}>
                  {VERIFY_META[value].label}
                </option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="et-verify-note">审核备注</Label>
            <Textarea
              id="et-verify-note"
              maxLength={VERIFY_NOTE_MAX}
              placeholder="驳回时必须写清原因，通过时可以留空"
              className="min-h-16 text-[13px]"
              {...register("verifyNote")}
            />
            <FieldError>{errors.verifyNote?.message}</FieldError>
          </Field>
        </div>

        <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          {statusValue === "approved"
            ? "改成「已通过」后这支队伍立刻可以报名；队长会收到一条通过通知。"
            : statusValue === "rejected"
              ? "改成「已驳回」后队伍不能报名，驳回理由会原样发给队长。"
              : statusValue === "pending"
                ? "改成「待审核」等于把队伍退回队列，队长会收到「资料待审核」通知。"
                : "「未提交」用于老数据兜底，一般不用手动设置。"}
        </p>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 快速审核（通过 / 驳回）                                                       */
/* -------------------------------------------------------------------------- */

function ReviewTeamDialog({
  team,
  decision,
  onOpenChange,
}: {
  team: TeamView | null;
  decision: "approved" | "rejected" | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");

  const open = Boolean(team && decision);
  const approve = decision === "approved";

  useEffect(() => {
    if (open) setNote("");
  }, [open, team?.id, decision]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; status: "approved" | "rejected"; note: string }) =>
      api.patch<TeamView>(`/admin/teams/${vars.id}`, {
        verifyStatus: vars.status,
        verifyNote: vars.note,
      }),
    onSuccess: (saved) => {
      toast.success(
        saved.verifyStatus === "approved"
          ? `「${saved.name}」已通过审核`
          : `「${saved.name}」已驳回，理由已发给队长`,
      );
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "审核失败");
    },
  });

  const pending = mutation.isPending;
  // 驳回必须给理由：后端有兜底文案「赛事组未填写理由」，但那是给接口脚本用的，
  // 运营点下去就应该能说清为什么 —— 队长只会拿到这一句话。
  const noteOk = approve || note.trim().length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={approve ? "通过战队审核" : "驳回战队审核"}
      description={team ? `${team.name} · ${team.tag || "无缩写"}` : undefined}
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant={approve ? "primary" : "danger"}
            type="button"
            disabled={pending || !team || !decision || !noteOk}
            onClick={() => {
              if (!team || !decision) return;
              mutation.mutate({ id: team.id, status: decision, note: note.trim() });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : approve ? (
              <Check className="h-4 w-4" />
            ) : (
              <ShieldX className="h-4 w-4" />
            )}
            {pending ? "提交中" : approve ? "确认通过" : "确认驳回"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={team?.logoUrl} name={team?.name ?? "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {team?.name ?? "——"}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {team?.tag || "无缩写"} · {verifyLabel(team)}
            </div>
          </div>
        </div>

        <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          {approve
            ? "通过后这支队伍可以报名赛事，队长会收到站内通知。备注会覆盖原有的驳回理由。"
            : "驳回后队伍不能报名，队长会收到一条带理由的通知，改好资料后可以重新提交。"}
        </p>

        <Field>
          <Label htmlFor="rv-note">
            审核备注{approve ? "（可选）" : "（必填）"}
          </Label>
          <Textarea
            id="rv-note"
            value={note}
            maxLength={VERIFY_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder={
              approve ? "例如：队名与缩写已核对，可以参赛。" : "例如：队徽与队名不符，请换成官方 Logo 后重新提交。"
            }
            className="min-h-20 text-[13px]"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>会随站内通知一并发给队长</span>
            <span className="tabular-nums">
              {note.trim().length}/{VERIFY_NOTE_MAX}
            </span>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 删除战队                                                                    */
/* -------------------------------------------------------------------------- */

function DeleteTeamDialog({
  team,
  open,
  onOpenChange,
}: {
  team: TeamView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/teams/${id}`),
    onSuccess: () => {
      toast.success(`「${team?.name ?? "战队"}」已删除，相关报名与成绩一并清除`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "删除失败");
    },
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="删除战队"
      description="不可撤销，服务端会先清子表再删主表。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !team}
            onClick={() => {
              if (team) mutation.mutate(team.id);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : "确认删除"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={team?.logoUrl} name={team?.name ?? "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {team?.name ?? "——"}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {team?.tag || "无缩写"} · {team?.memberCount ?? 0} 人
            </div>
          </div>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">确定删除这支战队？以下数据会被一并清除：</p>
        <ul className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <li>· 全部战队成员（队长与队员都恢复自由身）</li>
          <li>· 转会邀请与转会记录</li>
          <li>· 赛事报名、跳点选择与单局成绩</li>
        </ul>
        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>删除后成绩不可恢复，赛季积分榜会少掉这支队伍的历史战绩。只想让队伍先别报名，请改审核状态。</span>
        </p>
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 批量删除                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 底部批量条：固定贴底，长列表翻到哪儿都能直接删。
 * z-40 压在页面内容上、低于弹窗的 z-50，二次确认层不会被这条挡住。
 */
function BulkSelectionBar({
  count,
  onDelete,
  onCancel,
}: {
  count: number;
  onDelete: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 border border-ember/40 bg-panel/95 px-3.5 py-2.5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9)] backdrop-blur">
      <Meta className="flex items-center gap-1.5">
        <ListChecks className="h-3.5 w-3.5 text-ember" />
        已选 <span className="text-ink tabular-nums">{count}</span> 项
      </Meta>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button variant="danger" size="sm" onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5" />
          批量删除
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          <X className="h-3.5 w-3.5" />
          取消
        </Button>
      </div>
    </div>
  );
}

function BulkDeleteTeamsDialog({
  teams,
  open,
  onOpenChange,
  onResult,
}: {
  teams: TeamView[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 把成功/失败结果交回页面：成功项从选中集合移除，失败项留下可重试。 */
  onResult: (result: BulkDeleteResult) => void;
}) {
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<BulkDeleteResult | null>(null);

  useEffect(() => {
    if (open) setOutcome(null);
  }, [open]);

  const mutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<BulkDeleteResult>("/admin/bulk-delete", { resource: "teams", ids }),
    onSuccess: (result) => {
      setOutcome(result);
      onResult(result);
      // 删队会连带成员、报名与用户页的「战队」列，相关列表一起刷新。
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      if (result.failed === 0) {
        toast.success(`成功 ${result.deleted}，失败 0`);
        onOpenChange(false);
        return;
      }
      const failures = result.results.filter((item) => !item.ok);
      // toast 只列前 12 条完整 id；更多失败项在弹窗结果区里逐条列出，避免 toast 撑爆。
      const listed = failures
        .slice(0, 12)
        .map((item) => `${item.id} · ${item.error || "未知原因"}`)
        .join("；");
      const more = failures.length > 12 ? `；…等 ${failures.length} 项，完整列表见弹窗` : "";
      toast.error(`成功 ${result.deleted}，失败 ${result.failed}`, {
        description: `${listed}${more}`,
        duration: 15_000,
      });
    },
    onError: (error) => {
      toast.error((error as Error).message || "批量删除失败");
    },
  });

  const pending = mutation.isPending;
  const count = teams.length;
  const failures = outcome?.results.filter((item) => !item.ok) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 请求进行中不许关窗，否则运营看不到逐条结果。
        if (!next && pending) return;
        onOpenChange(next);
      }}
      title={`批量删除战队（${count} 支）`}
      description="不可撤销；服务端逐条判定，失败项会原样保留。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            {failures.length > 0 ? "关闭" : "取消"}
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || count === 0}
            onClick={() => mutation.mutate(teams.map((team) => team.id))}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : `确认删除 ${count} 支`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">批量目标</div>
          <p className="mt-1 text-[13px] text-ink">
            将对 <span className="font-mono tabular-nums">{count}</span> 支战队执行删除
          </p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {teams.slice(0, 8).map((team) => (
              <li
                key={team.id}
                className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {team.name}
              </li>
            ))}
            {count > 8 ? (
              <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">…等 {count} 支</li>
            ) : null}
          </ul>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">删除战队会连同这些数据一起清掉：</p>
        <ul className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <li>· 全部战队成员（队长与队员都恢复自由身）</li>
          <li>· 转会邀请与转会记录</li>
          <li>· 赛事报名、跳点选择与单局成绩</li>
        </ul>
        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            删除后成绩不可恢复，赛季积分榜会少掉这支队伍的历史战绩。只想让队伍先别报名，请改审核状态而不是删队。
          </span>
        </p>

        {outcome && failures.length > 0 ? (
          <div className="space-y-1.5 border border-ember/40 bg-ember/10 px-3 py-2.5">
            <div className="font-display text-[13px] font-semibold text-ink">
              成功 {outcome.deleted}，失败 {outcome.failed}
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {failures.map((item) => (
                <li
                  key={item.id}
                  className="break-words font-mono text-[11px] leading-relaxed text-ember"
                >
                  {item.id} · {item.error || "未知原因"}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 列表页                                                                      */
/* -------------------------------------------------------------------------- */

export default function Teams() {
  const [searchParams] = useSearchParams();
  // 档案链接「?q=队名」进来时，搜索框与首轮查询都用它预填——search 是输入框受控值，
  // keyword 是防抖后的查询键；两者同源 init，否则防抖 effect 会把 keyword 打回空。
  const [search, setSearch] = useState(searchParams.get("q") ?? "");
  const [keyword, setKeyword] = useState(searchParams.get("q") ?? "");
  const [verifyFilter, setVerifyFilter] = useState<string>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<TeamView | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{
    team: TeamView;
    decision: "approved" | "rejected";
  } | null>(null);
  const [deleting, setDeleting] = useState<TeamView | null>(null);
  // 停用 / 恢复的两段确认：第一击只记下「哪一行在确认中」，第二击才发请求。
  // 存 id 而不是整行：列表刷新会换掉行对象，id 才是稳定标识（同 selectedIds）。
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // 多选集合只存 id：列表刷新会换掉行对象，id 才是稳定标识。
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const teamsQuery = useQuery({
    // limit 拉到 200（后端上限）：审核筛选在本地做，取不全的话计数会骗人。
    // 波 P27：verify 筛选同时下推给后端（?verify=）——本地那层保留做双保险，
    // 但服务端先过滤后，200 条的取数窗口不再被无关状态的队挤爆。
    queryKey: qk.admin("teams", `${keyword}|${verifyFilter}|200`),
    queryFn: () =>
      api.get<{ items: TeamView[] }>(
        `/admin/teams?limit=200${keyword ? `&q=${encodeURIComponent(keyword)}` : ""}${verifyFilter !== "all" ? `&verify=${verifyFilter}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  const teams = teamsQuery.data?.items ?? [];

  const queryClient = useQueryClient();

  /**
   * 停用 / 恢复战队：POST /admin/teams/:id/suspend|resume。
   * 停用只冻结对外动作（发邀请 / 发转会邀请 / 接受入队 / 报名一律 409），后台不受限；
   * 两段确认模式照 Admins.tsx：第一击 setConfirmId，第二击才发请求。
   */
  const statusMutation = useMutation({
    mutationFn: async ({ id, suspend }: { id: string; suspend: boolean }) => {
      await api.post<unknown>(
        `/admin/teams/${encodeURIComponent(id)}/${suspend ? "suspend" : "resume"}`,
      );
      return { id, suspend };
    },
    onSuccess: ({ id, suspend }) => {
      const row = teams.find((item) => item.id === id);
      toast.success(suspend ? "战队已停用" : "战队已恢复", {
        description: suspend
          ? `「${row?.name ?? ""}」停用期间不能发邀请、收队员、报名，后台照常管理。`
          : `「${row?.name ?? ""}」已恢复，可以发邀请、收队员、报名。`,
      });
      setConfirmId(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
    },
    onError: (error) => {
      setConfirmId(null);
      toast.error((error as Error).message || "操作失败");
    },
  });

  const counts = useMemo(() => {
    const total: Record<VerifyStatus, number> = { none: 0, pending: 0, approved: 0, rejected: 0 };
    for (const team of teams) total[verifyStatusOf(team)] += 1;
    return total;
  }, [teams]);

  const filtered = useMemo(
    () => (verifyFilter === "all" ? teams : teams.filter((team) => verifyStatusOf(team) === verifyFilter)),
    [teams, verifyFilter],
  );

  // 客户端分页：列表一次拉全（后端上限 200），分页只切渲染窗口；
  // 搜索词 / 审核筛选 / 每页条数任一变化都回到第一页。
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [keyword, verifyFilter, pageSize]);
  const paged = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  const memberTotal = teams.reduce((sum, team) => sum + (team.memberCount ?? 0), 0);
  const filtersActive = keyword !== "" || verifyFilter !== "all";

  const selectedTeams = useMemo(
    () => filtered.filter((team) => selectedIds.has(team.id)),
    [filtered, selectedIds],
  );
  const allSelected = filtered.length > 0 && selectedTeams.length === filtered.length;
  const someSelected = selectedTeams.length > 0 && !allSelected;

  // 选中集合始终收敛到当前可见行：筛选一变就剔掉看不见的队伍，
  // 免得批量删除作用到运营已经看不到的战队上。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(filtered.map((team) => team.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visible.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [filtered]);

  // checkbox 的 indeterminate 只能走 DOM 属性，React 没有对应 prop。
  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const toggleTeam = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllTeams = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) filtered.forEach((team) => next.delete(team.id));
      else filtered.forEach((team) => next.add(team.id));
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const resetFilters = () => {
    setSearch("");
    setVerifyFilter("all");
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / teams"
        title="战队管理"
        description="按队名 / 缩写检索，改资料、审资料、停用 / 恢复、删队都在这一页；队名点开是前台战队主页。停用后这支队不能发邀请、收队员、报名，后台管理不受限。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{teams.length}</span> 支 · 待审{" "}
              <span className="text-ink">{counts.pending}</span> · 成员{" "}
              <span className="text-ink">{memberTotal}</span> 人
            </Meta>
            <Button variant="outline" size="sm" onClick={() => void teamsQuery.refetch()} disabled={teamsQuery.isFetching}>
              <RefreshCw className={cn("h-3.5 w-3.5", teamsQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              新建战队
            </Button>
          </>
        }
      />

      <AdminStatsStrip variant="tournaments" />

      <Panel>
        <Toolbar>
          <ToolbarField label="搜索" htmlFor="team-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="team-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索队名 / 缩写"
                aria-label="搜索战队"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>

          <ToolbarField label="审核状态" htmlFor="team-verify-filter" className="w-32">
            <Select
              id="team-verify-filter"
              value={verifyFilter}
              onChange={(event) => setVerifyFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              {VERIFY_FILTERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          {filtersActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : null}

          <Meta className="ml-auto">
            命中 <span className="text-ink">{filtered.length}</span>
            {keyword ? ` · q=${keyword}` : ""}
          </Meta>
        </Toolbar>

        {teamsQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="战队列表加载失败"
              message={(teamsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void teamsQuery.refetch()}
            />
          </div>
        ) : null}

        {teamsQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={UsersRound}
              title={filtersActive ? "没有匹配的战队" : "还没有战队"}
              hint={
                filtersActive
                  ? "换个关键词，或把审核状态筛选清掉。"
                  : "玩家组队后这里会出现记录；线下报名表收来的队伍可以用「新建战队」代建。"
              }
              action={
                filtersActive ? (
                  <Button size="sm" variant="outline" onClick={resetFilters}>
                    清除筛选
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                    <Plus className="h-3.5 w-3.5" />
                    新建战队
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1160px]">
            <THead>
              <TH className="w-10">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={allSelected}
                  disabled={teamsQuery.isFetching || filtered.length === 0}
                  onChange={toggleAllTeams}
                  aria-label="全选当前战队列表"
                  className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                />
              </TH>
              <TH className="w-[28%]">战队</TH>
              <TH className="w-20">Tag</TH>
              <TH className="w-16">人数</TH>
              <TH className="w-[16%]">队长</TH>
              <TH className="w-[13rem]">审核状态</TH>
              <TH className="w-36 max-[1365px]:hidden">创建时间</TH>
              <TH className="w-[13.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {paged.map((team) => {
                const captain = captainOf(team);
                const status = verifyStatusOf(team);
                // 停用只在 suspended 时画徽章（active 不占列）：绝大多数队都是
                // 正常的，每行挂一个「正常」徽章只会把真正要看的信号淹掉。
                const suspended = team.status === "suspended";
                return (
                  <TR key={team.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(team.id)}
                        onChange={() => toggleTeam(team.id)}
                        aria-label={`选择 ${team.name}`}
                        className="h-3.5 w-3.5 cursor-pointer accent-ember"
                      />
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2.5">
                        <TeamLogo src={team.logoUrl} name={team.name} size="sm" />
                        <div className="min-w-0">
                          <a
                            href={teamHref(team.id)}
                            target="_blank"
                            rel="noreferrer"
                            className="group inline-flex items-center gap-1 font-medium text-ink transition-colors hover:text-ember"
                            title={`在新标签打开 /teams/${team.id}`}
                          >
                            <span className="truncate">{team.name}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 text-muted transition-colors group-hover:text-ember" />
                          </a>
                          {/* 停用徽章：只在 suspended 时出现，active 不占列 ——
                              绝大多数队是正常的，每行挂个「正常」只会淹掉信号。 */}
                          {suspended ? (
                            <Badge
                              tone="ember"
                              title={
                                team.suspendedAt
                                  ? `停用于 ${formatDateTime(team.suspendedAt)}`
                                  : undefined
                              }
                            >
                              <ShieldX className="h-3 w-3" />
                              停用
                            </Badge>
                          ) : null}
                          {team.description ? (
                            <div className="max-w-[16rem] truncate text-[12px] text-muted">
                              {team.description}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </TD>
                    <TD>
                      <span className="border border-line bg-void/50 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                        {team.tag || "——"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-ink">
                      {team.memberCount}
                      <span className="ml-1 text-[11px] text-muted">人</span>
                      {/* 波 P19.1：生效中的雇佣兵单独标出来——人数列原来只有一个总数，
                          看名单时还得点开才知道里面有没有买来的火力。 */}
                      {team.mercenaryCount ? (
                        <span
                          className="ml-1.5 text-[11px] text-ember"
                          title="含生效中的雇佣兵（最多 2 人计入报名）"
                        >
                          · 含 {team.mercenaryCount} 佣兵
                        </span>
                      ) : null}
                    </TD>
                    <TD>
                      {captain ? (
                        <div className="flex items-center gap-1.5">
                          <ShieldHalf className="h-3 w-3 shrink-0 text-flare" />
                          <span className="truncate text-ink">{captain.username}</span>
                          {captain.eaId ? (
                            <span className="truncate font-mono text-[11px] text-muted">
                              {captain.eaId}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-muted">未指派</span>
                      )}
                    </TD>
                    <TD>
                      <VerifyBadge status={status} note={team.verifyNote} />
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(team.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          title="编辑资料 / 审核结论"
                          aria-label={`编辑 ${team.name}`}
                          onClick={() => setEditing(team)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "approved" ? "text-muted/50" : "text-success hover:bg-success/10",
                          )}
                          title={status === "approved" ? "已经是已通过状态" : `通过 ${team.name} 的审核`}
                          aria-label={`通过 ${team.name} 的审核`}
                          disabled={status === "approved"}
                          onClick={() => setReviewTarget({ team, decision: "approved" })}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "rejected" ? "text-muted/50" : "text-ember hover:bg-ember/10",
                          )}
                          title={status === "rejected" ? "已经是已驳回状态" : `驳回 ${team.name} 的审核`}
                          aria-label={`驳回 ${team.name} 的审核`}
                          disabled={status === "rejected"}
                          onClick={() => setReviewTarget({ team, decision: "rejected" })}
                        >
                          <ShieldX className="h-3.5 w-3.5" />
                        </Button>
                        {/* 停用 / 恢复：两段确认，第二击才发请求（照 Admins.tsx 的账号停用）。
                            停用冻结对外动作（发邀请 / 发转会邀请 / 接受入队 / 报名全 409），后台不受限。 */}
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            "h-8 gap-1 px-2 text-[12px]",
                            suspended ? "text-ion hover:bg-ion/10" : "text-ember hover:bg-ember/10",
                          )}
                          title={
                            suspended
                              ? `恢复 ${team.name}：恢复后可以发邀请、收队员、报名`
                              : `停用 ${team.name}：停用后不能发邀请、收队员、报名，后台照常管理`
                          }
                          disabled={statusMutation.isPending}
                          onClick={() => {
                            if (confirmId !== team.id) {
                              setConfirmId(team.id);
                              return;
                            }
                            statusMutation.mutate({ id: team.id, suspend: !suspended });
                          }}
                        >
                          {statusMutation.isPending && statusMutation.variables?.id === team.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : suspended ? (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          ) : (
                            <ShieldX className="h-3.5 w-3.5" />
                          )}
                          {confirmId === team.id
                            ? suspended
                              ? "确认恢复"
                              : "确认停用"
                            : suspended
                              ? "恢复"
                              : "停用"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-ember hover:bg-ember/10"
                          title={`删除 ${team.name}`}
                          aria-label={`删除 ${team.name}`}
                          onClick={() => setDeleting(team)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <Pager
          total={filtered.length}
          page={page}
          pageSize={pageSize}
          onPage={setPage}
          onPageSize={setPageSize}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            GET/POST /api/admin/teams · PATCH/DELETE /api/admin/teams/:id · 停用/恢复走
            teams/:id/suspend|resume · 批量走 /admin/bulk-delete
          </Meta>
          <Meta className="tabular-nums">
            显示 {filtered.length} 支 · 已通过 {counts.approved} · 待审 {counts.pending} · 驳回{" "}
            {counts.rejected}
          </Meta>
        </div>
      </Panel>

      {selectedTeams.length > 0 ? (
        <BulkSelectionBar
          count={selectedTeams.length}
          onDelete={() => setBulkOpen(true)}
          onCancel={clearSelection}
        />
      ) : null}

      <BulkDeleteTeamsDialog
        teams={selectedTeams}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onResult={(result) => {
          // 只把失败的留在选中集合里：成功的战队已经删掉，再勾着只会报「不存在」。
          setSelectedIds(new Set(result.results.filter((item) => !item.ok).map((item) => item.id)));
        }}
      />

      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} />

      <EditTeamDialog
        open={editing !== null}
        team={editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      />

      <ReviewTeamDialog
        team={reviewTarget?.team ?? null}
        decision={reviewTarget?.decision ?? null}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null);
        }}
      />

      <DeleteTeamDialog
        open={deleting !== null}
        team={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      />
    </div>
  );
}

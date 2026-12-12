import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  CalendarClock,
  ClipboardList,
  Copy,
  Crown,
  ExternalLink,
  ListChecks,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Swords,
  Trash2,
  TriangleAlert,
  Trophy,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { TeamLogo, TournamentStatusBadge } from "@/components/hud";
import { ScoreEntryPanel } from "@/features/admin/ScoreEntryPanel";
import {
  TOURNAMENT_KINDS,
  TOURNAMENT_MODES,
  tournamentKindLabel,
  tournamentKindTone,
  tournamentModeBadge,
  tournamentModeDefaultTeams,
  tournamentModeMeta,
  tournamentModeTeamCap,
} from "@/features/applications/meta";
import { DROP_MODES } from "@/features/drop/modes";
import { api, qk } from "@/lib/api";
import { formatDateTime, statusLabel } from "@/lib/format";
import { APEX_MAPS } from "@/lib/maps";
import type {
  BulkDeleteResult,
  DropMode,
  TournamentKind,
  TournamentMode,
  TournamentStatus,
  TournamentView,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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

/** 后端 TournamentView 带 division / mercenaryEnabled / scoringMode，前端 types.ts 还没同步 —— 本地补一层，不改公共类型。 */
type AdminTournament = TournamentView & {
  division?: string;
  mercenaryEnabled?: boolean;
  scoringMode?: ScoringMode | string;
  /** 后端给的中文名（ALGS 积分 / ELO 名次分），列表徽章优先用它。 */
  scoringModeLabel?: string;
};

/** 计分模式：ALGS 积分 / ELO 名次分（与后端 model.Tournament.ScoringMode 对齐）。 */
type ScoringMode = "algs" | "elo";

/**
 * 计分模式的展示与说明。
 *
 * 为什么放在页面里而不是 features/applications/meta：那个模块都是「来源 / 模式」的
 * 建赛元数据，本任务的改动范围只覆盖后台建赛与列表，先在用到的两个页面各放一份，
 * 等 types.ts 补上 scoringMode 再统一收敛。
 */
const SCORING_MODES = [
  {
    value: "algs",
    label: "ALGS 积分",
    tone: "ion" as const,
    hint: "名次分 + 击杀分累计；同分按单局最高分等顺位决定名次。",
  },
  {
    value: "elo",
    label: "ELO 名次分",
    tone: "flare" as const,
    hint: "按队伍主力平均 Elo 排序，逐局按名次结算个人评分。",
  },
] as const;

/** 未知取值按 ALGS：老赛事落库时没有 scoringMode 字段，不能显示成空徽章。 */
function normalizeScoringMode(raw: unknown): ScoringMode {
  return String(raw ?? "").trim().toLowerCase() === "elo" ? "elo" : "algs";
}

function scoringModeMeta(raw: unknown): (typeof SCORING_MODES)[number] {
  const mode = normalizeScoringMode(raw);
  return SCORING_MODES.find((item) => item.value === mode) ?? SCORING_MODES[0];
}

interface TournamentListPayload {
  items?: AdminTournament[];
}

/** 后端返回 { items }，同时兼容直接给数组。 */
async function fetchAdminTournaments(): Promise<AdminTournament[]> {
  const payload = await api.get<TournamentListPayload | AdminTournament[]>("/admin/tournaments");
  if (Array.isArray(payload)) return payload;
  return payload?.items ?? [];
}

const DIVISION_LABELS: Record<string, string> = {
  elite: "精英组",
  challenger: "挑战者组",
  rookie: "新人组",
};

const DIVISION_TEXT: Record<string, string> = {
  elite: "text-ember",
  challenger: "text-flare",
  rookie: "text-ion",
};

/** 三个内置组别：下拉里各占一行；其余值一律走「自定义组别」输入框。 */
const BUILTIN_DIVISIONS = ["elite", "challenger", "rookie"] as const;
type BuiltinDivision = (typeof BUILTIN_DIVISIONS)[number];

/**
 * 下拉里的自定义占位值：真实组别取旁边输入框的内容。
 * 为什么不用空串：空串会撞上「没选」的语义，回填时也分不清是漏填还是自定义。
 */
const CUSTOM_DIVISION_OPTION = "__custom__";
const DIVISION_SELECT_VALUES = [...BUILTIN_DIVISIONS, CUSTOM_DIVISION_OPTION] as const;
type DivisionSelectValue = (typeof DIVISION_SELECT_VALUES)[number];

/**
 * 与后端 model.Division.Valid 对齐：2-24 位小写字母 / 数字 / 中划线，
 * 且首字符不能是中划线（否则生成 URL 与筛选参数时会以 - 开头，容易被当成负数或空值）。
 */
const CUSTOM_DIVISION_PATTERN = /^[a-z0-9][a-z0-9-]{1,23}$/;

function isBuiltinDivision(value: string): value is BuiltinDivision {
  return (BUILTIN_DIVISIONS as readonly string[]).includes(value);
}

/** 组别提交值：选「自定义」时取输入值，否则取内置组别。 */
function resolveDivision(select: DivisionSelectValue, custom: string): string {
  return select === CUSTOM_DIVISION_OPTION ? custom.trim() : select;
}

/** 编辑回填：库里的组别不在三个内置值里，就自动切到「自定义」并回填输入框。 */
function divisionSelectOf(division: string): DivisionSelectValue {
  return isBuiltinDivision(division) ? division : CUSTOM_DIVISION_OPTION;
}

function divisionLabel(division?: string | null): string {
  if (!division) return "未分组";
  return DIVISION_LABELS[division] ?? division;
}

/** 后端 PATCH 只接受这几种状态（draft 不在可写集合里）。 */
const PATCHABLE_STATUSES: { value: TournamentStatus; label: string }[] = [
  { value: "registering", label: "报名中" },
  { value: "checkin", label: "签到中" },
  { value: "ongoing", label: "进行中" },
  { value: "finished", label: "已结束" },
  { value: "cancelled", label: "已取消" },
];

function isPatchableStatus(status: TournamentStatus): boolean {
  return PATCHABLE_STATUSES.some((item) => item.value === status);
}

function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    "-",
    pad(date.getMonth() + 1),
    "-",
    pad(date.getDate()),
    "T",
    pad(date.getHours()),
    ":",
    pad(date.getMinutes()),
  ].join("");
}

const startsAtField = z
  .string()
  .min(1, "请选择开赛时间")
  .refine((value) => !Number.isNaN(new Date(value).getTime()), "开赛时间格式无效")
  .refine(
    (value) => new Date(value).getTime() > Date.now() + 9 * 60 * 1000,
    "开赛时间至少需在 10 分钟之后",
  );

/**
 * 每队人数固定 3 人（不是可配项）：本产品所有模式都是 3 人小队，
 * 后端 normalizeTournamentTeamSize 也拒绝其它值，前端只保留静态展示文案。
 */
const LOCKED_TEAM_SIZE = 3;

/** 积分制默认总局数：新建与「赛点制切回积分制」都用这个值。 */
const DEFAULT_TOTAL_MATCHES = 6;

/**
 * 队伍上限还要按模式封顶：竞技场 ≤2、娱乐 ≤4、大逃杀 ≤20。
 * 为什么放 superRefine 而不是 z.number().max()：max 在 schema 构建时就固定，
 * 这里的上限要跟着用户实时选的模式走，只能按值校验，报错挂回 maxTeams 字段。
 */
function capMaxTeamsByMode(
  values: { mode: TournamentMode; maxTeams: number },
  ctx: z.RefinementCtx,
) {
  const cap = tournamentModeTeamCap(values.mode);
  if (values.maxTeams > cap) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxTeams"],
      message: `${tournamentModeMeta(values.mode).label}最多 ${cap} 支队`,
    });
  }
}

/**
 * 总局数只在积分制下存在：赛点制什么时候封盘由赛点门槛决定，
 * 总局数没有意义，所以赛点制下前端既不显示、也不提交这个字段。
 * 必填也在这里按赛点/积分判断 —— z.number().min(1) 在字段被隐藏后会一直报错。
 */
function requireTotalMatchesWhenPoints(
  values: { format: "points" | "match_point"; totalMatches?: number },
  ctx: z.RefinementCtx,
) {
  if (values.format !== "points") return;
  if (typeof values.totalMatches !== "number" || !Number.isFinite(values.totalMatches)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["totalMatches"],
      message: "请填写总局数",
    });
  }
}

/** 选了「自定义」就必须给出合法组别，否则提交 400 且报错看不清是哪一项。 */
function requireCustomDivision(
  values: { division: DivisionSelectValue; customDivision: string },
  ctx: z.RefinementCtx,
) {
  if (values.division !== CUSTOM_DIVISION_OPTION) return;
  if (!CUSTOM_DIVISION_PATTERN.test(values.customDivision.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["customDivision"],
      message: "自定义组别需 2-24 位小写字母 / 数字 / 中划线，且不能以中划线开头",
    });
  }
}

const createSchema = z
  .object({
    title: z.string().trim().min(4, "标题至少 4 个字符").max(60, "标题最多 60 个字符"),
    description: z.string().trim().max(400, "说明最多 400 字"),
    startsAt: startsAtField,
    kind: z.enum(["official", "community"]),
    mode: z.enum(["battle_royale", "casual", "arena"]),
    maxTeams: z
      .number({ invalid_type_error: "请填写队伍上限" })
      .int("队伍上限必须是整数")
      .min(2, "至少 2 支队伍")
      .max(20, "最多 20 支队伍"),
    format: z.enum(["points", "match_point"]),
    /** 计分模式：ALGS 积分 / ELO 名次分；决定积分榜按总分还是平均 Elo 排。 */
    scoringMode: z.enum(["algs", "elo"]),
    division: z.enum(DIVISION_SELECT_VALUES),
    customDivision: z.string().trim().max(24, "自定义组别最多 24 个字符"),
    /** 雇佣兵开关：只影响报名校验，建赛时一次定死。 */
    mercenaryEnabled: z.boolean(),
    matchPointThreshold: z
      .number({ invalid_type_error: "请填写赛点门槛" })
      .int("赛点门槛必须是整数")
      .min(10, "赛点门槛至少 10 分")
      .max(200, "赛点门槛最多 200 分"),
    /** 只有积分制才提交；赛点制下字段隐藏，必填在 superRefine 里按赛制判断。 */
    totalMatches: z
      .number({ invalid_type_error: "请填写总局数" })
      .int("总局数必须是整数")
      .min(1, "至少 1 局")
      .max(20, "最多 20 局")
      .optional(),
    roomCode: z.string().trim().max(40, "房间码最多 40 个字符"),
  })
  .superRefine((values, ctx) => {
    capMaxTeamsByMode(values, ctx);
    requireTotalMatchesWhenPoints(values, ctx);
    requireCustomDivision(values, ctx);
  });

type CreateValues = z.infer<typeof createSchema>;

const editSchema = z
  .object({
    title: z.string().trim().min(4, "标题至少 4 个字符").max(60, "标题最多 60 个字符"),
    description: z.string().trim().max(400, "说明最多 400 字"),
    format: z.enum(["points", "match_point"]),
    /** 计分模式只在编辑里可改：建错了还能补救，但已经结算过的赛事改它会让历史口径对不上。 */
    scoringMode: z.enum(["algs", "elo"]),
    division: z.enum(DIVISION_SELECT_VALUES),
    customDivision: z.string().trim().max(24, "自定义组别最多 24 个字符"),
    mercenaryEnabled: z.boolean(),
    kind: z.enum(["official", "community"]),
    mode: z.enum(["battle_royale", "casual", "arena"]),
    maxTeams: z
      .number({ invalid_type_error: "请填写队伍上限" })
      .int("队伍上限必须是整数")
      .min(2, "至少 2 支队伍")
      .max(20, "最多 20 支队伍"),
    startsAt: z
      .string()
      .min(1, "请选择开赛时间")
      .refine((value) => !Number.isNaN(new Date(value).getTime()), "开赛时间格式无效"),
    roomCode: z.string().trim().max(40, "房间码最多 40 个字符"),
    totalMatches: z
      .number({ invalid_type_error: "请填写总局数" })
      .int("总局数必须是整数")
      .min(1, "至少 1 局")
      .max(20, "最多 20 局")
      .optional(),
    matchPointThreshold: z
      .number({ invalid_type_error: "请填写赛点门槛" })
      .int("赛点门槛必须是整数")
      .min(10, "赛点门槛至少 10 分")
      .max(200, "赛点门槛最多 200 分"),
    /** 空串 = 不改变状态（草稿不能写回 draft，接口也不接受）。 */
    status: z.enum(["", "registering", "checkin", "ongoing", "finished", "cancelled"]),
    // 跳点板：地图与选点模式都落库，改模式会清空旧顺位（后端行为）。
    dropMap: z.string().min(1, "请选择跳点地图"),
    dropMode: z.enum(["random", "algs", "weak"]),
  })
  .superRefine((values, ctx) => {
    capMaxTeamsByMode(values, ctx);
    requireTotalMatchesWhenPoints(values, ctx);
    requireCustomDivision(values, ctx);
  });

type EditValues = z.infer<typeof editSchema>;

/**
 * 复制赛事只让改两件事：新标题与开赛时间。
 * 为什么单独一套 schema：复制不需要编辑页那十几个字段，字段越少越不容易在
 * 「原赛事已开赛 / 已结束」这类状态下被无关校验挡住。
 */
const cloneSchema = z.object({
  title: z.string().trim().min(4, "标题至少 4 个字符").max(60, "标题最多 60 个字符"),
  startsAt: startsAtField,
});

type CloneValues = z.infer<typeof cloneSchema>;

const CLONE_SUFFIX = "（副本）";
/** 复制出来的赛事默认一周后开赛，别跟原赛事挤同一场。 */
const CLONE_START_OFFSET_MS = 7 * 24 * 60 * 60 * 1000;

function buildCloneDefaults(tournament: AdminTournament | null): CloneValues {
  const base = tournament?.title?.trim() ?? "";
  // 标题上限 60 字符：加后缀前先截断原名，否则预填就超长、一点提交就报校验错
  const title = base ? `${base.slice(0, 60 - CLONE_SUFFIX.length)}${CLONE_SUFFIX}` : "";
  return {
    title,
    startsAt: toLocalInput(new Date(Date.now() + CLONE_START_OFFSET_MS)),
  };
}

/** 编辑前的原值快照：保存时只提交真正改动过的字段。 */
interface EditSnapshot {
  title: string;
  description: string;
  format: string;
  scoringMode: string;
  division: string;
  kind: string;
  mode: string;
  mercenaryEnabled: boolean;
  maxTeams: number;
  startsAtLocal: string;
  totalMatches: number;
  matchPointThreshold: number;
  status: string;
  dropMap: string;
  dropMode: string;
}

function snapshotOf(tournament: AdminTournament | null): EditSnapshot {
  const division = (tournament?.division ?? "challenger") as string;
  return {
    title: tournament?.title ?? "",
    description: tournament?.description ?? "",
    format: tournament?.format ?? "match_point",
    // 老赛事没有 scoringMode 字段：按 ALGS 回填，不改就是「没动过」
    scoringMode: normalizeScoringMode(tournament?.scoringMode),
    division,
    // 老赛事（改造前落库）没有 kind/mode 字段，按接口默认值兜底：
    // 社区 + 大逃杀，和创建接口的默认值一致。
    kind: tournament?.kind ?? "community",
    mode: tournament?.mode ?? "battle_royale",
    mercenaryEnabled: tournament?.mercenaryEnabled ?? false,
    maxTeams: tournament?.maxTeams ?? 20,
    startsAtLocal: tournament?.startsAt ? toLocalInput(new Date(tournament.startsAt)) : "",
    totalMatches: tournament?.totalMatches ?? DEFAULT_TOTAL_MATCHES,
    matchPointThreshold: tournament?.matchPointThreshold ?? 50,
    status: tournament?.status ?? "registering",
    dropMap: tournament?.dropMap || "worlds-edge",
    dropMode: tournament?.dropMode || "random",
  };
}

function buildCreateDefaults(): CreateValues {
  return {
    title: "",
    description: "",
    startsAt: toLocalInput(new Date(Date.now() + 24 * 60 * 60 * 1000)),
    // 后台是官方控制台，默认建官方赛；社区赛走办赛申请流程，也能在这里手动改。
    kind: "official",
    mode: "battle_royale",
    maxTeams: tournamentModeDefaultTeams("battle_royale"),
    format: "match_point",
    // 默认 ALGS：绝大多数赛事按名次分结算，ELO 要主办方专门选
    scoringMode: "algs",
    division: "challenger",
    customDivision: "",
    mercenaryEnabled: false,
    matchPointThreshold: 50,
    totalMatches: DEFAULT_TOTAL_MATCHES,
    roomCode: "",
  };
}

function buildEditDefaults(tournament: AdminTournament | null): EditValues {
  const snapshot = snapshotOf(tournament);
  const status = tournament?.status;
  return {
    title: snapshot.title,
    description: snapshot.description,
    format: snapshot.format === "points" ? "points" : "match_point",
    scoringMode: normalizeScoringMode(snapshot.scoringMode),
    // 库里是自定义组别时，下拉自动切到「自定义」并把原值回填进输入框。
    division: divisionSelectOf(snapshot.division),
    customDivision: isBuiltinDivision(snapshot.division) ? "" : snapshot.division,
    mercenaryEnabled: snapshot.mercenaryEnabled,
    kind: snapshot.kind === "official" ? "official" : "community",
    mode: (["battle_royale", "casual", "arena"].includes(snapshot.mode)
      ? snapshot.mode
      : "battle_royale") as TournamentMode,
    maxTeams: snapshot.maxTeams,
    startsAt: snapshot.startsAtLocal,
    roomCode: "",
    totalMatches: snapshot.totalMatches,
    matchPointThreshold: snapshot.matchPointThreshold,
    status: status && isPatchableStatus(status) ? (status as EditValues["status"]) : "",
    dropMap: snapshot.dropMap,
    dropMode: (snapshot.dropMode === "algs" || snapshot.dropMode === "weak" ? snapshot.dropMode : "random") as EditValues["dropMode"],
  };
}

function NewTournamentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const defaults = useMemo(buildCreateDefaults, []);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    unregister,
    watch,
    formState: { errors },
  } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: defaults,
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  /**
   * 换模式就把队伍上限预填成该模式的默认值（20 / 4 / 2）。
   * 用户之后仍可改，但 schema 按模式封顶：竞技场 ≤2、娱乐 ≤4，改超了直接报错。
   */
  const changeMode = (next: TournamentMode) => {
    setValue("mode", next, { shouldDirty: true });
    setValue("maxTeams", tournamentModeDefaultTeams(next), {
      shouldDirty: true,
      shouldValidate: true,
    });
  };

  /**
   * 赛制联动：总局数只在积分制下有意义。
   * 切到赛点制就把字段从表单值里摘掉（unregister），否则隐藏的旧值/undefined
   * 会跟着 handleSubmit 一起提交；切回积分制立刻补默认 6，免得空值过不了校验。
   */
  const changeFormat = (next: CreateValues["format"]) => {
    setValue("format", next, { shouldDirty: true });
    if (next === "points") {
      setValue("totalMatches", DEFAULT_TOTAL_MATCHES, { shouldDirty: true, shouldValidate: false });
      return;
    }
    unregister("totalMatches");
  };

  const mutation = useMutation({
    mutationFn: (payload: {
      title: string;
      description?: string;
      startsAt: string;
      kind: TournamentKind;
      mode: TournamentMode;
      maxTeams: number;
      format: CreateValues["format"];
      scoringMode: CreateValues["scoringMode"];
      division: string;
      mercenaryEnabled: boolean;
      matchPointThreshold: number;
      totalMatches?: number;
      roomCode?: string;
    }) => api.post<TournamentView>("/admin/tournaments", payload),
    onSuccess: (created) => {
      toast.success(`赛事《${created.title}》已创建，可在赛程控制里开放报名`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      // 公共赛事列表的缓存键是 ["tournaments", 「status/kind 组合」]，
      // 用前缀 ["tournaments"] 失效才能一次刷掉所有筛选组合（含 ?kind=）。
      void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    const description = values.description.trim();
    const roomCode = values.roomCode.trim();
    mutation.mutate({
      title: values.title.trim(),
      startsAt: new Date(values.startsAt).toISOString(),
      kind: values.kind,
      mode: values.mode,
      maxTeams: values.maxTeams,
      format: values.format,
      // 计分模式只在建赛时定：ALGS 按名次分，ELO 按队伍主力平均 Elo
      scoringMode: values.scoringMode,
      division: resolveDivision(values.division, values.customDivision),
      mercenaryEnabled: values.mercenaryEnabled,
      matchPointThreshold: values.matchPointThreshold,
      // 赛点制不提交总局数：留空后端会按默认 6 落库，传旧值反而会凭空改赛程长度。
      ...(values.format === "points" ? { totalMatches: values.totalMatches } : {}),
      ...(description ? { description } : {}),
      ...(roomCode ? { roomCode } : {}),
    });
  });

  const format = watch("format");
  const mode = watch("mode");
  const division = watch("division");
  const scoringMode = watch("scoringMode");
  const modeMeta = tournamentModeMeta(mode);
  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="新建赛事"
      description="创建后为筹备中；开赛时间至少需在 10 分钟之后。"
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="new-tournament-form" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {pending ? "创建中" : "创建赛事"}
          </Button>
        </>
      }
    >
      <form id="new-tournament-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <Field>
          <Label htmlFor="nt-title">
            赛事标题 <span className="text-ember">*</span>
          </Label>
          <Input id="nt-title" placeholder="例：ApexNexus 冬季邀请赛" maxLength={60} {...register("title")} />
          <FieldError>{errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="nt-desc">赛事说明</Label>
          <Textarea
            id="nt-desc"
            placeholder="赛制、规则、参赛要求简述"
            maxLength={400}
            rows={3}
            className="min-h-20"
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        {/* 来源 / 模式：决定名额上限与计分口径，建赛时一次定死。
            每队人数不在这里 —— 本产品固定 3 人小队，后端也不接受其它值。 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="nt-kind">来源</Label>
            <Select id="nt-kind" {...register("kind")}>
              {TOURNAMENT_KINDS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {TOURNAMENT_KINDS.find((item) => item.value === watch("kind"))?.hint}
            </p>
            <FieldError>{errors.kind?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="nt-mode">比赛模式</Label>
            <Select
              id="nt-mode"
              value={mode}
              onChange={(event) => changeMode(event.target.value as TournamentMode)}
            >
              {TOURNAMENT_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} · {item.defaultTeams} 队
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              每队固定 {LOCKED_TEAM_SIZE} 人 · 换模式会把队伍上限填成 {modeMeta.defaultTeams}
            </p>
            <FieldError>{errors.mode?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="nt-start">
              开赛时间 <span className="text-ember">*</span>
            </Label>
            <Input id="nt-start" type="datetime-local" {...register("startsAt")} />
            <FieldError>{errors.startsAt?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="nt-max">队伍上限</Label>
            <Input
              id="nt-max"
              type="number"
              min={2}
              max={tournamentModeTeamCap(mode)}
              className="font-mono tabular-nums"
              {...register("maxTeams", { valueAsNumber: true })}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {modeMeta.label}默认 {modeMeta.defaultTeams} 队 · 最多 {modeMeta.maxTeams} 队
            </p>
            <FieldError>{errors.maxTeams?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="nt-format">赛制</Label>
            <Select
              id="nt-format"
              value={format}
              onChange={(event) => changeFormat(event.target.value as CreateValues["format"])}
            >
              <option value="match_point">ALGS 赛点制</option>
              <option value="points">常规积分制</option>
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {format === "points" ? `积分制需填总局数 · 默认 ${DEFAULT_TOTAL_MATCHES}` : "赛点制不设总局数"}
            </p>
            <FieldError>{errors.format?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="nt-division">组别</Label>
            <Select
              id="nt-division"
              value={division}
              onChange={(event) =>
                setValue("division", event.target.value as DivisionSelectValue, {
                  shouldDirty: true,
                  shouldValidate: false,
                })
              }
            >
              {/* 「全组别」只用于积分榜筛选，后端拒绝用它建赛，故只展示、不可选、不下发 */}
              <option value="all" disabled>
                全组别（筛选用，不可创建）
              </option>
              <option value="elite">精英组 elite</option>
              <option value="challenger">挑战者组 challenger</option>
              <option value="rookie">新人组 rookie</option>
              <option value={CUSTOM_DIVISION_OPTION}>自定义组别（自填）</option>
            </Select>
            <FieldError>{errors.division?.message}</FieldError>
          </Field>
        </div>

        {division === CUSTOM_DIVISION_OPTION ? (
          <Field>
            <Label htmlFor="nt-division-custom">自定义组别标识</Label>
            <Input
              id="nt-division-custom"
              maxLength={24}
              autoComplete="off"
              placeholder="例：major / open-qualifier"
              className="font-mono lowercase"
              {...register("customDivision")}
            />
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted/70">
              2-24 位小写字母 / 数字 / 中划线，提交时作为组别落库。
            </p>
            <FieldError>{errors.customDivision?.message}</FieldError>
          </Field>
        ) : null}

        {/* 计分模式与「赛制」是两件事：赛制决定怎么封盘（赛点 / 积分），
            计分模式决定积分榜怎么算（名次分 / 平均 Elo）——别混成一个下拉。 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="nt-scoring">计分模式</Label>
            <Select
              id="nt-scoring"
              value={scoringMode}
              onChange={(event) =>
                setValue("scoringMode", event.target.value as ScoringMode, {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
            >
              {SCORING_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
            <FieldError>{errors.scoringMode?.message}</FieldError>
          </Field>

          <div className="flex items-start gap-2 self-end border border-line/70 bg-panel-2/40 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted">
            <Trophy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
            <span>
              {scoringModeMeta(scoringMode).hint}
              建赛后积分榜口径固定，不会再随赛制切换。
            </span>
          </div>
        </div>

        <div className={cn("grid gap-4", format === "points" ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
          <Field>
            <Label htmlFor="nt-threshold">赛点门槛</Label>
            <Input
              id="nt-threshold"
              type="number"
              min={10}
              max={200}
              className="font-mono tabular-nums"
              {...register("matchPointThreshold", { valueAsNumber: true })}
            />
            <FieldError>{errors.matchPointThreshold?.message}</FieldError>
          </Field>

          {/* 赛点制下这一格整个不渲染：总局数由赛点门槛封盘，填了也没意义 */}
          {format === "points" ? (
            <Field>
              <Label htmlFor="nt-total">总局数</Label>
              <Input
                id="nt-total"
                type="number"
                min={1}
                max={20}
                className="font-mono tabular-nums"
                {...register("totalMatches", { valueAsNumber: true })}
              />
              <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">1-20 局</p>
              <FieldError>{errors.totalMatches?.message}</FieldError>
            </Field>
          ) : null}

          <Field>
            <Label htmlFor="nt-room">房间码</Label>
            <Input
              id="nt-room"
              placeholder="APEX-7421"
              maxLength={40}
              className="font-mono uppercase tracking-[0.16em]"
              {...register("roomCode")}
            />
            <FieldError>{errors.roomCode?.message}</FieldError>
          </Field>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-panel-2/40 px-4 py-2.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-[color:var(--accent)]"
            {...register("mercenaryEnabled")}
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-ink">启用雇佣兵</span>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
              每队首发最多 2 名雇佣兵。关闭后报名校验要求 3 名本队成员。
            </span>
          </span>
        </label>

        <div className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <p className="flex items-center gap-1.5 text-flare">
            <Swords className="h-3.5 w-3.5" />
            {format === "match_point"
              ? "赛点制：先到门槛的队伍在下一局吃鸡即夺冠，积分榜随即冻结。"
              : "积分制：按总积分排名，全部对局打完后公布冠军。"}
          </p>
          <p className="flex items-center gap-1.5">
            <CalendarClock className="h-3.5 w-3.5" />
            房间码可留空，赛前在编辑里再补；组别决定积分榜归入哪一档。
          </p>
        </div>
      </form>
    </Dialog>
  );
}

function EditTournamentDialog({
  open,
  tournament,
  onOpenChange,
}: {
  open: boolean;
  tournament: AdminTournament | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const defaults = useMemo(() => buildEditDefaults(tournament), [tournament]);
  const [resetOpen, setResetOpen] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setValue,
    unregister,
    watch,
    formState: { errors },
  } = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: defaults,
    mode: "onSubmit",
  });

  useEffect(() => {
    // 只在「打开 / 换成另一场」时重置，避免后台刷新把正在填的表单冲掉。
    if (open) reset(buildEditDefaults(tournament));
  }, [open, tournament?.id, reset]);

  useEffect(() => {
    // 关窗时顺手收起「清空选点」的二次确认，下次打开不会带着上一场的确认层。
    if (!open) setResetOpen(false);
  }, [open]);

  // 清空选点会连带删掉 drop_picks 并重排 drop_order，成功后跳点页缓存必须失效。
  const resetMutation = useMutation({
    mutationFn: () =>
      api.resetDropBoard(tournament?.id ?? "", {
        map: getValues("dropMap"),
        mode: getValues("dropMode") as DropMode,
      }),
    onSuccess: (board) => {
      toast.success(`跳点板已重置：${board.mapName} · ${board.modeName}`);
      void queryClient.invalidateQueries({ queryKey: ["drop-board"] });
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      setResetOpen(false);
    },
    onError: (error) => toast.error((error as Error).message || "重置失败"),
  });

  const mutation = useMutation({
    mutationFn: (vars: { id: string; payload: Record<string, unknown> }) =>
      api.patch<TournamentView>(`/admin/tournaments/${vars.id}`, vars.payload),
    onSuccess: (saved) => {
      toast.success(`《${saved.title}》已更新`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      // 公共赛事列表的缓存键是 ["tournaments", 「status/kind 组合」]，
      // 用前缀 ["tournaments"] 失效才能一次刷掉所有筛选组合（含 ?kind=）。
      void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(saved.id) });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!tournament) return;
    // 全字段可选：只提交真正改过的，避免回写把进行中赛事的时间/状态撞到校验上
    const original = snapshotOf(tournament);
    const payload: Record<string, unknown> = {};
    // 组别先还原成真实值再比较：库里存的是 major，下拉里却是「自定义」，
    // 直接比下拉值会把「没改过」误判成改动、每次都发一次 division。
    const division = resolveDivision(values.division, values.customDivision);
    if (values.title.trim() !== original.title) payload.title = values.title.trim();
    if (values.description.trim() !== original.description) {
      payload.description = values.description.trim();
    }
    if (values.format !== original.format) payload.format = values.format;
    // 计分模式也只在真改过时才提交：老赛事没有这个字段，回填成 ALGS 后
    // 不加比较会上来就发一次 scoringMode，等于替运营悄悄改了积分口径。
    if (values.scoringMode !== original.scoringMode) payload.scoringMode = values.scoringMode;
    if (division !== original.division) payload.division = division;
    if (values.kind !== original.kind) payload.kind = values.kind;
    if (values.mode !== original.mode) payload.mode = values.mode;
    if (values.mercenaryEnabled !== original.mercenaryEnabled) {
      payload.mercenaryEnabled = values.mercenaryEnabled;
    }
    if (values.maxTeams !== original.maxTeams) payload.maxTeams = values.maxTeams;
    if (values.startsAt !== original.startsAtLocal) {
      payload.startsAt = new Date(values.startsAt).toISOString();
    }
    if (values.roomCode.trim()) payload.roomCode = values.roomCode.trim();
    // 只有积分制才提交总局数：赛点制下列表里的局数只用来显示「已打 X 局」，
    // 回写会把赛点封盘的赛程长度改掉。
    if (values.format === "points" && values.totalMatches !== original.totalMatches) {
      payload.totalMatches = values.totalMatches;
    }
    if (values.matchPointThreshold !== original.matchPointThreshold) {
      payload.matchPointThreshold = values.matchPointThreshold;
    }
    if (values.status && values.status !== original.status) payload.status = values.status;
    if (values.dropMap !== original.dropMap) payload.dropMap = values.dropMap;
    if (values.dropMode !== original.dropMode) payload.dropMode = values.dropMode;

    if (Object.keys(payload).length === 0) {
      toast.message("没有需要保存的改动");
      return;
    }
    mutation.mutate({ id: tournament.id, payload });
  });

  const pending = mutation.isPending;
  const originalDraft = tournament?.status === "draft";
  const mode = watch("mode");
  const kind = watch("kind");
  const format = watch("format");
  const division = watch("division");
  const scoringMode = watch("scoringMode");
  const modeMeta = tournamentModeMeta(mode);

  /** 与新建一致：换模式预填该模式默认队伍上限，越界由 schema 拦住。 */
  const changeMode = (next: TournamentMode) => {
    setValue("mode", next, { shouldDirty: true });
    setValue("maxTeams", tournamentModeDefaultTeams(next), {
      shouldDirty: true,
      shouldValidate: true,
    });
  };

  /** 与新建一致：赛点制不设总局数，切走时把字段整条摘掉；切回积分制补默认 6。 */
  const changeFormat = (next: EditValues["format"]) => {
    setValue("format", next, { shouldDirty: true });
    if (next === "points") {
      setValue("totalMatches", DEFAULT_TOTAL_MATCHES, { shouldDirty: true, shouldValidate: false });
      return;
    }
    unregister("totalMatches");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑赛事"
      description={tournament ? `${tournament.title} · ${tournament.slug}` : undefined}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="edit-tournament-form" disabled={pending || !tournament}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
            {pending ? "保存中" : "保存修改"}
          </Button>
        </>
      }
    >
      <form id="edit-tournament-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        {originalDraft ? (
          <div className="flex items-start gap-2 border border-flare/40 bg-flare/10 px-4 py-2.5 text-[12px] leading-relaxed text-flare">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              当前是筹备中（draft），接口不接受把状态写回 draft。想保持草稿就别动「状态」；
              选了新状态保存后会直接推进过去。
            </span>
          </div>
        ) : null}

        <Field>
          <Label htmlFor="et-title">
            赛事标题 <span className="text-ember">*</span>
          </Label>
          <Input id="et-title" maxLength={60} {...register("title")} />
          <FieldError>{errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="et-desc">赛事说明</Label>
          <Textarea
            id="et-desc"
            maxLength={400}
            rows={3}
            className="min-h-20"
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-format">赛制</Label>
            <Select
              id="et-format"
              value={format}
              onChange={(event) => changeFormat(event.target.value as EditValues["format"])}
            >
              <option value="match_point">ALGS 赛点制</option>
              <option value="points">常规积分制</option>
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {format === "points" ? "积分制按总局数排满赛程" : "赛点制达到门槛即封盘，不设总局数"}
            </p>
            <FieldError>{errors.format?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-division">组别</Label>
            <Select
              id="et-division"
              value={division}
              onChange={(event) =>
                setValue("division", event.target.value as DivisionSelectValue, {
                  shouldDirty: true,
                  shouldValidate: false,
                })
              }
            >
              {/* 「全组别」只用于积分榜筛选，后端拒绝用它建赛，故只展示、不可选、不下发 */}
              <option value="all" disabled>
                全组别（筛选用，不可创建）
              </option>
              <option value="elite">精英组 elite</option>
              <option value="challenger">挑战者组 challenger</option>
              <option value="rookie">新人组 rookie</option>
              <option value={CUSTOM_DIVISION_OPTION}>自定义组别（自填）</option>
            </Select>
            <FieldError>{errors.division?.message}</FieldError>
          </Field>
        </div>

        {/* 自定义组别：只在选中「自定义」时出现，提交时取输入框内容当 division */}
        {division === CUSTOM_DIVISION_OPTION ? (
          <Field>
            <Label htmlFor="et-division-custom">自定义组别标识</Label>
            <Input
              id="et-division-custom"
              maxLength={24}
              autoComplete="off"
              placeholder="例：major / open-qualifier"
              className="font-mono lowercase"
              {...register("customDivision")}
            />
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted/70">
              2-24 位小写字母 / 数字 / 中划线，提交时作为组别落库。
            </p>
            <FieldError>{errors.customDivision?.message}</FieldError>
          </Field>
        ) : null}

        {/* 计分模式：与「赛制」并列但含义不同 —— 赛制决定怎么封盘，模式决定积分榜怎么算 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-scoring">计分模式</Label>
            <Select
              id="et-scoring"
              value={scoringMode}
              onChange={(event) =>
                setValue("scoringMode", event.target.value as ScoringMode, {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
            >
              {SCORING_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              改了才会提交 · 已结算的小局不会重算
            </p>
            <FieldError>{errors.scoringMode?.message}</FieldError>
          </Field>

          <div className="flex items-start gap-2 self-end border border-line/70 bg-panel-2/40 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted">
            <Trophy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
            <span>
              {scoringModeMeta(scoringMode).hint}
              积分榜与「ELO 榜」都按这个模式展示。
            </span>
          </div>
        </div>

        {/* 来源 / 模式：改模式会给队伍上限填默认值，越界由 schema 拦住。
            每队人数固定 3 人，不再作为可编辑项出现。 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-kind">来源</Label>
            <Select id="et-kind" {...register("kind")}>
              {TOURNAMENT_KINDS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {TOURNAMENT_KINDS.find((item) => item.value === kind)?.hint}
            </p>
            <FieldError>{errors.kind?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-mode">比赛模式</Label>
            <Select
              id="et-mode"
              value={mode}
              onChange={(event) => changeMode(event.target.value as TournamentMode)}
            >
              {TOURNAMENT_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} · {item.defaultTeams} 队
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              每队固定 {LOCKED_TEAM_SIZE} 人 · 换模式会把队伍上限填成 {modeMeta.defaultTeams}
            </p>
            <FieldError>{errors.mode?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-max">队伍上限</Label>
            <Input
              id="et-max"
              type="number"
              min={2}
              max={tournamentModeTeamCap(mode)}
              className="font-mono tabular-nums"
              {...register("maxTeams", { valueAsNumber: true })}
            />
            <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
              {modeMeta.label}最多 {modeMeta.maxTeams} 队 · 已确认 {tournament?.confirmedCount ?? 0} / 候补{" "}
              {tournament?.waitlistCount ?? 0}
            </p>
            <FieldError>{errors.maxTeams?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-start">开赛时间</Label>
            <Input id="et-start" type="datetime-local" {...register("startsAt")} />
            <FieldError>{errors.startsAt?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {/* 赛点制下整个「总局数」不渲染也不提交：赛程长度由赛点封盘决定 */}
          {format === "points" ? (
            <Field>
              <Label htmlFor="et-total">总局数</Label>
              <Input
                id="et-total"
                type="number"
                min={1}
                max={20}
                className="font-mono tabular-nums"
                {...register("totalMatches", { valueAsNumber: true })}
              />
              <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                1-20 局 · 已打 {tournament?.roundsPlayed ?? 0} 局
              </p>
              <FieldError>{errors.totalMatches?.message}</FieldError>
            </Field>
          ) : null}

          <Field>
            <Label htmlFor="et-threshold">赛点门槛</Label>
            <Input
              id="et-threshold"
              type="number"
              min={10}
              max={200}
              className="font-mono tabular-nums"
              {...register("matchPointThreshold", { valueAsNumber: true })}
            />
            <FieldError>{errors.matchPointThreshold?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-room">房间码</Label>
            <Input
              id="et-room"
              placeholder={originalDraft ? "留空表示暂不下发" : "留空表示不修改当前房间码"}
              maxLength={40}
              className="font-mono uppercase tracking-[0.16em]"
              {...register("roomCode")}
            />
            <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
              保存后选手端签到完成才可见
            </p>
            <FieldError>{errors.roomCode?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-status">状态</Label>
            <Select id="et-status" {...register("status")}>
              {originalDraft ? <option value="">保持筹备中（不改状态）</option> : null}
              {PATCHABLE_STATUSES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} · {item.value}
                </option>
              ))}
            </Select>
            <FieldError>{errors.status?.message}</FieldError>
          </Field>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-panel-2/40 px-4 py-2.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-[color:var(--accent)]"
            {...register("mercenaryEnabled")}
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-ink">启用雇佣兵</span>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
              每队首发最多 2 名雇佣兵。关闭后报名校验要求 3 名本队成员。
            </span>
          </span>
        </label>

        {/* 跳点板：左队伍右地图的选点页由 /tournaments/:id/drop 承载，
            这里只负责「用哪张图、按什么顺序生成顺位」。 */}
        <section className="border border-line/70 bg-panel/40 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-ember">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              跳点板 DROP BOARD
            </span>
            {tournament ? (
              <a
                href={`/tournaments/${tournament.id}/drop`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.16em] text-ink transition-colors hover:text-ember"
              >
                打开跳点板
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <Label htmlFor="et-drop-map">跳点地图</Label>
              <Select id="et-drop-map" {...register("dropMap")}>
                {APEX_MAPS.map((map) => (
                  <option key={map.id} value={map.id}>
                    {map.name}
                  </option>
                ))}
              </Select>
              <FieldError>{errors.dropMap?.message}</FieldError>
            </Field>
            <Field>
              <Label htmlFor="et-drop-mode">选点模式</Label>
              <Select id="et-drop-mode" {...register("dropMode")}>
                {DROP_MODES.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </Select>
              <p className="mt-1 font-mono text-[11px] uppercase leading-relaxed tracking-[0.12em] text-muted">
                随机 / ALGS 上局名次 / 弱者优先；换模式会清空旧顺位
              </p>
            </Field>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
            <p className="text-[12px] leading-relaxed text-muted">
              已经有人选过点时，改模式不会重排；需要重开就点右侧「清空选点」。
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setResetOpen(true)}
              disabled={!tournament}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              清空选点
            </Button>
          </div>
        </section>

        <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
          只提交改动过的字段 · PATCH /api/admin/tournaments/:id
        </p>
      </form>

      {/* 清空选点：破坏性操作，单独一层确认，避免和「保存修改」混在一起误触。 */}
      <Dialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="清空跳点选点"
        description={tournament ? `${tournament.title}：所有队伍已锁定的点位会被删除，顺位按当前模式重新生成。` : undefined}
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setResetOpen(false)} disabled={resetMutation.isPending}>
              取消
            </Button>
            <Button type="button" onClick={() => resetMutation.mutate()} disabled={resetMutation.isPending || !tournament}>
              {resetMutation.isPending ? "清空中" : "确认清空"}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-muted">
          已选点位不可恢复，队长需要重新选一遍。只想换点位的话，让队长在跳点板里自己重选即可，不必清空。
        </p>
      </Dialog>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 复制赛事：让下一届赛事不用从零重建配置                                       */
/* -------------------------------------------------------------------------- */

function CloneTournamentDialog({
  open,
  tournament,
  onOpenChange,
}: {
  open: boolean;
  tournament: AdminTournament | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const defaults = useMemo(() => buildCloneDefaults(tournament), [tournament]);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CloneValues>({
    resolver: zodResolver(cloneSchema),
    defaultValues: defaults,
    mode: "onSubmit",
  });

  useEffect(() => {
    // 每次打开（或换成另一场赛事）都按当前赛事重新预填：
    // 标题默认「原名 +（副本）」，开赛时间默认现在 +7 天。
    if (open) reset(buildCloneDefaults(tournament));
  }, [open, tournament?.id, reset]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; payload: { title: string; startsAt: string } }) =>
      api.post<TournamentView>(`/admin/tournaments/${vars.id}/clone`, vars.payload),
    onSuccess: (created) => {
      toast.success(`已复制为《${created.title}》，去编辑里补资料就能开放报名`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      // 公共赛事列表的缓存键是 ["tournaments", 「status/kind 组合」]，
      // 用前缀 ["tournaments"] 失效才能一次刷掉所有筛选组合（含 ?kind=）。
      void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "复制失败");
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!tournament) return;
    mutation.mutate({
      id: tournament.id,
      payload: {
        title: values.title.trim(),
        startsAt: new Date(values.startsAt).toISOString(),
      },
    });
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="复制赛事"
      description="按当前赛事复制一份新的，原赛事不受影响。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="clone-tournament-form" disabled={pending || !tournament}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Copy className="h-4 w-4" />}
            {pending ? "复制中" : "确认复制"}
          </Button>
        </>
      }
    >
      <form id="clone-tournament-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="truncate font-display text-[14px] font-semibold text-ink">
            {tournament?.title ?? "——"}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
            <span className="lowercase">/{tournament?.slug ?? ""}</span>
            <span>·</span>
            <span>{statusLabel(tournament?.status)}</span>
            <span>·</span>
            <span>
              已确认 {tournament?.confirmedCount ?? 0} / {tournament?.maxTeams ?? 0} 队
            </span>
          </div>
        </div>

        <Field>
          <Label htmlFor="ct-title">
            新赛事标题 <span className="text-ember">*</span>
          </Label>
          <Input
            id="ct-title"
            placeholder="例：ApexNexus 冬季邀请赛（副本）"
            maxLength={60}
            {...register("title")}
          />
          <FieldError>{errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="ct-start">开赛时间</Label>
          <Input id="ct-start" type="datetime-local" {...register("startsAt")} />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
            默认现在 +7 天，至少需在 10 分钟之后
          </p>
          <FieldError>{errors.startsAt?.message}</FieldError>
        </Field>

        <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          赛制、模式、组别、跳点设置等配置会按服务端实现从原赛事带过来；报名名单、对局与已录成绩不会跟着复制。
        </p>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 删除赛事                                                                    */
/* -------------------------------------------------------------------------- */

function DeleteTournamentDialog({
  tournament,
  open,
  onOpenChange,
}: {
  tournament: AdminTournament | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    if (open) setReason(null);
  }, [open, tournament?.id]);

  const mutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/tournaments/${id}`),
    onSuccess: () => {
      toast.success(`《${tournament?.title ?? "赛事"}》已删除`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      // 公共赛事列表的缓存键是 ["tournaments", 「status/kind 组合」]，
      // 用前缀 ["tournaments"] 失效才能一次刷掉所有筛选组合（含 ?kind=）。
      void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
      onOpenChange(false);
    },
    onError: (error) => {
      const message = (error as Error).message || "删除失败";
      setReason(message);
      toast.error(message);
    },
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="删除赛事"
      description="不可撤销，报名、对局与积分记录会一并移除。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !tournament}
            onClick={() => {
              if (tournament) mutation.mutate(tournament.id);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : "确认删除"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="truncate font-display text-[14px] font-semibold text-ink">
            {tournament?.title ?? "——"}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
            <span className="lowercase">/{tournament?.slug ?? ""}</span>
            <span>·</span>
            <span>{statusLabel(tournament?.status)}</span>
            <span>·</span>
            <span>
              已确认 {tournament?.confirmedCount ?? 0} / {tournament?.maxTeams ?? 0} 队
            </span>
          </div>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">
          只有筹备中（draft）与报名中（registering）的赛事可以删除；其它状态服务端会拒绝并给出原因。
        </p>

        {reason ? (
          <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{reason}</span>
          </div>
        ) : null}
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

/** 可删状态：与单条删除一致，其它状态服务端会拒绝（失败项会带原因回来）。 */
const BULK_DELETABLE_STATUSES: TournamentStatus[] = ["draft", "registering"];

function BulkDeleteTournamentsDialog({
  tournaments,
  open,
  onOpenChange,
  onResult,
}: {
  tournaments: AdminTournament[];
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
      api.post<BulkDeleteResult>("/admin/bulk-delete", { resource: "tournaments", ids }),
    onSuccess: (result) => {
      setOutcome(result);
      onResult(result);
      // 删赛会连带报名、对局与积分，后台报名页、前台赛事列表都要刷。
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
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
  const count = tournaments.length;
  const failures = outcome?.results.filter((item) => !item.ok) ?? [];
  // 不在可删状态的目标提前说清楚：服务端会逐条拒绝，这里先给运营一个预警。
  const blocked = tournaments.filter((item) => !BULK_DELETABLE_STATUSES.includes(item.status)).length;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 请求进行中不许关窗，否则运营看不到逐条结果。
        if (!next && pending) return;
        onOpenChange(next);
      }}
      title={`批量删除赛事（${count} 场）`}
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
            onClick={() => mutation.mutate(tournaments.map((item) => item.id))}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : `确认删除 ${count} 场`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">批量目标</div>
          <p className="mt-1 text-[13px] text-ink">
            将对 <span className="font-mono tabular-nums">{count}</span> 场赛事执行删除
          </p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {tournaments.slice(0, 6).map((item) => (
              <li
                key={item.id}
                className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {item.title}
              </li>
            ))}
            {count > 6 ? (
              <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">…等 {count} 场</li>
            ) : null}
          </ul>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">删除赛事会连同这些数据一起清掉：</p>
        <ul className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <li>· 报名名单、候补顺位与签到记录</li>
          <li>· 对局、单局名次 / 击杀与积分记录</li>
          <li>· 跳点选点与顺位</li>
        </ul>

        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            只有筹备中（draft）与报名中（registering）的赛事可以删除；其它状态的赛事会被服务端拒绝，
            失败项会在结果里列出原因。
          </span>
        </p>

        {blocked > 0 ? (
          <p className="text-[12px] leading-relaxed text-warning">
            选中项里有 <span className="font-mono tabular-nums">{blocked}</span> 场不在可删状态，
            提交后会逐条失败；想保留它们请先取消勾选。
          </p>
        ) : null}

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

export default function Tournaments() {
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [divisionFilter, setDivisionFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AdminTournament | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleting, setDeleting] = useState<AdminTournament | null>(null);
  const [cloning, setCloning] = useState<AdminTournament | null>(null);
  const [scoreTarget, setScoreTarget] = useState<AdminTournament | null>(null);
  // 多选集合只存 id：列表刷新会换掉赛事对象，id 才是稳定标识。
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  const tournamentsQuery = useQuery({
    queryKey: qk.admin("tournaments"),
    queryFn: fetchAdminTournaments,
  });

  const tournaments = useMemo(() => tournamentsQuery.data ?? [], [tournamentsQuery.data]);

  const refreshLists = () => {
    void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
    void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
  };

  const counts = useMemo(() => {
    let ongoing = 0;
    let draft = 0;
    let finished = 0;
    for (const item of tournaments) {
      if (item.status === "ongoing" || item.status === "checkin") ongoing += 1;
      else if (item.status === "draft") draft += 1;
      else if (item.status === "finished") finished += 1;
    }
    return { ongoing, draft, finished };
  }, [tournaments]);

  // 状态筛选给全量枚举，避免「当前没有这个状态就选不到」的坑
  const statusOptions = useMemo(() => ["draft", "registering", "checkin", "ongoing", "finished", "cancelled"], []);

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return tournaments.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (divisionFilter !== "all" && (item.division ?? "") !== divisionFilter) return false;
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.slug.toLowerCase().includes(needle) ||
        (item.champion?.name ?? "").toLowerCase().includes(needle)
      );
    });
  }, [tournaments, keyword, statusFilter, divisionFilter, kindFilter]);

  const resetFilters = () => {
    setKeyword("");
    setStatusFilter("all");
    setDivisionFilter("all");
    setKindFilter("all");
  };

  const openEdit = (tournament: AdminTournament) => {
    setEditing(tournament);
    setEditOpen(true);
  };

  const filtersActive =
    keyword.trim() !== "" || statusFilter !== "all" || divisionFilter !== "all" || kindFilter !== "all";
  const loading = tournamentsQuery.isLoading;
  const error = tournamentsQuery.isError ? (tournamentsQuery.error as Error) : null;

  const selectedTournaments = useMemo(
    () => filtered.filter((item) => selectedIds.has(item.id)),
    [filtered, selectedIds],
  );
  const allSelected = filtered.length > 0 && selectedTournaments.length === filtered.length;
  const someSelected = selectedTournaments.length > 0 && !allSelected;

  // 选中集合始终收敛到当前可见行：筛选一变就剔掉看不见的赛事，
  // 免得批量删除作用到运营已经看不到的赛程上。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(filtered.map((item) => item.id));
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

  const toggleTournament = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllTournaments = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) filtered.forEach((item) => next.delete(item.id));
      else filtered.forEach((item) => next.add(item.id));
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / event ops"
        title="赛事管理"
        description="建赛、下发房间码与逐局录分，操作写入审计流水。"
        actions={
          <>
            <Badge tone="ion" className="gap-1.5">
              <Trophy className="h-3 w-3" /> {tournaments.length} 场
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              onClick={refreshLists}
              disabled={tournamentsQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", tournamentsQuery.isFetching && "animate-spin")} />{" "}
              刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> 新建赛事
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="搜索" htmlFor="tour-search" className="min-w-[12rem] flex-1 sm:max-w-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="tour-search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="标题 / slug / 冠军战队"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>

          <ToolbarField label="组别" htmlFor="tour-division" className="w-36">
            <Select
              id="tour-division"
              value={divisionFilter}
              onChange={(event) => setDivisionFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              {/* 「全组别」是筛选专用值：三档合并统计，不能拿去建赛 */}
              <option value="all">全组别（筛选用）</option>
              <option value="elite">精英组</option>
              <option value="challenger">挑战者组</option>
              <option value="rookie">新人组</option>
            </Select>
          </ToolbarField>

          <ToolbarField label="来源" htmlFor="tour-kind" className="w-28">
            <Select
              id="tour-kind"
              value={kindFilter}
              onChange={(event) => setKindFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="all">全部</option>
              {TOURNAMENT_KINDS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <ToolbarField label="状态" htmlFor="tour-status" className="w-28">
            <Select
              id="tour-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="all">全部</option>
              {statusOptions.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </Select>
          </ToolbarField>

          {filtersActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : null}

          <div className="ml-auto flex items-center gap-4 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            <span>
              命中 <span className="text-ink">{filtered.length}</span> / {tournaments.length}
            </span>
            <span className="text-ember">进行 {counts.ongoing}</span>
            <span>筹备 {counts.draft}</span>
            <span>结束 {counts.finished}</span>
          </div>
        </Toolbar>

        {error ? (
          <div className="p-2">
            <ErrorBlock
              title="赛事列表加载失败"
              message={error.message}
              onRetry={() => void tournamentsQuery.refetch()}
            />
          </div>
        ) : null}

        <TableWrap minWidth="min-w-[1080px]">
          <THead>
            <TH className="w-10">
              <input
                ref={headerCheckboxRef}
                type="checkbox"
                checked={allSelected}
                disabled={loading || tournamentsQuery.isFetching || filtered.length === 0}
                onChange={toggleAllTournaments}
                aria-label="全选当前赛事列表"
                className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
              />
            </TH>
            <TH className="w-[26%]">标题</TH>
            <TH className="w-24">组别</TH>
            <TH className="w-36">来源 / 模式 / 计分</TH>
            <TH className="w-28">状态</TH>
            <TH className="w-28">确认队</TH>
            <TH className="w-36">开赛时间</TH>
            <TH className="w-40 text-right">操作</TH>
          </THead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8}>
                  <SkeletonRows rows={5} />
                </td>
              </tr>
            ) : (
              filtered.map((tournament) => (
                <TR key={tournament.id}>
                  <TD>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(tournament.id)}
                      onChange={() => toggleTournament(tournament.id)}
                      aria-label={`选择《${tournament.title}》`}
                      className="h-3.5 w-3.5 cursor-pointer accent-ember"
                    />
                  </TD>
                  <TD>
                    <div className="flex items-center gap-2">
                      <span className="max-w-[20rem] truncate font-display text-[13px] font-semibold text-ink">
                        {tournament.title}
                      </span>
                      {tournament.champion ? (
                        <Badge tone="flare" className="shrink-0 gap-1.5">
                          <TeamLogo
                            src={tournament.champion.logoUrl}
                            name={tournament.champion.name}
                            size="xs"
                            className="h-4 w-4 border-0 bg-transparent text-[11px]"
                          />
                          <Crown className="h-2.5 w-2.5" /> {tournament.champion.tag}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                      <span className="lowercase">/{tournament.slug}</span>
                      <span>·</span>
                      <span>{tournament.format === "match_point" ? "赛点制" : "积分制"}</span>
                      <span>·</span>
                      <span>
                        {tournament.roundsPlayed}/{tournament.totalMatches} 局
                      </span>
                      <span>·</span>
                      {/* 每队人数已固定 3 人：这里只做静态展示，不再可编辑 */}
                      <span>{LOCKED_TEAM_SIZE} 人/队</span>
                    </div>
                  </TD>
                  <TD>
                    <span
                      className={cn(
                        "font-display text-[13px] font-semibold tracking-[0.06em]",
                        DIVISION_TEXT[tournament.division ?? ""] ?? "text-muted",
                      )}
                    >
                      {divisionLabel(tournament.division)}
                    </span>
                  </TD>
                  <TD>
                    <div className="flex flex-col items-start gap-1">
                      <Badge tone={tournamentKindTone(tournament.kind)}>
                        {tournamentKindLabel(tournament.kind, tournament.kindLabel)}
                      </Badge>
                      <Badge
                        tone={tournamentModeMeta(tournament.mode).tone}
                        title={tournamentModeMeta(tournament.mode).rule}
                      >
                        {tournamentModeBadge(
                          tournament.mode,
                          tournament.maxTeams,
                          tournament.teamSize,
                        )}
                      </Badge>
                      {tournament.mercenaryEnabled ? (
                        <Badge tone="flare" title="每队首发最多 2 名雇佣兵">
                          雇佣兵
                        </Badge>
                      ) : null}
                      {/* 计分模式徽章：ELO 赛事在列表里就要能一眼认出来，
                          否则运营会按 ALGS 名次分去解释它的积分榜 */}
                      <Badge
                        tone={scoringModeMeta(tournament.scoringMode).tone}
                        title={scoringModeMeta(tournament.scoringMode).hint}
                      >
                        {(tournament.scoringModeLabel ?? "").trim() ||
                          scoringModeMeta(tournament.scoringMode).label}
                      </Badge>
                    </div>
                  </TD>
                  <TD>
                    <TournamentStatusBadge status={tournament.status} />
                  </TD>
                  <TD>
                    <div className="font-mono text-[12px] tabular-nums text-ink">
                      {tournament.confirmedCount}
                      <span className="text-muted">/{tournament.maxTeams}</span>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-muted">
                      候补 {tournament.waitlistCount} · 报名 {tournament.registeredCount}
                    </div>
                  </TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatDateTime(tournament.startsAt)}
                  </TD>
                  <TD>
                    <div className="flex items-center justify-end gap-0.5">
                      <a
                        href={`/tournaments/${tournament.id}`}
                        target="_blank"
                        rel="noreferrer"
                        title="前台查看"
                        aria-label={`在新标签打开《${tournament.title}》前台页面`}
                        className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "h-8 w-8")}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        title="编辑"
                        aria-label={`编辑《${tournament.title}》`}
                        onClick={() => openEdit(tournament)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        title="复制"
                        aria-label={`复制《${tournament.title}》为一场新赛事`}
                        onClick={() => setCloning(tournament)}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-ember hover:bg-ember/10"
                        title="删除"
                        aria-label={`删除《${tournament.title}》`}
                        onClick={() => setDeleting(tournament)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        title="录分"
                        onClick={() => setScoreTarget(tournament)}
                      >
                        <ClipboardList className="h-3.5 w-3.5" /> 录分
                      </Button>
                    </div>
                  </TD>
                </TR>
              ))
            )}
          </tbody>
        </TableWrap>

        {!loading && !error && tournaments.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={Trophy}
              title="还没有赛事"
              hint="建一场赛事后即可开放报名、签到与逐局录分。"
              action={
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> 新建赛事
                </Button>
              }
            />
          </div>
        ) : null}

        {!loading && !error && tournaments.length > 0 && filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={Search}
              title="没有匹配的赛事"
              hint="换个关键词，或清掉组别 / 状态筛选。"
              action={
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  清除筛选
                </Button>
              }
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            显示 {filtered.length} 条 · 共 {tournaments.length} 条（含草稿与已取消）· 删除仅
            draft / registering · 批量走 /admin/bulk-delete
          </Meta>
          <Meta className="tabular-nums">
            进行中 {counts.ongoing} · 筹备 {counts.draft} · 已结束 {counts.finished}
          </Meta>
        </div>
      </Panel>

      <NewTournamentDialog open={createOpen} onOpenChange={setCreateOpen} />

      {selectedTournaments.length > 0 ? (
        <BulkSelectionBar
          count={selectedTournaments.length}
          onDelete={() => setBulkOpen(true)}
          onCancel={clearSelection}
        />
      ) : null}

      <BulkDeleteTournamentsDialog
        tournaments={selectedTournaments}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onResult={(result) => {
          // 只把失败的留在选中集合里：成功的赛事已经删掉，再勾着只会报「不存在」。
          setSelectedIds(new Set(result.results.filter((item) => !item.ok).map((item) => item.id)));
        }}
      />

      <EditTournamentDialog
        open={editOpen}
        tournament={editing}
        onOpenChange={(open) => {
          setEditOpen(open);
          if (!open) setEditing(null);
        }}
      />

      <DeleteTournamentDialog
        open={deleting !== null}
        tournament={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      />

      <CloneTournamentDialog
        open={cloning !== null}
        tournament={cloning}
        onOpenChange={(open) => {
          if (!open) setCloning(null);
        }}
      />

      <Dialog
        open={scoreTarget !== null}
        onOpenChange={(open) => {
          if (!open) setScoreTarget(null);
        }}
        title={scoreTarget ? `录分 · ${scoreTarget.title}` : "录分"}
        description="选择对局并录入名次与击杀，提交后实时广播。"
        className="max-w-5xl"
      >
        <div className="max-h-[72vh] overflow-y-auto pr-1">
          {scoreTarget ? <ScoreEntryPanel tournament={scoreTarget} /> : null}
        </div>
      </Dialog>
    </div>
  );
}

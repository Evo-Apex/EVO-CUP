import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  CalendarClock,
  ClipboardList,
  Crown,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Swords,
  TriangleAlert,
  Trophy,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { EmptyState, TeamLogo, TournamentStatusBadge } from "@/components/hud";
import { ScoreEntryPanel } from "@/features/admin/ScoreEntryPanel";
import { api, qk } from "@/lib/api";
import { formatDateTime, statusLabel } from "@/lib/format";
import type { TournamentStatus, TournamentView } from "@/lib/types";
import { cn } from "@/lib/utils";

/** 后端 TournamentView 带 division，前端 types.ts 还没同步 —— 本地补一层，不改公共类型。 */
type AdminTournament = TournamentView & { division?: string };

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
  challenger: "挑战组",
  rookie: "新秀组",
};

const DIVISION_TEXT: Record<string, string> = {
  elite: "text-ember",
  challenger: "text-flare",
  rookie: "text-ion",
};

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

type DivisionValue = "elite" | "challenger" | "rookie";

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

const createSchema = z.object({
  title: z.string().trim().min(4, "标题至少 4 个字符").max(60, "标题最多 60 个字符"),
  description: z.string().trim().max(400, "说明最多 400 字"),
  startsAt: startsAtField,
  maxTeams: z
    .number({ invalid_type_error: "请填写队伍上限" })
    .int("队伍上限必须是整数")
    .min(2, "至少 2 支队伍")
    .max(20, "最多 20 支队伍"),
  format: z.enum(["points", "match_point"]),
  division: z.enum(["elite", "challenger", "rookie"]),
  matchPointThreshold: z
    .number({ invalid_type_error: "请填写赛点门槛" })
    .int("赛点门槛必须是整数")
    .min(10, "赛点门槛至少 10 分")
    .max(200, "赛点门槛最多 200 分"),
  totalMatches: z
    .number({ invalid_type_error: "请填写总局数" })
    .int("总局数必须是整数")
    .min(1, "至少 1 局")
    .max(20, "最多 20 局"),
  roomCode: z.string().trim().max(40, "房间码最多 40 个字符"),
});

type CreateValues = z.infer<typeof createSchema>;

const editSchema = z.object({
  division: z.enum(["elite", "challenger", "rookie"]),
  status: z.enum(["registering", "checkin", "ongoing", "finished", "cancelled"]),
  roomCode: z.string().trim().max(40, "房间码最多 40 个字符"),
  totalMatches: z
    .number({ invalid_type_error: "请填写总局数" })
    .int("总局数必须是整数")
    .min(1, "至少 1 局")
    .max(20, "最多 20 局"),
  matchPointThreshold: z
    .number({ invalid_type_error: "请填写赛点门槛" })
    .int("赛点门槛必须是整数")
    .min(10, "赛点门槛至少 10 分")
    .max(200, "赛点门槛最多 200 分"),
});

type EditValues = z.infer<typeof editSchema>;

function buildCreateDefaults(): CreateValues {
  return {
    title: "",
    description: "",
    startsAt: toLocalInput(new Date(Date.now() + 24 * 60 * 60 * 1000)),
    maxTeams: 20,
    format: "match_point",
    division: "challenger",
    matchPointThreshold: 50,
    totalMatches: 6,
    roomCode: "",
  };
}

function buildEditDefaults(tournament: AdminTournament | null): EditValues {
  const division = (tournament?.division ?? "challenger") as DivisionValue;
  const status = tournament?.status;
  return {
    division,
    status: status && isPatchableStatus(status) ? (status as EditValues["status"]) : "registering",
    roomCode: "",
    totalMatches: tournament?.totalMatches ?? 6,
    matchPointThreshold: tournament?.matchPointThreshold ?? 50,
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

  const mutation = useMutation({
    mutationFn: (payload: {
      title: string;
      description?: string;
      startsAt: string;
      maxTeams: number;
      format: CreateValues["format"];
      division: DivisionValue;
      matchPointThreshold: number;
      totalMatches: number;
      roomCode?: string;
    }) => api.post<TournamentView>("/admin/tournaments", payload),
    onSuccess: (created) => {
      toast.success(`赛事《${created.title}》已创建，可在赛程控制里开放报名`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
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
      maxTeams: values.maxTeams,
      format: values.format,
      division: values.division,
      matchPointThreshold: values.matchPointThreshold,
      totalMatches: values.totalMatches,
      ...(description ? { description } : {}),
      ...(roomCode ? { roomCode } : {}),
    });
  });

  const format = watch("format");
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
              max={20}
              className="font-mono tabular-nums"
              {...register("maxTeams", { valueAsNumber: true })}
            />
            <FieldError>{errors.maxTeams?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="nt-format">赛制</Label>
            <Select id="nt-format" {...register("format")}>
              <option value="match_point">ALGS 赛点制</option>
              <option value="points">常规积分制</option>
            </Select>
            <FieldError>{errors.format?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="nt-division">组别</Label>
            <Select id="nt-division" {...register("division")}>
              <option value="elite">精英组 elite</option>
              <option value="challenger">挑战组 challenger</option>
              <option value="rookie">新秀组 rookie</option>
            </Select>
            <FieldError>{errors.division?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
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
            <FieldError>{errors.totalMatches?.message}</FieldError>
          </Field>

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

        <div className="space-y-1 border border-line/70 bg-panel-2/40 px-3 py-2 text-[11px] leading-relaxed text-muted">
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

  const {
    register,
    handleSubmit,
    reset,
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

  const mutation = useMutation({
    mutationFn: (vars: { id: string; payload: EditValues }) =>
      api.patch<TournamentView>(`/admin/tournaments/${vars.id}`, {
        division: vars.payload.division,
        status: vars.payload.status,
        roomCode: vars.payload.roomCode.trim(),
        totalMatches: vars.payload.totalMatches,
        matchPointThreshold: vars.payload.matchPointThreshold,
      }),
    onSuccess: (saved) => {
      toast.success(`《${saved.title}》已更新`);
      void queryClient.invalidateQueries({ queryKey: qk.admin("tournaments") });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(saved.id) });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!tournament) return;
    mutation.mutate({ id: tournament.id, payload: values });
  });

  const pending = mutation.isPending;
  const originalDraft = tournament?.status === "draft";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑赛事"
      description={tournament ? `${tournament.title} · ${tournament.slug}` : undefined}
      className="max-w-xl"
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
          <div className="flex items-start gap-2 border border-flare/40 bg-flare/10 px-3 py-2 text-[11px] leading-relaxed text-flare">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              当前是筹备中（draft），接口不接受把状态写回 draft。保存会把赛事推进到下面选中的状态。
            </span>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="et-division">组别</Label>
            <Select id="et-division" {...register("division")}>
              <option value="elite">精英组 elite</option>
              <option value="challenger">挑战组 challenger</option>
              <option value="rookie">新秀组 rookie</option>
            </Select>
            <FieldError>{errors.division?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="et-status">状态</Label>
            <Select id="et-status" {...register("status")}>
              {PATCHABLE_STATUSES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} · {item.value}
                </option>
              ))}
            </Select>
            <FieldError>{errors.status?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="et-room">房间码</Label>
          <Input
            id="et-room"
            placeholder="留空表示暂不下发"
            maxLength={40}
            className="font-mono uppercase tracking-[0.16em]"
            {...register("roomCode")}
          />
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            保存后选手端签到完成才可见
          </p>
          <FieldError>{errors.roomCode?.message}</FieldError>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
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
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              已打 {tournament?.roundsPlayed ?? 0} 局
            </p>
            <FieldError>{errors.totalMatches?.message}</FieldError>
          </Field>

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
      </form>
    </Dialog>
  );
}

export default function Tournaments() {
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [divisionFilter, setDivisionFilter] = useState<string>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AdminTournament | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [scoreTarget, setScoreTarget] = useState<AdminTournament | null>(null);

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

  const statusOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of tournaments) set.add(item.status);
    return Array.from(set);
  }, [tournaments]);

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return tournaments.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (divisionFilter !== "all" && (item.division ?? "") !== divisionFilter) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.slug.toLowerCase().includes(needle) ||
        (item.champion?.name ?? "").toLowerCase().includes(needle)
      );
    });
  }, [tournaments, keyword, statusFilter, divisionFilter]);

  const resetFilters = () => {
    setKeyword("");
    setStatusFilter("all");
    setDivisionFilter("all");
  };

  const openEdit = (tournament: AdminTournament) => {
    setEditing(tournament);
    setEditOpen(true);
  };

  const filtersActive = keyword.trim() !== "" || statusFilter !== "all" || divisionFilter !== "all";
  const loading = tournamentsQuery.isLoading;
  const error = tournamentsQuery.isError ? (tournamentsQuery.error as Error) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">EVENT OPS</div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">赛事管理</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
            建赛 → 调组别/状态 → 下发房间码 → 逐局录分；列表含草稿与已取消。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="ion" className="gap-1.5">
            <Trophy className="h-3 w-3" /> {tournaments.length} 场
          </Badge>
          <Button variant="ghost" size="sm" onClick={refreshLists} disabled={tournamentsQuery.isFetching}>
            <RefreshCw className={cn("h-3.5 w-3.5", tournamentsQuery.isFetching && "animate-spin")} /> 刷新
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> 新建赛事
          </Button>
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-line/70 bg-panel-2/40 px-3 py-3">
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <Label htmlFor="tour-search" className="mb-1 text-[10px]">
              搜索
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="tour-search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="标题 / slug / 冠军战队"
                className="h-9 pl-8 text-[12px]"
              />
            </div>
          </div>

          <div className="w-32">
            <Label htmlFor="tour-division" className="mb-1 text-[10px]">
              组别
            </Label>
            <Select
              id="tour-division"
              value={divisionFilter}
              onChange={(event) => setDivisionFilter(event.target.value)}
              className="h-9 text-[12px]"
            >
              <option value="all">全部</option>
              <option value="elite">精英组</option>
              <option value="challenger">挑战组</option>
              <option value="rookie">新秀组</option>
            </Select>
          </div>

          <div className="w-32">
            <Label htmlFor="tour-status" className="mb-1 text-[10px]">
              状态
            </Label>
            <Select
              id="tour-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 text-[12px]"
            >
              <option value="all">全部</option>
              {statusOptions.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </Select>
          </div>

          {filtersActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters} className="mb-0.5">
              清除筛选
            </Button>
          ) : null}

          <div className="mb-0.5 ml-auto flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
            <span>
              命中 <span className="text-ink">{filtered.length}</span> / {tournaments.length}
            </span>
            <span className="text-ember">进行 {counts.ongoing}</span>
            <span>筹备 {counts.draft}</span>
            <span>结束 {counts.finished}</span>
          </div>
        </div>

        {error ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 bg-ember/10 px-4 py-3 text-xs text-ember">
            <span className="inline-flex items-center gap-2">
              <TriangleAlert className="h-3.5 w-3.5" /> 赛事列表加载失败：{error.message}
            </span>
            <Button variant="outline" size="sm" onClick={() => void tournamentsQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </Button>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                <th className="min-w-[240px] px-3 py-2 font-medium">标题</th>
                <th className="w-24 px-3 py-2 font-medium">组别</th>
                <th className="w-28 px-3 py-2 font-medium">状态</th>
                <th className="w-24 px-3 py-2 font-medium">确认队</th>
                <th className="w-36 px-3 py-2 font-medium">开赛时间</th>
                <th className="w-32 px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading
                ? [0, 1, 2, 3, 4].map((row) => (
                    <tr key={row} className="border-b border-line/40">
                      <td className="px-3 py-2.5" colSpan={6}>
                        <div className="h-8 animate-pulse bg-white/5" />
                      </td>
                    </tr>
                  ))
                : filtered.map((tournament) => (
                    <tr
                      key={tournament.id}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                    >
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="max-w-[320px] truncate font-display text-[13px] font-semibold text-ink">
                            {tournament.title}
                          </span>
                          {tournament.champion ? (
                            <Badge tone="flare" className="shrink-0 gap-1.5">
                              <TeamLogo
                                src={tournament.champion.logoUrl}
                                name={tournament.champion.name}
                                size="xs"
                                className="h-4 w-4 border-0 bg-transparent text-[7px]"
                              />
                              <Crown className="h-2.5 w-2.5" /> {tournament.champion.tag}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                          <span className="lowercase">/{tournament.slug}</span>
                          <span>·</span>
                          <span>{tournament.format === "match_point" ? "赛点制" : "积分制"}</span>
                          <span>·</span>
                          <span>
                            {tournament.roundsPlayed}/{tournament.totalMatches} 局
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={cn(
                            "font-display text-[12px] font-semibold tracking-[0.06em]",
                            DIVISION_TEXT[tournament.division ?? ""] ?? "text-muted",
                          )}
                        >
                          {divisionLabel(tournament.division)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <TournamentStatusBadge status={tournament.status} />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-mono text-[12px] tabular-nums text-ink">
                          {tournament.confirmedCount}
                          <span className="text-muted">/{tournament.maxTeams}</span>
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-muted">
                          候补 {tournament.waitlistCount} · 报名 {tournament.registeredCount}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-muted">
                        {formatDateTime(tournament.startsAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1">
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
                            variant="secondary"
                            size="sm"
                            className="h-8"
                            title="录分"
                            onClick={() => setScoreTarget(tournament)}
                          >
                            <ClipboardList className="h-3.5 w-3.5" /> 录分
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>

        {!loading && !error && tournaments.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<Trophy className="h-7 w-7" />}
              title="还没有赛事"
              description="建一场赛事后即可开放报名、签到与逐局录分。"
              action={
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> 新建赛事
                </Button>
              }
            />
          </div>
        ) : null}

        {!loading && !error && tournaments.length > 0 && filtered.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<Search className="h-6 w-6" />}
              title="没有匹配的赛事"
              description="换个关键词，或清掉组别 / 状态筛选。"
              action={
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  清除筛选
                </Button>
              }
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          <span>
            显示 {filtered.length} 条 · 共 {tournaments.length} 条（含草稿与已取消）
          </span>
          <span className="tabular-nums">
            进行中 {counts.ongoing} · 筹备 {counts.draft} · 已结束 {counts.finished}
          </span>
        </div>
      </Card>

      <NewTournamentDialog open={createOpen} onOpenChange={setCreateOpen} />

      <EditTournamentDialog
        open={editOpen}
        tournament={editing}
        onOpenChange={(open) => {
          setEditOpen(open);
          if (!open) setEditing(null);
        }}
      />

      <Dialog
        open={scoreTarget !== null}
        onOpenChange={(open) => {
          if (!open) setScoreTarget(null);
        }}
        title={scoreTarget ? `录分 · ${scoreTarget.title}` : "录分"}
        description="选择对局、录入名次与击杀，提交后积分榜实时广播到选手端。"
        className="max-w-5xl"
      >
        <div className="max-h-[72vh] overflow-y-auto pr-1">
          {scoreTarget ? <ScoreEntryPanel tournament={scoreTarget} /> : null}
        </div>
      </Dialog>
    </div>
  );
}

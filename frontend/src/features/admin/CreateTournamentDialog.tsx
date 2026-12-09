import { useEffect, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { CalendarClock, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import type { TournamentFormat, TournamentView } from "@/lib/types";

const createTournamentSchema = z.object({
  title: z
    .string()
    .min(4, "标题至少 4 个字符")
    .max(60, "标题最多 60 个字符"),
  description: z.string().max(400, "说明最多 400 字"),
  coverUrl: z.string().max(500, "封面地址过长"),
  startsAt: z
    .string()
    .min(1, "请选择开赛时间")
    .refine((value) => !Number.isNaN(new Date(value).getTime()), "开赛时间格式无效"),
  maxTeams: z
    .number({ invalid_type_error: "请填写队伍上限" })
    .int("队伍上限必须是整数")
    .min(2, "至少 2 支队伍")
    .max(20, "最多 20 支队伍"),
  format: z.enum(["points", "match_point"]),
  matchPointThreshold: z
    .number({ invalid_type_error: "请填写赛点门槛" })
    .int("赛点门槛必须是整数")
    .min(10, "赛点门槛至少 10 分")
    .max(200, "赛点门槛最多 200 分"),
  killsCapPerMatch: z
    .number({ invalid_type_error: "请填写击杀上限" })
    .int("击杀上限必须是整数")
    .min(0, "击杀上限不能为负")
    .max(30, "击杀上限最多 30"),
  totalMatches: z
    .number({ invalid_type_error: "请填写总局数" })
    .int("总局数必须是整数")
    .min(1, "至少 1 局")
    .max(20, "最多 20 局"),
  roomCode: z.string().max(40, "房间码最多 40 个字符"),
});

type TournamentFormValues = z.infer<typeof createTournamentSchema>;

export interface CreateTournamentPayload {
  title: string;
  description?: string;
  coverUrl?: string;
  startsAt: string;
  maxTeams: number;
  format: TournamentFormat;
  matchPointThreshold: number;
  killsCapPerMatch: number;
  totalMatches: number;
  roomCode?: string;
}

interface CreateTournamentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (tournament: TournamentView) => void;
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

function buildDefaults(): TournamentFormValues {
  return {
    title: "",
    description: "",
    coverUrl: "",
    startsAt: toLocalInput(new Date(Date.now() + 24 * 60 * 60 * 1000)),
    maxTeams: 20,
    format: "match_point",
    matchPointThreshold: 50,
    killsCapPerMatch: 0,
    totalMatches: 6,
    roomCode: "",
  };
}

export function CreateTournamentDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateTournamentDialogProps) {
  const queryClient = useQueryClient();
  const defaults = useMemo(buildDefaults, []);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<TournamentFormValues>({
    resolver: zodResolver(createTournamentSchema),
    defaultValues: defaults,
    mode: "onSubmit",
  });

  const format = watch("format");

  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const mutation = useMutation({
    mutationFn: (payload: CreateTournamentPayload) =>
      api.post<TournamentView>("/admin/tournaments", payload),
    onSuccess: (created) => {
      toast.success(`赛事《${created.title}》已创建，状态为筹备中`);
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(created.id) });
      onCreated?.(created);
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    const description = values.description.trim();
    const coverUrl = values.coverUrl.trim();
    const roomCode = values.roomCode.trim();
    const payload: CreateTournamentPayload = {
      title: values.title.trim(),
      startsAt: new Date(values.startsAt).toISOString(),
      maxTeams: values.maxTeams,
      format: values.format,
      matchPointThreshold: values.matchPointThreshold,
      killsCapPerMatch: values.killsCapPerMatch,
      totalMatches: values.totalMatches,
    };
    if (description) payload.description = description;
    if (coverUrl) payload.coverUrl = coverUrl;
    if (roomCode) payload.roomCode = roomCode;
    mutation.mutate(payload);
  });

  const pending = isSubmitting || mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="创建赛事"
      description="创建后赛事处于筹备中，需在赛程控制里手动开放报名。"
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="create-tournament-form" disabled={pending}>
            <Plus className="h-4 w-4" />
            {pending ? "创建中" : "创建赛事"}
          </Button>
        </>
      }
    >
      <form id="create-tournament-form" onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field>
          <Label htmlFor="title">赛事标题</Label>
          <Input
            id="title"
            placeholder="例：ApexNexus 冬季邀请赛"
            maxLength={60}
            {...register("title")}
          />
          <FieldError>{errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="description">赛事说明</Label>
          <Textarea
            id="description"
            placeholder="赛制、规则、参赛要求简述"
            maxLength={400}
            rows={3}
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="coverUrl">封面图地址</Label>
            <Input
              id="coverUrl"
              placeholder="https://..."
              maxLength={500}
              {...register("coverUrl")}
            />
            <FieldError>{errors.coverUrl?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="startsAt">开赛时间</Label>
            <Input id="startsAt" type="datetime-local" {...register("startsAt")} />
            <FieldError>{errors.startsAt?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="format">赛制</Label>
            <Select id="format" {...register("format")}>
              <option value="match_point">ALGS 赛点制</option>
              <option value="points">常规积分制</option>
            </Select>
            <FieldError>{errors.format?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="maxTeams">队伍上限</Label>
            <Input
              id="maxTeams"
              type="number"
              min={2}
              max={20}
              className="font-mono tabular-nums"
              {...register("maxTeams", { valueAsNumber: true })}
            />
            <FieldError>{errors.maxTeams?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field>
            <Label htmlFor="matchPointThreshold">赛点门槛</Label>
            <Input
              id="matchPointThreshold"
              type="number"
              min={10}
              max={200}
              className="font-mono tabular-nums"
              {...register("matchPointThreshold", { valueAsNumber: true })}
            />
            <FieldError>{errors.matchPointThreshold?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="killsCapPerMatch">单局击杀上限</Label>
            <Input
              id="killsCapPerMatch"
              type="number"
              min={0}
              max={30}
              className="font-mono tabular-nums"
              {...register("killsCapPerMatch", { valueAsNumber: true })}
            />
            <FieldError>{errors.killsCapPerMatch?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="totalMatches">总局数</Label>
            <Input
              id="totalMatches"
              type="number"
              min={1}
              max={20}
              className="font-mono tabular-nums"
              {...register("totalMatches", { valueAsNumber: true })}
            />
            <FieldError>{errors.totalMatches?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="roomCode">房间码（可留空，赛前再下发）</Label>
          <Input
            id="roomCode"
            placeholder="APEX-7421"
            maxLength={40}
            className="font-mono uppercase tracking-[0.2em]"
            {...register("roomCode")}
          />
          <FieldError>{errors.roomCode?.message}</FieldError>
        </Field>

        <div className="space-y-1.5 border border-line/70 bg-black/30 px-3 py-2.5 text-[11px] leading-relaxed text-muted">
          <p className="flex items-center gap-1.5 text-flare">
            <Sparkles className="h-3.5 w-3.5" />
            {format === "match_point"
              ? "赛点制：先到门槛的队在下一局吃鸡即夺冠，积分榜随即冻结。"
              : "积分制：按总积分排名，全部对局打完后公布冠军。"}
          </p>
          <p className="flex items-center gap-1.5">
            <CalendarClock className="h-3.5 w-3.5" />
            单局击杀上限填 0 表示不限制，按实际击杀计分。
          </p>
        </div>
      </form>
    </Dialog>
  );
}

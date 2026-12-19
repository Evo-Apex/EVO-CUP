import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Info, Loader2, Send } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import {
  TOURNAMENT_MODES,
  APPLICATION_MAX_TEAMS_MIN,
  tournamentModeDefaultTeams,
  tournamentModeMeta,
  tournamentModeTeamCap,
} from "@/features/applications/meta";
import { applicationKeys, createApplication } from "@/features/applications/api";
import { applicationSchema, type ApplicationFormValues } from "@/features/applications/schema";
import type { CreateApplicationInput } from "@/features/applications/types";
import { mapOptionsForMode } from "@/lib/maps";
import type { TournamentMode } from "@/lib/types";

/** Date → `<input type="datetime-local">` 需要的本地时间串（不带时区）。 */
function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 默认计划时间：7 天后的晚上 8 点（社区赛最常见的档期）。 */
function defaultScheduledAt(): string {
  const date = new Date();
  date.setDate(date.getDate() + 7);
  date.setHours(20, 0, 0, 0);
  return toLocalInputValue(date);
}

/** 默认模式固定大逃杀：社区赛九成是 20 队大逃杀，其余模式用户主动改。 */
const DEFAULT_MODE: TournamentMode = "battle_royale";

function buildDefaults(): ApplicationFormValues {
  return {
    title: "",
    description: "",
    format: "points",
    mode: DEFAULT_MODE,
    map: "",
    maxTeams: tournamentModeDefaultTeams(DEFAULT_MODE),
    scheduledAt: defaultScheduledAt(),
    contact: "",
  };
}

/**
 * 社区办赛申请表（RHF + Zod）。
 * 提交成功后刷新「我的办赛申请」状态条，并给一条 toast。
 */
export function ApplicationFormDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const form = useForm<ApplicationFormValues>({
    resolver: zodResolver(applicationSchema),
    defaultValues: buildDefaults(),
  });

  // 只在打开时重置，避免父级重渲染把正在填的内容清空。
  useEffect(() => {
    if (!open) return;
    form.reset(buildDefaults());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mode = form.watch("mode");
  const modeMeta = tournamentModeMeta(mode);
  const teamCap = tournamentModeTeamCap(mode);

  /**
   * 换模式时把队伍上限预填成该模式的默认值（20 / 4 / 2）。
   * 为什么要覆盖用户已填的值：选了「竞技场」却留着 20 队的上限，
   * 审核通过后会直接建出一场永远报不满的赛事；默认值至少是可用的。
   * 用户之后仍可手动改，改动受 teamCap 限制。
   */
  const changeMode = (next: TournamentMode) => {
    form.setValue("mode", next, { shouldDirty: true });
    form.setValue("maxTeams", tournamentModeDefaultTeams(next), {
      shouldDirty: true,
      shouldValidate: true,
    });
    // 波 P10：换模式时旧地图可能不在新白名单里，不在就清掉。
    const current = form.getValues("map");
    if (current && !mapOptionsForMode(next).some((option) => option.id === current)) {
      form.setValue("map", "", { shouldDirty: true });
    }
  };

  const mutation = useMutation({
    mutationFn: (values: ApplicationFormValues) => {
      // 类型写成交集：CreateApplicationInput 由公共契约维护，mode 是本次新增字段，
      // 这里声明成额外字段而不是去改不属于本任务的 types.ts。
      const input: CreateApplicationInput & { mode: TournamentMode } = {
        title: values.title.trim(),
        description: values.description.trim(),
        format: values.format,
        mode: values.mode,
        map: values.map,
        maxTeams: values.maxTeams,
        scheduledAt: new Date(values.scheduledAt).toISOString(),
        contact: values.contact.trim(),
      };
      return createApplication(input);
    },
    onSuccess: () => {
      toast.success("办赛申请已提交，审核结果会写进站内通知");
      void queryClient.invalidateQueries({ queryKey: applicationKeys.mine() });
      form.reset(buildDefaults());
      onOpenChange(false);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const submit = form.handleSubmit((values) => mutation.mutate(values));

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="申请办赛"
      description="通过后自动生成 draft 赛事，补齐房间码与局数即可开放报名。"
      className="max-w-2xl"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="application-form" disabled={mutation.isPending}>
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            提交申请
          </Button>
        </>
      }
    >
      <form id="application-form" className="space-y-4" onSubmit={submit}>
        <Field>
          <Label htmlFor="application-title">赛事标题</Label>
          <Input
            id="application-title"
            maxLength={120}
            placeholder="例如 Nexus 周末三人排位杯"
            autoComplete="off"
            {...form.register("title")}
          />
          <FieldError>{form.formState.errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="application-description">办赛说明</Label>
          <Textarea
            id="application-description"
            maxLength={2000}
            rows={5}
            placeholder="赛程安排、参赛门槛、奖励、房间与直播安排…"
            {...form.register("description")}
          />
          <FieldError>{form.formState.errors.description?.message}</FieldError>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="application-format">赛制</Label>
            <Select id="application-format" {...form.register("format")}>
              <option value="points">常规积分制</option>
              <option value="match_point">ALGS 赛点制</option>
            </Select>
            <FieldError>{form.formState.errors.format?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="application-mode">比赛模式</Label>
            <Select
              id="application-mode"
              value={mode}
              onChange={(event) => changeMode(event.target.value as TournamentMode)}
            >
              {TOURNAMENT_MODES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} · {item.defaultTeams} 队
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] leading-relaxed tracking-[0.1em] text-muted">
              {modeMeta.rule}
            </p>
            <FieldError>{form.formState.errors.mode?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="application-map">地图（可选，按模式白名单）</Label>
            <Select id="application-map" {...form.register("map")}>
              <option value="">未选地图</option>
              {mapOptionsForMode(mode).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
            <FieldError>{form.formState.errors.map?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="application-max-teams">队伍上限</Label>
            <Input
              id="application-max-teams"
              type="number"
              inputMode="numeric"
              min={APPLICATION_MAX_TEAMS_MIN}
              max={teamCap}
              {...form.register("maxTeams", { valueAsNumber: true })}
            />
            <p className="mt-1 font-mono text-[11px] uppercase leading-relaxed tracking-[0.12em] text-muted">
              {modeMeta.label}默认 {modeMeta.defaultTeams} 队 · 最多 {teamCap} 队
            </p>
            <FieldError>{form.formState.errors.maxTeams?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="application-scheduled-at">计划开赛时间</Label>
            <Input
              id="application-scheduled-at"
              type="datetime-local"
              {...form.register("scheduledAt")}
            />
            <FieldError>{form.formState.errors.scheduledAt?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="application-contact">联系方式</Label>
          <Input
            id="application-contact"
            maxLength={160}
            placeholder="QQ / 微信 / Discord"
            autoComplete="off"
            {...form.register("contact")}
          />
          <FieldError>{form.formState.errors.contact?.message}</FieldError>
        </Field>

        <p className="flex items-start gap-2 border border-line/70 bg-panel-2/40 px-3 py-2 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
          每人最多同时挂 3 条待审申请；审核结果与驳回理由会显示在页面顶部的状态条里。比赛模式决定默认队伍数与计分口径，需在申请时一次选定。
        </p>
      </form>
    </Dialog>
  );
}

export default ApplicationFormDialog;

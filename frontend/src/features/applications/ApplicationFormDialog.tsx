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
  APPLICATION_DEFAULT_MAX_TEAMS,
  APPLICATION_MAX_TEAMS_MAX,
  APPLICATION_MAX_TEAMS_MIN,
} from "@/features/applications/meta";
import { applicationKeys, createApplication } from "@/features/applications/api";
import { applicationSchema, type ApplicationFormValues } from "@/features/applications/schema";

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

function buildDefaults(): ApplicationFormValues {
  return {
    title: "",
    description: "",
    format: "points",
    maxTeams: APPLICATION_DEFAULT_MAX_TEAMS,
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

  const mutation = useMutation({
    mutationFn: (values: ApplicationFormValues) =>
      createApplication({
        title: values.title.trim(),
        description: values.description.trim(),
        format: values.format,
        maxTeams: values.maxTeams,
        scheduledAt: new Date(values.scheduledAt).toISOString(),
        contact: values.contact.trim(),
      }),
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
      description="管理员通过后会自动生成一场 draft 赛事，你再补齐房间码与局数即可开放报名。"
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
            <Label htmlFor="application-max-teams">队伍上限</Label>
            <Input
              id="application-max-teams"
              type="number"
              inputMode="numeric"
              min={APPLICATION_MAX_TEAMS_MIN}
              max={APPLICATION_MAX_TEAMS_MAX}
              {...form.register("maxTeams", { valueAsNumber: true })}
            />
            <FieldError>{form.formState.errors.maxTeams?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="application-scheduled-at">计划开赛时间</Label>
            <Input
              id="application-scheduled-at"
              type="datetime-local"
              {...form.register("scheduledAt")}
            />
            <FieldError>{form.formState.errors.scheduledAt?.message}</FieldError>
          </Field>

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
        </div>

        <p className="flex items-start gap-2 border border-line/70 bg-panel-2/40 px-3 py-2 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
          每人最多同时挂 3 条待审申请；审核结果与驳回理由会显示在页面顶部的状态条里。
        </p>
      </form>
    </Dialog>
  );
}

export default ApplicationFormDialog;

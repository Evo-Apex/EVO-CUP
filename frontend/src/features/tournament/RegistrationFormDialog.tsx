import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Loader2, ShieldAlert, Ticket } from "lucide-react";
import { useEffect } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { api } from "@/lib/api";
import type { RegistrationView, TeamView } from "@/lib/types";

/**
 * 报名资料表单：联系 QQ、上赛季排位段位截图、赛季徽章，
 * 以及从所选战队主力自动生成的阵容预览（昵称与段位截图可改）。
 */

const rosterEntrySchema = z.object({
  nickname: z
    .string()
    .trim()
    .min(1, "请填写昵称")
    .max(32, "昵称最多 32 个字符"),
  eaId: z.string().trim().max(64, "EA ID 最多 64 个字符"),
  rankTier: z.string().trim().max(32, "段位最多 32 个字符"),
  rankScreenshotUrl: z.string().trim().max(512, "截图链接最多 512 个字符"),
});

const registrationSchema = z.object({
  contactQq: z
    .string()
    .trim()
    .regex(/^\d{5,12}$/, "QQ 号需为 5-12 位数字"),
  lastRankScreenshotUrl: z
    .string()
    .trim()
    .min(1, "请填写上赛季段位截图链接")
    .max(512, "截图链接最多 512 个字符")
    .refine(
      (value) => /^(https?:\/\/|\/)/i.test(value),
      "请填写 http(s) 开头的图片链接",
    ),
  seasonBadges: z.string().trim().max(200, "徽章文本最多 200 个字符"),
  roster: z
    .array(rosterEntrySchema)
    .min(1, "至少需要 1 名主力")
    .max(4, "报名阵容最多 4 人"),
});

type RegistrationValues = z.infer<typeof registrationSchema>;
type RosterValues = RegistrationValues["roster"][number];

const EMPTY_FORM: RegistrationValues = {
  contactQq: "",
  lastRankScreenshotUrl: "",
  seasonBadges: "",
  roster: [{ nickname: "", eaId: "", rankTier: "", rankScreenshotUrl: "" }],
};

/** 用所选战队的主力（非替补）生成默认阵容；最多 3 人。 */
function buildDefaults(team: TeamView | null): RegistrationValues {
  const starters = (team?.members ?? [])
    .filter((member) => member.role !== "sub")
    .slice(0, 3)
    .map<RosterValues>((member) => ({
      nickname: member.username,
      eaId: member.eaId,
      rankTier: member.rankTier,
      rankScreenshotUrl: "",
    }));
  return {
    ...EMPTY_FORM,
    roster: starters.length > 0 ? starters : EMPTY_FORM.roster,
  };
}

/** 逗号分隔的徽章串 → 数组（中英文逗号、顿号都认）。 */
function parseBadges(raw: string): string[] {
  return raw
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function RegistrationFormDialog({
  open,
  onOpenChange,
  tournamentId,
  team,
  onRegistered,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tournamentId: string;
  team: TeamView | null;
  onRegistered: () => void;
}) {
  const form = useForm<RegistrationValues>({
    resolver: zodResolver(registrationSchema),
    defaultValues: buildDefaults(team),
  });
  const roster = useFieldArray({ control: form.control, name: "roster" });
  const teamId = team?.id ?? "";

  /**
   * 只在「打开」或「切战队」时重置：面板里有每秒 tick 引发的父级重渲染，
   * 若把 team 对象塞进依赖，正在填的表会被反复清空。
   */
  useEffect(() => {
    if (!open) return;
    form.reset(buildDefaults(team));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, teamId]);

  const mutation = useMutation({
    mutationFn: (values: RegistrationValues) =>
      api.post<RegistrationView>(`/tournaments/${tournamentId}/register`, {
        teamId,
        contactQq: values.contactQq.trim(),
        lastRankScreenshotUrl: values.lastRankScreenshotUrl.trim(),
        seasonBadges: parseBadges(values.seasonBadges),
        roster: values.roster.map((entry) => ({
          nickname: entry.nickname.trim(),
          eaId: entry.eaId.trim(),
          rankTier: entry.rankTier.trim(),
          rankScreenshotUrl: entry.rankScreenshotUrl.trim(),
        })),
      }),
    onSuccess: () => {
      toast.success("报名已提交，等待裁判确认");
      form.reset(buildDefaults(team));
      onRegistered();
      onOpenChange(false);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!team) return null;

  const submit = form.handleSubmit((values) => mutation.mutate(values));

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="提交报名资料"
      description={`${team.name} · ${team.tag} —— 资料仅队长与裁判可见，不会出现在公开报名列表。`}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="registration-form" disabled={mutation.isPending}>
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Ticket className="h-4 w-4" />
            )}
            提交报名
          </Button>
        </>
      }
    >
      <form id="registration-form" className="space-y-4" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="registration-qq">联系 QQ</Label>
            <Input
              id="registration-qq"
              inputMode="numeric"
              maxLength={12}
              placeholder="5-12 位数字"
              autoComplete="off"
              {...form.register("contactQq")}
            />
            <FieldError>{form.formState.errors.contactQq?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="registration-badges">全赛季徽章（逗号分隔）</Label>
            <Input
              id="registration-badges"
              placeholder="例如 赛季冠军, 钻石先锋"
              maxLength={200}
              {...form.register("seasonBadges")}
            />
            <FieldError>{form.formState.errors.seasonBadges?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="registration-screenshot">上赛季排位段位截图 URL</Label>
          <Input
            id="registration-screenshot"
            placeholder="https://..."
            maxLength={512}
            {...form.register("lastRankScreenshotUrl")}
          />
          <FieldError>{form.formState.errors.lastRankScreenshotUrl?.message}</FieldError>
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              主力阵容（{roster.fields.length}/3）
            </span>
            <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              EA ID 与段位取自账号
            </span>
          </div>

          {form.formState.errors.roster?.message ? (
            <FieldError>{form.formState.errors.roster.message}</FieldError>
          ) : null}

          {roster.fields.map((item, index) => {
            const errors = form.formState.errors.roster?.[index];
            return (
              <div
                key={item.id}
                className="space-y-2 border border-line/70 bg-panel-2/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-ember">
                    主力 {index + 1}
                  </span>
                  <Badge tone="default">{item.rankTier || "未定级"}</Badge>
                </div>

                <Field>
                  <Label htmlFor={`registration-nickname-${index}`}>昵称</Label>
                  <Input
                    id={`registration-nickname-${index}`}
                    maxLength={32}
                    placeholder="战场昵称"
                    {...form.register(`roster.${index}.nickname`)}
                  />
                  <FieldError>{errors?.nickname?.message}</FieldError>
                </Field>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="border border-line/60 bg-void/40 px-3 py-2">
                    <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                      EA ID
                    </div>
                    <div className="mt-0.5 truncate text-xs text-ink">
                      {item.eaId || "未填写"}
                    </div>
                  </div>
                  <div className="border border-line/60 bg-void/40 px-3 py-2">
                    <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                      段位
                    </div>
                    <div className="mt-0.5 truncate text-xs text-ink">
                      {item.rankTier || "未定级"}
                    </div>
                  </div>
                </div>

                <Field>
                  <Label htmlFor={`registration-roster-shot-${index}`}>
                    段位截图 URL（可留空）
                  </Label>
                  <Input
                    id={`registration-roster-shot-${index}`}
                    maxLength={512}
                    placeholder="https://..."
                    {...form.register(`roster.${index}.rankScreenshotUrl`)}
                  />
                  <FieldError>{errors?.rankScreenshotUrl?.message}</FieldError>
                </Field>

                {/* 预览用的只读字段仍需随表单提交，避免后端丢掉 EA ID 与段位。 */}
                <input type="hidden" {...form.register(`roster.${index}.eaId`)} />
                <input type="hidden" {...form.register(`roster.${index}.rankTier`)} />
              </div>
            );
          })}
        </div>

        <p className="flex items-start gap-2 border border-line/70 bg-panel-2/40 px-3 py-2 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
          QQ、段位截图与阵容只保存在报名记录里，公开报名列表仅展示战队与状态。
        </p>
      </form>
    </Dialog>
  );
}

export default RegistrationFormDialog;

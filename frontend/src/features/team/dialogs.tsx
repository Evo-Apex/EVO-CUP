import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect } from "react";
import { Controller, useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { POSITION_VALUES, PositionPicker } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import type { LFTView, TeamView } from "@/lib/types";


interface DialogControl {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const createTeamSchema = z.object({
  // 队名口径与后端 teamNamePattern（^[A-Za-z]{3,24}$）逐字对齐：
  // 队名会进记分表与直播画面，中文 / 空格 / 数字一律不收，前端先拦一道，
  // 否则用户填完整个表单才被后端 400 打回，队徽还得重传。
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3,24}$/, "战队名只能包含英文字母，3-24 位"),
  tag: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,5}$/, "标签必须是 2-5 位字母或数字"),
  // 上传接口返回的是站内路径（/uploads/team-logo/...），不能只用 z.url() 校验。
  logoUrl: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^(https?:\/\/|\/)/i.test(value),
      "请输入 http(s) 开头的图片链接或站内路径",
    ),
  description: z.string().trim().max(160, "简介最多 160 个字符"),
});

type CreateTeamValues = z.infer<typeof createTeamSchema>;

export function CreateTeamDialog({ open, onOpenChange }: DialogControl) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const form = useForm<CreateTeamValues>({
    resolver: zodResolver(createTeamSchema),
    defaultValues: { name: "", tag: "", logoUrl: "", description: "" },
  });

  const mutation = useMutation({
    mutationFn: (values: CreateTeamValues) =>
      api.post<TeamView>("/teams", {
        name: values.name,
        tag: values.tag.toUpperCase(),
        logoUrl: values.logoUrl.length > 0 ? values.logoUrl : undefined,
        description: values.description.length > 0 ? values.description : undefined,
      }),
    onSuccess: (team) => {
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      // 新队一律落 pending（后端 CreateTeam 里写死），所以文案要说「等审核」，
      // 否则队长会以为队员立刻能申请进来。
      toast.success("战队已创建，等赛事组审核通过");
      form.reset();
      onOpenChange(false);
      navigate(`/teams/${team.id}`);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  useEffect(() => {
    if (!open) {
      form.reset();
    }
  }, [open, form]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="创建战队"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="create-team-form" disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            提交建立
          </Button>
        </>
      }
    >
      <form
        id="create-team-form"
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <Field>
          <Label htmlFor="team-name">战队名称（3-24 位英文字母）</Label>
          <Input
            id="team-name"
            placeholder="例如 NeonWraiths"
            maxLength={24}
            autoComplete="off"
            {...form.register("name")}
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            只能包含英文字母，不能有空格 / 数字 / 中文
          </p>
          <FieldError>{form.formState.errors.name?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="team-tag">战队标签（2-5 位，自动转大写）</Label>
          <Input
            id="team-tag"
            placeholder="NEO"
            maxLength={5}
            className="font-mono uppercase tracking-[0.3em]"
            {...form.register("tag")}
          />
          <FieldError>{form.formState.errors.tag?.message}</FieldError>
        </Field>

        <Field>
          {/* 队徽只能在这个弹窗里设置：后端没有 PATCH /teams/:id，建完就改不了 */}
          <Controller
            control={form.control}
            name="logoUrl"
            render={({ field }) => (
              <ImageUpload
                kind="team-logo"
                label="队徽（可选）"
                value={field.value}
                onChange={field.onChange}
                disabled={mutation.isPending}
                hint="单张不超过 2MB"
              />
            )}
          />
          <FieldError>{form.formState.errors.logoUrl?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="team-desc">战队简介（选填）</Label>
          <Textarea
            id="team-desc"
            placeholder="惯用打法、训练时段、招募要求……"
            maxLength={160}
            {...form.register("description")}
          />
          <FieldError>{form.formState.errors.description?.message}</FieldError>
        </Field>
      </form>
    </Dialog>
  );
}

const lftSchema = z.object({
  note: z
    .string()
    .trim()
    .min(8, "至少写 8 个字，说明打法与在线时段")
    .max(200, "求组队说明最多 200 个字"),
  preferredRoles: z
    .array(z.enum(POSITION_VALUES))
    .min(1, "至少选择一个常用定位")
    .max(3, "最多选择三个常用定位"),
});

export type LftFormValues = z.infer<typeof lftSchema>;

export function LftEditorDialog({
  open,
  onOpenChange,
  initial,
}: DialogControl & { initial?: LFTView | null }) {
  const queryClient = useQueryClient();

  const form = useForm<LftFormValues>({
    resolver: zodResolver(lftSchema),
    defaultValues: {
      note: initial?.note ?? "",
      preferredRoles: initial?.preferredRoles ?? [],
    },
  });

  useEffect(() => {
    if (!open) return;
    form.reset({
      note: initial?.note ?? "",
      preferredRoles: initial?.preferredRoles ?? [],
    });
  }, [open, initial?.id, form, initial?.note]);

  const mutation = useMutation({
    mutationFn: (values: LftFormValues) => api.put<LFTView>("/me/lft", values),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.myLft() });
      void queryClient.invalidateQueries({ queryKey: ["lft"] });
      toast.success("求组队信息已更新");
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? "编辑求组队卡片" : "发布求组队"}
      description="公开定位后，队长可直接发出入队邀请。"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="lft-form" disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {initial ? "保存更新" : "公开发布"}
          </Button>
        </>
      }
    >
      <form
        id="lft-form"
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <Field>
          <Label>常用定位（可多选）</Label>
          <Controller
            control={form.control}
            name="preferredRoles"
            render={({ field }) => (
              <PositionPicker value={field.value} onChange={field.onChange} />
            )}
          />
          <FieldError>{form.formState.errors.preferredRoles?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="lft-note">求组队说明</Label>
          <Textarea
            id="lft-note"
            placeholder="擅长的英雄、在线时段、可接受的训练强度……"
            maxLength={200}
            {...form.register("note")}
          />
          <FieldError>{form.formState.errors.note?.message}</FieldError>
        </Field>
      </form>
    </Dialog>
  );
}

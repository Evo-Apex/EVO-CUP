import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Loader2, Radio } from "lucide-react";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { POSITION_VALUES, PositionPicker } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { RANK_TIERS, normalizeRank } from "@/lib/ranks";
import type { LFTView, RankTier, TeamView } from "@/lib/types";
import { cn } from "@/lib/utils";

/** z.enum 需要字面量元组，RANK_TIERS 是数组，这里收窄一次。 */
const RANK_TIER_VALUES = RANK_TIERS.map((item) => item.value) as [RankTier, ...RankTier[]];

interface DialogControl {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const createTeamSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, "战队名称至少 3 个字符")
    .max(24, "战队名称最多 24 个字符"),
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
      toast.success("战队创建成功，邀请码已生成，去召集队友吧");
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
      description="每支队伍 3 名主力 + 1 名替补，满 3 名主力即可报名赛事。"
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
          <Label htmlFor="team-name">战队名称</Label>
          <Input
            id="team-name"
            placeholder="例如 Neon Wraiths"
            maxLength={24}
            {...form.register("name")}
          />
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
                label="队徽（可留空）"
                value={field.value}
                onChange={field.onChange}
                disabled={mutation.isPending}
                hint="建队后暂不支持更换队徽，建议这次就选好，单张不超过 2MB"
              />
            )}
          />
          <FieldError>{form.formState.errors.logoUrl?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="team-desc">战术简介（可留空）</Label>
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

export function JoinTeamDialog({ open, onOpenChange }: DialogControl) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");

  const normalized = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6);
  const ready = normalized.length === 6;

  useEffect(() => {
    if (!open) setCode("");
  }, [open]);

  const preview = useQuery({
    queryKey: ["invite-preview", normalized],
    queryFn: () => api.get<TeamView>(`/invite-codes/${normalized}`),
    enabled: open && ready,
    retry: false,
    staleTime: 60_000,
  });

  const mutation = useMutation({
    mutationFn: (inviteCode: string) => api.post<TeamView>("/teams/join", { code: inviteCode }),
    onSuccess: (team) => {
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      toast.success(`已加入 ${team.name}`);
      setCode("");
      onOpenChange(false);
      navigate(`/teams/${team.id}`);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const previewError = preview.isError ? (preview.error as Error).message : null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="加入战队"
      description="输入队长给你的 6 位邀请码，先确认战队信息再提交。"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={!ready || mutation.isPending}
            onClick={() => mutation.mutate(normalized)}
          >
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            确认加入
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field>
          <Label htmlFor="invite-code">邀请码</Label>
          <Input
            id="invite-code"
            value={normalized}
            onChange={(event) => setCode(event.target.value)}
            placeholder="ABC123"
            maxLength={6}
            autoComplete="off"
            className="h-12 text-center font-mono text-xl uppercase tracking-[0.5em]"
          />
        </Field>

        <div
          className={cn(
            "clip-notch-sm min-h-[92px] border bg-black/30 p-4",
            preview.data ? "border-ember/40" : "border-line/80",
          )}
        >
          {!ready ? (
            <p className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              <Radio className="h-3.5 w-3.5" />
              输入完整邀请码后自动预览战队
            </p>
          ) : preview.isLoading ? (
            <p className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在校验邀请码
            </p>
          ) : previewError ? (
            <p className="font-mono text-[12px] leading-relaxed tracking-[0.12em] text-muted">
              预览失败：{previewError}
              <br />
              仍可点「确认加入」直接提交，服务端会再校验一次。
            </p>
          ) : preview.data ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-display text-lg font-bold uppercase tracking-[0.08em] text-white">
                  {preview.data.name}
                </span>
                <span className="border border-ember/40 bg-ember/10 px-1.5 font-mono text-[12px] tracking-[0.2em] text-ember">
                  {preview.data.tag}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {preview.data.description
                  ? preview.data.description
                  : "队长还没有填写战术简介。"}
              </p>
              <p className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                当前阵容 {preview.data.memberCount}/4 人
                {preview.data.memberCount >= 4 ? " · 已满员，需队长先清出位置" : ""}
              </p>
            </div>
          ) : (
            <p className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              <ArrowRight className="h-3.5 w-3.5" />
              邀请码有效即可加入
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}

const lftSchema = z.object({
  note: z
    .string()
    .trim()
    .min(8, "至少写 8 个字，让队长了解你")
    .max(200, "求组队说明最多 200 个字"),
  preferredRoles: z
    .array(z.enum(POSITION_VALUES))
    .min(1, "至少选择一个常用定位")
    .max(3, "最多选择三个常用定位"),
  // 求组队必须带段位（队长靠它筛人），但 Select 的初始值可能为空，所以用 refine 而不是 enum 必填。
  // 显式标注返回 boolean：TS 5.5 会把 `value !== ""` 推断成类型谓词，
  // 那会把 zod 的输出类型窄化成 RankTier，"" 就塞不进表单默认值了。
  rankTier: z
    .union([z.literal(""), z.enum(RANK_TIER_VALUES)])
    .refine((value): boolean => value !== "", "请选择当前段位"),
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
      // 老 LFT 记录里可能存着中文段位名，统一收敛成枚举。
      rankTier: normalizeRank(initial?.rankTier),
    },
  });

  useEffect(() => {
    if (!open) return;
    form.reset({
      note: initial?.note ?? "",
      preferredRoles: initial?.preferredRoles ?? [],
      rankTier: normalizeRank(initial?.rankTier),
    });
  }, [open, initial?.id, form, initial?.note, initial?.rankTier]);

  const mutation = useMutation({
    mutationFn: (values: LftFormValues) => api.put<LFTView>("/me/lft", values),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.myLft() });
      void queryClient.invalidateQueries({ queryKey: ["lft"] });
      toast.success("求组队信息已更新，队长现在能看到你了");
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
      description="公开你的定位与段位，队长可以直接向你发出入队邀请。"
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
          <Label htmlFor="lft-tier">当前段位</Label>
          <Select id="lft-tier" {...form.register("rankTier")}>
            <option value="">未填写</option>
            {RANK_TIERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} · {item.hint}
              </option>
            ))}
          </Select>
          <FieldError>{form.formState.errors.rankTier?.message}</FieldError>
        </Field>

        <Field>
          <Label>常用定位（最多 3 个）</Label>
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

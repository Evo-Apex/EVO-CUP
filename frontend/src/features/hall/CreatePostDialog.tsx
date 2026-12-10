import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Link2, Film, ImageIcon } from "lucide-react";
import { useEffect } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { useHallCreatePost } from "@/features/hall/hooks";
import { normalizeUrl, isWebUrl, parseMedia, postTypeMeta, POST_TYPES, REGION_PRESETS } from "@/features/hall/meta";
import { POSITION_OPTIONS, POSITION_VALUES, PositionPicker } from "@/features/team/shared";
import type { HallPost, HallPostType, User } from "@/lib/types";
import { cn } from "@/lib/utils";

const urlField = z
  .string()
  .trim()
  .max(512, "链接最多 512 个字符")
  .refine((value) => value.length === 0 || isWebUrl(value), "请填写 http(s) 开头的链接");

const hallPostSchema = z
  .object({
    type: z.enum(["recruit", "lfg", "clip"]),
    title: z.string().trim().min(4, "标题至少 4 个字").max(60, "标题最多 60 个字"),
    body: z.string().trim().min(10, "正文至少 10 个字").max(1200, "正文最多 1200 个字"),
    rankTier: z.string().trim().max(16, "段位最多 16 个字符"),
    positions: z.array(z.enum(POSITION_VALUES)).max(3, "最多选择 3 个位置"),
    region: z.string().trim().max(24, "地区最多 24 个字符"),
    contact: z.string().trim().max(64, "联系方式最多 64 个字符"),
    mediaUrl: urlField,
    coverUrl: urlField,
    slots: z.coerce.number().int("请填写整数").min(0, "至少 0 个空缺").max(4, "最多 4 个空缺"),
  })
  .superRefine((values, ctx) => {
    const teamPost = values.type === "recruit" || values.type === "lfg";

    if (teamPost && values.rankTier.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rankTier"], message: "招募/求组帖请填写段位" });
    }
    if (teamPost && values.positions.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["positions"], message: "至少选择一个位置" });
    }
    if (teamPost && values.contact.length < 2) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contact"], message: "请留下联系方式" });
    }
    if (values.type === "recruit" && values.slots < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slots"], message: "招募帖至少空缺 1 位" });
    }
  });

type HallPostValues = z.infer<typeof hallPostSchema>;

function buildDefaults(user: User | null, preset?: HallPostType): HallPostValues {
  return {
    type: preset ?? "recruit",
    title: "",
    body: "",
    rankTier: (user?.rankTier ?? "").trim(),
    positions: (user?.preferredRoles ?? []).slice(0, 3),
    region: "",
    contact: "",
    mediaUrl: "",
    coverUrl: "",
    slots: (preset ?? "recruit") === "clip" ? 0 : 1,
  };
}

/**
 * 发帖弹窗（RHF + Zod）：
 * 类型 / 标题 / 正文 / 段位 / 位置多选 / 地区 / 联系方式 / 素材链接 / 封面链接 / 空缺位。
 * 招募与求组必须带段位、位置与联系方式；招募帖至少空缺 1 位 —— 都在 superRefine 里校验。
 */
export function CreatePostDialog({
  open,
  onOpenChange,
  presetType,
  user,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  presetType?: HallPostType;
  user: User | null;
  onCreated?: (post: HallPost) => void;
}) {
  const form = useForm<HallPostValues>({
    resolver: zodResolver(hallPostSchema),
    defaultValues: buildDefaults(user, presetType),
  });

  // 只按「打开」重置：弹窗里的 watcher 每敲一个字都会重渲染，不能把 user 塞进依赖里反复清空。
  useEffect(() => {
    if (!open) return;
    form.reset(buildDefaults(user, presetType));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, presetType]);

  const mutation = useHallCreatePost((post) => {
    form.reset(buildDefaults(user, presetType));
    onOpenChange(false);
    onCreated?.(post);
  });

  const mediaPreview = parseMedia(form.watch("mediaUrl"));
  const regionValue = form.watch("region");
  const positionsValue = form.watch("positions");
  const typeValue = form.watch("type");

  const onSubmit = (values: HallPostValues) => {
    mutation.mutate({
      type: values.type,
      title: values.title,
      body: values.body,
      rankTier: values.rankTier,
      positions: values.positions,
      region: values.region,
      contact: values.contact,
      mediaUrl: normalizeUrl(values.mediaUrl),
      coverUrl: normalizeUrl(values.coverUrl),
      slots: values.slots,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="发布大厅帖"
      description="选好类型再写清楚需求，队友和战队会顺着段位、位置找到你。"
      className="max-w-2xl"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="hall-post-form" disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            发布到大厅
          </Button>
        </>
      }
    >
      <form
        id="hall-post-form"
        className="max-h-[60vh] space-y-4 overflow-y-auto pr-1"
        onSubmit={form.handleSubmit(onSubmit)}
      >
        <Field>
          <Label>帖子类型</Label>
          <Controller
            control={form.control}
            name="type"
            render={({ field }) => (
              <div className="grid gap-2 sm:grid-cols-3">
                {POST_TYPES.map((meta) => {
                  const active = field.value === meta.value;
                  return (
                    <button
                      key={meta.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        field.onChange(meta.value);
                        const slots = form.getValues("slots");
                        if (meta.value === "clip" && slots !== 0) form.setValue("slots", 0);
                        if (meta.value !== "clip" && slots < 1) form.setValue("slots", 1);
                      }}
                      className={cn(
                        "clip-notch-sm border p-2.5 text-left transition-colors",
                        active
                          ? "border-ember/60 bg-ember/10"
                          : "border-line bg-white/[0.03] hover:border-line/80",
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={cn("font-display text-sm", active ? "text-ember" : "text-muted")}
                        >
                          {meta.glyph}
                        </span>
                        <span
                          className={cn(
                            "font-display text-xs font-semibold uppercase tracking-[0.12em]",
                            active ? "text-ember" : "text-ink",
                          )}
                        >
                          {meta.label}
                        </span>
                      </span>
                      <span className="mt-1 block text-[12px] leading-relaxed text-muted">{meta.hint}</span>
                    </button>
                  );
                })}
              </div>
            )}
          />
          <FieldError>{form.formState.errors.type?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="hall-title">标题</Label>
          <Input
            id="hall-title"
            placeholder="例如 钻石 II 双排找固定队友"
            maxLength={60}
            {...form.register("title")}
          />
          <FieldError>{form.formState.errors.title?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="hall-body">正文</Label>
          <Textarea
            id="hall-body"
            placeholder="写清打法风格、在线时段、训练强度与硬性要求……"
            maxLength={1200}
            className="min-h-28"
            {...form.register("body")}
          />
          <FieldError>{form.formState.errors.body?.message}</FieldError>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="hall-rank">段位</Label>
            <Input
              id="hall-rank"
              placeholder="例如 钻石 II"
              maxLength={16}
              {...form.register("rankTier")}
            />
            <FieldError>{form.formState.errors.rankTier?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="hall-contact">联系方式</Label>
            <Input
              id="hall-contact"
              placeholder="QQ / 微信 / Discord"
              maxLength={64}
              {...form.register("contact")}
            />
            <FieldError>{form.formState.errors.contact?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label>位置（最多 3 个）</Label>
          <Controller
            control={form.control}
            name="positions"
            render={({ field }) => (
              <PositionPicker value={field.value} onChange={field.onChange} />
            )}
          />
          <FieldError>{form.formState.errors.positions?.message}</FieldError>
          <p className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-muted/70">
            {positionsValue.length === 0
              ? "素材帖可留空 · 招募/求组至少 1 个"
              : `已选 ${positionsValue.length} / 3`}
          </p>
        </Field>

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <Field>
            <Label htmlFor="hall-region">地区</Label>
            <Input
              id="hall-region"
              placeholder="国服 / 亚服 / 主机服"
              maxLength={24}
              {...form.register("region")}
            />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {REGION_PRESETS.map((region) => {
                const active = regionValue === region;
                return (
                  <button
                    key={region}
                    type="button"
                    aria-pressed={active}
                    onClick={() => form.setValue("region", active ? "" : region, { shouldDirty: true })}
                    className={cn(
                      "border px-1.5 py-0.5 font-mono text-[13px] tracking-[0.12em] transition-colors",
                      active
                        ? "border-ember/60 bg-ember/15 text-ember"
                        : "border-line bg-white/[0.03] text-muted hover:text-ink",
                    )}
                  >
                    {region}
                  </button>
                );
              })}
            </div>
            <FieldError>{form.formState.errors.region?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="hall-slots">空缺位</Label>
            <Input
              id="hall-slots"
              type="number"
              inputMode="numeric"
              min={0}
              max={4}
              className="h-10"
              {...form.register("slots")}
            />
            <FieldError>{form.formState.errors.slots?.message}</FieldError>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted/70">招募帖至少 1 位</p>
          </Field>
        </div>

        <Field>
          <Label htmlFor="hall-media">素材链接（YouTube / B 站 / 其它外链）</Label>
          <div className="relative">
            <Film className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              id="hall-media"
              placeholder="https://www.bilibili.com/video/BV..."
              maxLength={512}
              className="pl-8"
              {...form.register("mediaUrl")}
            />
          </div>
          <FieldError>{form.formState.errors.mediaUrl?.message}</FieldError>
          <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-muted/70">
            <Link2 className="h-2.5 w-2.5" />
            {mediaPreview
              ? `识别为 ${mediaPreview.label}${mediaPreview.id ? ` · ${mediaPreview.id}` : ""} 外链卡`
              : "留空则只用封面图"}
          </p>
        </Field>

        <Field>
          <Label htmlFor="hall-cover">封面链接（可留空）</Label>
          <div className="relative">
            <ImageIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              id="hall-cover"
              placeholder="https://.../cover.jpg"
              maxLength={512}
              className="pl-8"
              {...form.register("coverUrl")}
            />
          </div>
          <FieldError>{form.formState.errors.coverUrl?.message}</FieldError>
          <p className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-muted/70">
            {postTypeMeta(typeValue).label}帖会优先展示素材卡，其次才是封面
          </p>
        </Field>

        <p className="border-t border-line/70 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.12em] text-muted/70">
          可选位置：{POSITION_OPTIONS.map((option) => option.label).join(" / ")}
        </p>
      </form>
    </Dialog>
  );
}

export default CreatePostDialog;

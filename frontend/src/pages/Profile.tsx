import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  IdCard,
  ImageOff,
  Loader2,
  Megaphone,
  RotateCcw,
  Save,
  ShieldHalf,
  Trophy,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, SectionTitle, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { Separator } from "@/components/ui/misc";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import {
  MemberAvatar,
  POSITION_VALUES,
  PositionBadge,
  PositionPicker,
  RankTag,
} from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { fromNow } from "@/lib/format";
import type { TeamView, User } from "@/lib/types";
import { isAdmin, useAuthStore } from "@/store/auth";

const profileSchema = z.object({
  eaId: z.string().trim().max(32, "EA ID 最多 32 个字符"),
  steamId: z.string().trim().max(64, "Steam ID 最多 64 个字符"),
  rankTier: z.string().trim().max(16, "段位最多 16 个字符"),
  rankRp: z
    .number({ invalid_type_error: "请填写 RP 分数" })
    .int("RP 必须是整数")
    .min(0, "RP 不能为负数")
    .max(999999, "RP 数值超出合理范围"),
  preferredRoles: z.array(z.enum(POSITION_VALUES)).max(3, "最多选择 3 个常用定位"),
  rankScreenshotUrl: z.union([z.literal(""), z.string().trim().url("请输入合法的图片链接")]),
  avatarUrl: z.union([z.literal(""), z.string().trim().url("请输入合法的图片链接")]),
  bio: z.string().trim().max(200, "简介最多 200 个字符"),
});

type ProfileFormValues = z.infer<typeof profileSchema>;

const QUICK_LINKS: { to: string; title: string; text: string; icon: typeof Users }[] = [
  { to: "/teams", title: "我的战队", text: "编制、邀请码与席位管理", icon: ShieldHalf },
  { to: "/lft", title: "自由人市场", text: "挂牌求组队或招募队员", icon: Megaphone },
  { to: "/tournaments", title: "赛事大厅", text: "报名、签到与实时积分", icon: Trophy },
];

function toFormValues(user: User): ProfileFormValues {
  return {
    eaId: user.eaId ?? "",
    steamId: user.steamId ?? "",
    rankTier: user.rankTier ?? "",
    rankRp: Number.isFinite(user.rankRp) ? user.rankRp : 0,
    preferredRoles: user.preferredRoles ?? [],
    rankScreenshotUrl: user.rankScreenshotUrl ?? "",
    avatarUrl: user.avatarUrl ?? "",
    bio: user.bio ?? "",
  };
}

const MAX_LEGENDS = 8;
/** 与后端 maxLegendNameRunes 一致：超长会被 400 拒绝，前端先拦一道。 */
const MAX_LEGEND_LENGTH = 24;

/** 逗号 / 顿号 / 分号都当分隔符：中文输入法下用户很难记住该用哪个。 */
function parseLegends(raw: string): string[] {
  const unique: string[] = [];
  for (const part of raw.split(/[,，、;；\n]/)) {
    const legend = part.trim();
    if (!legend || unique.includes(legend)) continue;
    unique.push(legend);
  }
  return unique;
}

/**
 * 本命传奇编辑：独立一张卡 + 独立 mutation。
 * 不并进上方的资料表单——那张表单是整体提交，混进来会让「保存档案」顺带覆盖传奇列表。
 */
function FavoriteLegendsCard({ user }: { user: User }) {
  const updateUser = useAuthStore((state) => state.setUser);
  const queryClient = useQueryClient();

  // 输入框是「未保存草稿」：只有保存成功后才与 store 对齐。
  const savedKey = (user.favoriteLegends ?? []).join("、");
  const [text, setText] = useState(savedKey);

  useEffect(() => {
    setText(savedKey);
  }, [savedKey]);

  const parsed = parseLegends(text);
  const overflow = parsed.length > MAX_LEGENDS;
  const tooLong = parsed.some((legend) => legend.length > MAX_LEGEND_LENGTH);

  const mutation = useMutation({
    mutationFn: (legends: string[]) => api.patch<User>("/me", { favoriteLegends: legends }),
    onSuccess: (updated: User | null | undefined, legends: string[]) => {
      if (updated && typeof updated === "object") {
        // 老版本后端可能不回 favoriteLegends：以本次提交的值为准，别把刚保存的内容清空。
        const next = Array.isArray(updated.favoriteLegends) ? updated.favoriteLegends : legends;
        updateUser({ ...updated, favoriteLegends: next });
        setText(next.join("、"));
      } else {
        // 后端没回包时用本地值兜底，至少让本页立即反映用户的选择。
        updateUser({ ...user, favoriteLegends: legends });
        setText(legends.join("、"));
      }
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      // 选手卡片读的是 /players/:id，保存后让它重新拉取，避免卡片里还是旧传奇。
      void queryClient.invalidateQueries({ queryKey: qk.player(user.id) });
      toast.success("本命传奇已更新");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const save = () => {
    if (tooLong) {
      toast.error(`单个传奇名称最多 ${MAX_LEGEND_LENGTH} 个字符`);
      return;
    }
    mutation.mutate(parsed.slice(0, MAX_LEGENDS));
  };

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember">本命传奇</span>
        <Badge tone={overflow || tooLong ? "warning" : "muted"}>
          {Math.min(parsed.length, MAX_LEGENDS)}/{MAX_LEGENDS}
        </Badge>
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">
        用逗号或顿号分隔，最多 {MAX_LEGENDS} 个。这些传奇会展示在你的选手卡片上。
      </p>
      <Input
        id="profile-legends"
        className="mt-3"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="例如 恶灵、动力小子、命脉"
        aria-label="本命传奇"
      />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {parsed.length > 0 ? (
          parsed.slice(0, MAX_LEGENDS).map((legend) => (
            <Badge key={legend} tone="ember" className="normal-case tracking-[0.06em]">
              {legend}
            </Badge>
          ))
        ) : (
          <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">
            还没有选择本命传奇
          </span>
        )}
      </div>
      {overflow || tooLong ? (
        <p className="mt-2 text-[12px] text-warning">
          {tooLong ? `单个传奇名称最多 ${MAX_LEGEND_LENGTH} 个字符；` : ""}
          {overflow ? `最多保存 ${MAX_LEGENDS} 个，多余项会被忽略。` : ""}
        </p>
      ) : null}
      <Button type="button" size="sm" className="mt-3 w-full" onClick={save} disabled={mutation.isPending}>
        {mutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        保存本命传奇
      </Button>
    </Card>
  );
}

function ProfileForm({ user }: { user: User }) {
  const updateUser = useAuthStore((state) => state.setUser);
  const queryClient = useQueryClient();

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: toFormValues(user),
  });

  const avatarPreview = form.watch("avatarUrl");
  const screenshotPreview = form.watch("rankScreenshotUrl");

  const mutation = useMutation({
    mutationFn: (values: ProfileFormValues) => api.patch<User>("/me", values),
    onSuccess: (updated: User | null | undefined) => {
      if (updated && typeof updated === "object") {
        updateUser(updated);
        form.reset(toFormValues(updated));
      } else {
        const fallback = { ...user, ...form.getValues() };
        updateUser(fallback);
      }
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      void queryClient.invalidateQueries({ queryKey: qk.myLft() });
      toast.success("档案已更新");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  return (
    <Card className="relative overflow-hidden p-5 sm:p-6">
      <div className="pointer-events-none absolute inset-0 hud-grid opacity-[0.12]" />
      <div className="relative flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-mono text-[12px] tracking-[0.3em] text-ember/80">01 / IDENTITY</div>
          <h2 className="mt-1 font-display text-xl font-bold uppercase tracking-[0.08em] text-ink">编辑档案</h2>
          <p className="mt-1 text-xs text-muted">这些信息会展示在战队阵容页与自由人市场，请保持真实可用。</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => form.reset(toFormValues(user))}>
            <RotateCcw className="h-3.5 w-3.5" />
            还原
          </Button>
        </div>
      </div>

      <Separator className="my-4" />

      <form className="relative space-y-5" onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Field>
            <Label htmlFor="profile-ea">EA ID</Label>
            <Input id="profile-ea" placeholder="例如 NeonWraith" {...form.register("eaId")} />
            <FieldError>{form.formState.errors.eaId?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-steam">Steam ID</Label>
            <Input id="profile-steam" placeholder="例如 7656119..." {...form.register("steamId")} />
            <FieldError>{form.formState.errors.steamId?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-tier">当前段位</Label>
            <Input id="profile-tier" placeholder="例如 钻石 II" maxLength={16} {...form.register("rankTier")} />
            <FieldError>{form.formState.errors.rankTier?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Field>
            <Label htmlFor="profile-rp">段位 RP</Label>
            <Input
              id="profile-rp"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              placeholder="例如 12800"
              {...form.register("rankRp", { valueAsNumber: true })}
            />
            <FieldError>{form.formState.errors.rankRp?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-avatar">头像图片链接</Label>
            <Input id="profile-avatar" placeholder="https://..." {...form.register("avatarUrl")} />
            <FieldError>{form.formState.errors.avatarUrl?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-shot">段位截图链接</Label>
            <Input id="profile-shot" placeholder="https://..." {...form.register("rankScreenshotUrl")} />
            <FieldError>{form.formState.errors.rankScreenshotUrl?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label>常用定位（最多 3 个）</Label>
          <Controller
            control={form.control}
            name="preferredRoles"
            render={({ field }) => <PositionPicker value={field.value} onChange={field.onChange} />}
          />
          <FieldError>{form.formState.errors.preferredRoles?.message}</FieldError>
        </Field>

        {avatarPreview || screenshotPreview ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="clip-notch-sm flex items-center gap-3 border border-line/80 bg-void/50 p-2.5">
              <MemberAvatar name={user.username} avatarUrl={avatarPreview} className="h-10 w-10" />
              <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">头像预览</span>
            </div>
            <div className="clip-notch-sm flex items-center gap-3 border border-line/80 bg-void/50 p-2.5">
              {screenshotPreview ? (
                <img
                  src={screenshotPreview}
                  alt="段位截图预览"
                  className="h-10 w-16 border border-line/60 object-cover"
                />
              ) : (
                <span className="flex h-10 w-16 items-center justify-center border border-line/60 text-muted/60">
                  <ImageOff className="h-3.5 w-3.5" />
                </span>
              )}
              <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">段位截图预览</span>
            </div>
          </div>
        ) : null}

        <Field>
          <Label htmlFor="profile-bio">个人简介</Label>
          <Textarea
            id="profile-bio"
            placeholder="打法风格、擅长英雄、可用训练时段……"
            maxLength={200}
            {...form.register("bio")}
          />
          <FieldError>{form.formState.errors.bio?.message}</FieldError>
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-4">
          <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
            上次更新 {fromNow(user.updatedAt)}
          </span>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            保存档案
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function Profile() {
  const user = useAuthStore((state) => state.user);
  // 「我的选手卡片」：和自己看别人的卡片走同一个弹窗，只是数据源 = 自己的 userId。
  const playerCard = usePlayerCardDialog();

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(user),
  });

  if (!user) {
    return (
      <EmptyState
        title="账号资料未同步"
        description="本地会话里没有账号信息，请重新登录后再进入个人档案。"
        icon={<ShieldHalf className="h-6 w-6" />}
        action={
          <Link to="/login">
            <Button variant="secondary">重新登录</Button>
          </Link>
        }
      />
    );
  }

  const teams = teamsQuery.data?.items ?? [];
  const starterCount = teams.reduce(
    (sum, team) => sum + team.members.filter((member) => member.role !== "sub").length,
    0,
  );

  return (
    <div className="space-y-8">
      {/* 页头 */}
      <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <Aurora className="absolute inset-0" intensity={0.4} />
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative px-4 pb-8 pt-8 sm:px-6 sm:pb-10 sm:pt-10 lg:px-10">
          <div className="flex flex-col gap-7 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.32em] text-ember">
                <span className="h-px w-8 bg-ember" />
                OPERATOR DOSSIER · 作战档案
              </div>
              <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl">
                <GradientText>个人档案</GradientText>
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
                完善作战身份信息，让队长与队友快速判断你的定位与实力。改动即时同步到战队阵容与自由人市场。
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Badge tone={isAdmin(user) ? "ember" : "ion"}>{isAdmin(user) ? "赛事裁判" : "注册玩家"}</Badge>
                <Badge tone="muted">{user.username}</Badge>
                <Badge tone={user.rankScreenshotUrl ? "success" : "muted"}>
                  {user.rankScreenshotUrl ? "段位凭证已上传" : "段位凭证待上传"}
                </Badge>
              </div>
            </div>

            <div className="grid w-full grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4 lg:max-w-2xl">
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">当前段位</div>
                <div className="mt-1 truncate font-display text-2xl font-bold leading-none text-ink">
                  {user.rankTier.length > 0 ? user.rankTier : "未定级"}
                </div>
              </div>
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">段位 RP</div>
                <CountUp
                  to={user.rankRp}
                  className="mt-1 block font-display text-2xl font-bold leading-none text-ember tabular-nums"
                />
              </div>
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">所属战队</div>
                <CountUp
                  to={teams.length}
                  className="mt-1 block font-display text-2xl font-bold leading-none text-ion tabular-nums"
                />
              </div>
              <div className="bg-void/80 px-4 py-3.5">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">主力席位</div>
                <CountUp
                  to={starterCount}
                  className="mt-1 block font-display text-2xl font-bold leading-none text-flare tabular-nums"
                />
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* 两栏：身份卡 + 表单 */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-4">
          <SpotlightCard
            className="relative overflow-hidden border border-line/80 bg-panel/80"
            spotlightColor="rgba(255,46,67,0.16)"
          >
            <div className="relative h-24 overflow-hidden border-b border-line/70">
              <img
                src="/assets/covers/legends-lineup.webp"
                alt=""
                className="h-full w-full object-cover opacity-45"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/50 to-transparent" />
              <div className="absolute left-4 top-3 font-mono text-[11px] uppercase tracking-[0.3em] text-muted">
                identity card · 身份档案
              </div>
            </div>

            <div className="relative p-5">
              <div className="-mt-14 flex items-end gap-4">
                <MemberAvatar
                  name={user.username}
                  avatarUrl={user.avatarUrl}
                  className="h-20 w-20 border-2 border-panel text-xl shadow-[0_10px_30px_-10px_rgba(0,0,0,1)]"
                />
                <div className="min-w-0 pb-1">
                  <h2 className="truncate font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                    {user.username}
                  </h2>
                  <p className="truncate font-mono text-[12px] text-muted">{user.email}</p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <RankTag tier={user.rankTier} rp={user.rankRp} />
                <Badge tone={isAdmin(user) ? "ember" : "muted"}>{isAdmin(user) ? "裁判" : "玩家"}</Badge>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {user.preferredRoles && user.preferredRoles.length > 0 ? (
                  user.preferredRoles.map((role) => <PositionBadge key={role} role={role} />)
                ) : (
                  <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/60">
                    尚未填写常用定位
                  </span>
                )}
              </div>

              <p className="mt-3 text-xs leading-relaxed text-muted">
                {user.bio.length > 0 ? user.bio : "还没有写个人简介，补一段能让队友更快认识你。"}
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line/70 pt-3">
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">EA ID</div>
                  <div className="mt-1 truncate font-mono text-xs text-ink">
                    {user.eaId.length > 0 ? user.eaId : "未填写"}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">Steam ID</div>
                  <div className="mt-1 truncate font-mono text-xs text-ink">
                    {user.steamId.length > 0 ? user.steamId : "未填写"}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">入列时间</div>
                  <div className="mt-1 font-mono text-xs text-ink">{fromNow(user.createdAt)}</div>
                </div>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">账号角色</div>
                  <div className="mt-1 font-mono text-xs text-ink">{isAdmin(user) ? "赛事裁判" : "注册玩家"}</div>
                </div>
              </div>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="mt-3 w-full"
                onClick={() =>
                  playerCard.openPlayer(user.id, {
                    username: user.username,
                    avatarUrl: user.avatarUrl,
                    rankTier: user.rankTier,
                    rankRp: user.rankRp,
                    teamName: teams[0]?.name,
                  })
                }
              >
                <IdCard className="h-3.5 w-3.5" />
                我的选手卡片
              </Button>
            </div>
          </SpotlightCard>

          <Card className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-ember">段位凭证</span>
              <Badge tone={user.rankScreenshotUrl ? "success" : "muted"}>
                {user.rankScreenshotUrl ? "已上传" : "未上传"}
              </Badge>
            </div>
            {user.rankScreenshotUrl ? (
              <img
                src={user.rankScreenshotUrl}
                alt="段位截图"
                className="mt-3 w-full border border-line/80 object-cover"
                loading="lazy"
              />
            ) : (
              <div className="mt-3 flex h-28 flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 text-center">
                <ImageOff className="h-5 w-5 text-muted/60" />
                <span className="mt-2 text-[12px] text-muted/70">还没有上传段位截图</span>
              </div>
            )}
          </Card>

          <FavoriteLegendsCard user={user} />
        </div>

        <div className="lg:col-span-8">
          <ProfileForm user={user} />
        </div>
      </div>

      {/* 底部：战队 + 快捷入口 */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="lg:col-span-2">
          <SectionTitle
            index="02 / SQUAD"
            title="我的战队"
            hint="你当前所在的战队与阵容规模，点进可管理席位。"
            action={
              <Link to="/teams">
                <Button variant="secondary" size="sm">
                  战队总览
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
            }
          />

          {teamsQuery.isLoading ? (
            <Card className="p-5">
              <div className="space-y-2">
                <div className="h-4 w-1/3 animate-pulse bg-white/5" />
                <div className="h-4 w-1/2 animate-pulse bg-white/5" />
              </div>
            </Card>
          ) : teams.length === 0 ? (
            <EmptyState
              title="尚未加入战队"
              description="创建自己的小队或使用邀请码加入现有队伍，3 名主力即可报名赛事。"
              icon={<Users className="h-6 w-6" />}
              action={
                <Link to="/teams">
                  <Button size="sm">去战队页</Button>
                </Link>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {teams.map((team) => (
                <Link key={team.id} to={`/teams/${team.id}`} className="group block">
                  <Card className="flex h-full items-center gap-3 p-4 transition-colors group-hover:border-ember/40">
                    <TeamLogo src={team.logoUrl} name={team.name} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-display text-sm font-semibold uppercase tracking-[0.06em] text-ink">
                          {team.name}
                        </span>
                        <Badge tone="ember">{team.tag}</Badge>
                      </div>
                      <div className="mt-1 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                        {team.memberCount}/4 人 · {team.captainId === user.id ? "你是队长" : "队员"}
                      </div>
                    </div>
                    <ArrowUpRight className="h-4 w-4 text-muted transition-colors group-hover:text-ember" />
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section>
          <SectionTitle index="03 / SHORTCUTS" title="快捷入口" hint="常用模块直达。" />
          <div className="space-y-2">
            {QUICK_LINKS.map((link) => {
              const Icon = link.icon;
              return (
                <Link key={link.to} to={link.to} className="group block">
                  <Card className="flex items-center gap-3 p-4 transition-colors group-hover:border-ember/40">
                    <span className="clip-notch-sm flex h-9 w-9 shrink-0 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-display text-sm font-semibold uppercase tracking-[0.08em] text-ink">
                        {link.title}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-muted">{link.text}</p>
                    </div>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-muted transition-colors group-hover:text-ember" />
                  </Card>
                </Link>
              );
            })}
          </div>
        </section>
      </div>

      <PlayerCardDialog {...playerCard.dialogProps} />
    </div>
  );
}

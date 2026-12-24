import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RankMedalWall } from "@/features/profile/RankMedalWall";
import { RANK_TIERS, normalizeRank } from "@/lib/ranks";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  KeyRound,
  PencilLine,
  IdCard,
  ImageIcon,
  ImageOff,
  Loader2,
  Megaphone,
  Radio,
  RotateCcw,
  Save,
  ShieldCheck,
  ShieldHalf,
  Trophy,
  Users,
} from "lucide-react";
import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Controller, FormProvider, useForm, useFormContext } from "react-hook-form";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, SectionTitle, TeamLogo } from "@/components/hud";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import { Separator } from "@/components/ui/misc";
import { readElo, type EloSource } from "@/features/player/elo";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { AstraMedal } from "@/features/medals/AstraMedal";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import {
  LIVE_PLATFORMS,
  LIVE_URL_MAX_LENGTH,
  livePlatformLabel,
  missingVerifyFields,
  profileSchema,
  settingsSchema,
  identitySchema,
  type SettingsValues,
  toFormValues,
  type ProfileFormValues,
} from "@/features/profile/schema";
// 判罚与申诉：挂在「赛事组审核」下方，独立成卡（见本文件 ProfileForm 内的顺序说明）
import { MyMercenaryCard } from "@/features/mercenary/MyMercenaryCard";
import { MyOverstatCard } from "@/features/overstat/MyOverstatCard";
import { MyPenaltiesCard } from "@/features/profile/penalties";
// 账号安全（改密码）：独立成卡 + 独立 mutation，不并进资料表单
import { AccountSecurityCard } from "@/features/profile/security";
import { useFreshMe } from "@/features/profile/useFreshMe";
import {
  MemberAvatar,
  PositionBadge,
  PositionPicker,
} from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { fromNow } from "@/lib/format";
import type { TeamView, User, VerifyStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { isAdmin, useAuthStore } from "@/store/auth";

const QUICK_LINKS: { to: string; title: string; text: string; icon: typeof Users }[] = [
  { to: "/teams", title: "我的战队", text: "建队、成员管理与报名", icon: ShieldHalf },
  { to: "/transfers?tab=pool", title: "自由选手市场", text: "找选手、转会邀请与收件箱", icon: ShieldCheck },
  { to: "/lft", title: "自由人市场", text: "挂牌求组队或招募队员", icon: Megaphone },
  { to: "/tournaments", title: "赛事大厅", text: "报名与实时积分", icon: Trophy },
];

/* -------------------------------------------------------------------------- */
/* 赛事组审核                                                                   */
/* -------------------------------------------------------------------------- */

const VERIFY_META: Record<VerifyStatus, { label: string; tone: BadgeProps["tone"]; hint: string }> = {
  none: {
    label: "未提交",
    tone: "muted",
    hint: "资料还没送审。补齐必填项后点「提交审核」，赛事组会按队列核对。",
  },
  pending: {
    label: "待审核",
    tone: "warning",
    hint: "已进入赛事组队列，审核期间可以继续改资料并重新提交。",
  },
  approved: {
    label: "已通过",
    tone: "success",
    hint: "审核已通过，可以建队、接受转会邀请与报名赛事。",
  },
  rejected: {
    label: "已驳回",
    tone: "ember",
    hint: "按驳回理由改完资料后可以重新提交。",
  },
};

/** 一个开关卡片：整块可点，role=switch 让读屏也能读出开 / 关状态。 */
function ToggleSetting({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "clip-notch-sm flex items-start gap-3 border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked
          ? "border-ember/50 bg-ember/[0.08]"
          : "border-line/80 bg-void/40 hover:border-ember/30",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex h-5 w-9 shrink-0 items-center border transition-colors",
          checked ? "border-ember/60 bg-ember/25" : "border-line bg-black/40",
        )}
      >
        <span
          className={cn(
            "h-3.5 w-3.5 transition-transform",
            checked ? "translate-x-4 bg-ember" : "translate-x-0.5 bg-muted/60",
          )}
        />
      </span>
      <span className="min-w-0">
        <span className="block font-display text-sm font-semibold uppercase tracking-[0.08em] text-ink">
          {label}
        </span>
        <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">{hint}</span>
      </span>
    </button>
  );
}

/**
 * 段位凭证缩略图。
 *
 * 上赛季排位与历史段位两张图长得一样，只有标题和空态文案要换，
 * 抽出来免得把 img / 兜底块复制两遍——以后改样式只需改一处。
 */
function RankShot({ title, url }: { title: string; url: string }) {
  return (
    <div>
      <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">{title}</div>
      {url ? (
        <img
          src={url}
          alt={title}
          className="mt-1.5 w-full border border-line/80 object-cover"
          loading="lazy"
        />
      ) : (
        <div className="mt-1.5 flex h-24 flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 text-center">
          <ImageOff className="h-5 w-5 text-muted/60" />
          <span className="mt-1.5 text-[12px] text-muted/70">还没有上传</span>
        </div>
      )}
    </div>
  );
}

/**
 * 「赛事组审核」卡：状态提示 + 备注 + 提交审核。
 *
 * 波 P34 布局手术：从资料卡顶部挪到「保存档案」下方（同一个 form 里）。
 * 此前它挂在资料卡上方，玩家一进页面先撞见一个巨大的「提交审核」按钮，
 * 没填完就点 → 被打回，被误导「审核好难」。现在流程顺序与阅读顺序一致：
 * 填资料 → 保存档案 → 给审核员留言（可选）→ 提交审核。
 *
 * 提交审核前先把当前表单落盘：POST /me/verify 校验的是服务端那份数据，
 * 本地刚改没保存等于白改一次。
 */
function VerifyCard({
  user,
  missing,
  submitting,
  onSubmit,
  note,
  onNoteChange,
}: {
  user: User;
  missing: string[];
  submitting: boolean;
  onSubmit: (note: string) => void;
  note: string;
  onNoteChange: (value: string) => void;
}) {
  const status: VerifyStatus = user.verifyStatus ?? "none";
  const meta = VERIFY_META[status];
  const locked = status === "pending" || status === "approved";
  const label =
    status === "approved" ? "已通过" : status === "pending" ? "审核中" : submitting ? "提交中" : "提交审核";

  return (
    <div className="space-y-2 border-t border-line/70 pt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono text-[12px] tracking-[0.3em] text-ember/80">VERIFY / 赛事组审核</div>
          <h3 className="mt-1 font-display text-lg font-bold uppercase tracking-[0.08em] text-ink">
            资料审核状态
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">{meta.hint}</p>
        </div>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </div>

      {status === "rejected" ? (
        <p className="border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          驳回理由：
          {user.verifyNote && user.verifyNote.trim().length > 0
            ? user.verifyNote
            : "赛事组没有填写具体理由，请补全资料后重新提交。"}
        </p>
      ) : null}

      <div className="space-y-2">
        {missing.length === 0 ? (
          <p className="flex items-center gap-1.5 text-[12px] text-success">
            <CheckCircle2 className="h-3.5 w-3.5" />
            必填项已齐全，可以提交审核
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5">
              {missing.map((item) => (
                <Badge key={item} tone="warning">
                  {item}
                </Badge>
              ))}
            </div>
            <p className="text-[12px] leading-relaxed text-muted">
              还缺 {missing.length} 项必填资料，填完先点「保存档案」再提交审核。
            </p>
          </>
        )}
      </div>

      <Field>
        <Label htmlFor="verify-note">给审核员的备注（选填，随本次提交发给赛事组，最多 300 字）</Label>
        <Textarea
          id="verify-note"
          value={note}
          onChange={(event) => onNoteChange(event.target.value)}
          placeholder="例如：这是本赛季首次提交，历史段位图是上上赛季的截图……"
          maxLength={300}
          disabled={locked}
          className="min-h-20"
        />
      </Field>

      <Button
        type="button"
        className="w-full"
        disabled={locked || submitting}
        onClick={() => onSubmit(note.trim())}
      >
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : status === "approved" ? (
          <CheckCircle2 className="h-4 w-4" />
        ) : (
          <ShieldCheck className="h-4 w-4" />
        )}
        {label}
      </Button>
    </div>
  );
}

function SettingsFields({ saving, approved }: { saving: boolean; approved: boolean }) {
  const form = useFormContext<SettingsValues>();
  const livePlatform = form.watch("livePlatform");
  return (
    <>
      <div className="space-y-3 border-t border-line/70 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-display text-sm font-semibold tracking-wider text-ink">直播信息</div>
          <Badge tone={livePlatform ? "ion" : "muted"}>
            {livePlatform ? livePlatformLabel(livePlatform) : "不直播"}
          </Badge>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="profile-live-platform">直播平台</Label>
            <Controller
              control={form.control}
              name="livePlatform"
              render={({ field }) => (
                <Select
                  id="profile-live-platform"
                  value={field.value}
                  onChange={(event) => {
                    const next = event.target.value;
                    field.onChange(next);
                    // 切回「不直播」时顺手清掉链接：否则会留下一条没有平台归属的链接，
                    // 下次再选平台时它又冒出来，玩家会以为之前清空没保存成功。
                    if (!next) form.setValue("liveUrl", "", { shouldDirty: true, shouldValidate: true });
                  }}
                  onBlur={field.onBlur}
                  disabled={saving}
                >
                  {LIVE_PLATFORMS.map((item) => (
                    <option key={item.value || "none"} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              )}
            />
            <FieldError>{form.formState.errors.livePlatform?.message}</FieldError>
          </Field>

          {livePlatform ? (
            <Field>
              <Label htmlFor="profile-live-url">直播间 / 视频链接</Label>
              <Input
                id="profile-live-url"
                disabled={saving}
                placeholder="https://live.douyin.com/..."
                inputMode="url"
                autoComplete="url"
                maxLength={LIVE_URL_MAX_LENGTH}
                {...form.register("liveUrl")}
              />
              <FieldError>{form.formState.errors.liveUrl?.message}</FieldError>
            </Field>
          ) : (
            <p className="text-[12px] leading-relaxed text-muted sm:pt-6">
              选择平台后填写直播间或视频链接，比赛日会展示在选手卡片上。
            </p>
          )}
        </div>
        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
          链接仅支持 HTTP 或 HTTPS，最多 {LIVE_URL_MAX_LENGTH} 个字符。
        </p>
      </div>

      <div className="space-y-2 border-t border-line/70 pt-4">
        <div className="font-display text-sm font-semibold tracking-wider text-ink">转会与雇佣兵</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Controller
            control={form.control}
            name="openToTransfer"
            render={({ field }) => (
              <ToggleSetting
                label="接受转会"
                hint="有战队时，开启后可收到其他队长的转会邀请，换队需你确认。自由选手可直接收到入队邀请。"
                checked={field.value}
                onChange={field.onChange}
                disabled={saving}
              />
            )}
          />
          <Controller
            control={form.control}
            name="mercenaryAvailable"
            render={({ field }) => (
              <ToggleSetting
                label="可接雇佣兵"
                hint="开启后可接受最多 3 支战队的雇佣兵邀请，不影响所属战队。"
                checked={field.value}
                onChange={field.onChange}
                disabled={saving}
              />
            )}
          />
        </div>
        {!approved && <p className="text-xs text-muted">直播信息和开关随「保存档案」一起提交。</p>}
      </div>
    </>
  );
}

function settingsValues(user: User): SettingsValues {
  const { livePlatform, liveUrl, openToTransfer, mercenaryAvailable } = toFormValues(user);
  return { livePlatform, liveUrl, openToTransfer, mercenaryAvailable };
}

type ProfileUpdate = ProfileFormValues | SettingsValues;

function ProfileForm({ user }: { user: User }) {
  const approved = user.verifyStatus === "approved";
  const [panel, setPanel] = useState<"identity" | "password" | null>(null);
  const settings = useForm<SettingsValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: settingsValues(user),
  });
  const updateUser = useAuthStore((state) => state.setUser);
  const queryClient = useQueryClient();
  const [rankExamplesOpen, setRankExamplesOpen] = useState(false);

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(approved ? identitySchema : profileSchema),
    defaultValues: toFormValues(user),
  });

  const missing = approved ? [] : missingVerifyFields(form.watch());

  const mutation = useMutation({
    mutationFn: async ({ values }: { values: ProfileUpdate; section: "identity" | "settings" }) => {
      return api.patch<User>("/me", values);
    },
    onSuccess: (updated, { section, values }) => {
      const merged = { ...user, ...values, ...updated };
      if (section === "settings") {
        settings.reset(settingsValues(merged));
      } else {
        form.reset(toFormValues(merged));
        setPanel(null);
      }
      updateUser(merged);
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      // 档案页顶部状态来自 GET /auth/me（useFreshMe 的 ["auth-me"]），
      // 只失效 qk.me() 不会让它重拉；直播链接与审核截图都要靠这次刷新落到页头。
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      void queryClient.invalidateQueries({ queryKey: qk.myLft() });
      toast.success(section === "settings" ? "设置已保存" : "档案已更新");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  // 备注提到父级持有：VerifyCard 挪进 form 后 note 不能留在卡内 state，
  // 否则 form.reset（保存成功）会把玩家写好的备注连锅端掉。
  const [verifyNote, setVerifyNote] = useState("");

  const verifyMutation = useMutation({
    mutationFn: async (note: string) => {
      // 先把表单落盘：POST /me/verify 校验的是服务端那份资料，
      // 本地刚填没保存就等于没填，玩家会看到「请补全 QQ」而明明输入框里已经有。
      await api.patch<User>("/me", form.getValues());
      return api.post<User>("/me/verify", { note });
    },
    onSuccess: (updated: User | null | undefined) => {
      if (updated && typeof updated === "object") {
        const values = form.getValues();
        const merged: User = {
          ...updated,
          livePlatform: updated.livePlatform ?? values.livePlatform,
          liveUrl: updated.liveUrl ?? values.liveUrl,
        };
        updateUser(merged);
        form.reset(toFormValues(merged));
      }
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      toast.success("资料已提交赛事组审核");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const submitVerify = async (note: string) => {
    if (missing.length > 0) {
      toast.error(`提交审核前请先补全：${missing.join("、")}`);
      return;
    }
    const valid = await form.trigger();
    if (!valid) {
      // 三张图都只能通过上传控件写入，所以这里说「图片上传」，不引导去填图片地址
      toast.error("表单里有不合规的字段（昵称长度 / QQ 位数 / 图片上传 / 直播链接），改好后再提交审核");
      return;
    }
    verifyMutation.mutate(note);
  };

  const identityPanel = (
    <div id="profile-identity-panel" hidden={approved && panel !== "identity"} className={approved ? "mt-4" : undefined}>
      <Card className="relative overflow-hidden p-5 sm:p-6">
      <div className="pointer-events-none absolute inset-0 hud-grid opacity-[0.12]" />
      <div className="relative flex flex-wrap items-center justify-between gap-3">
        <div>
          {!approved && <div className="font-mono text-[12px] tracking-[0.3em] text-ember/80">01 / IDENTITY</div>}
          <h2 className="mt-1 font-display text-xl font-bold uppercase tracking-[0.08em] text-ink">编辑档案</h2>
          <p className="mt-1 text-xs text-muted">
            这些信息会展示在战队阵容页与自由人市场，请填写真实信息。
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => form.reset(toFormValues(user))}>
            <RotateCcw className="h-3.5 w-3.5" />
            还原
          </Button>
        </div>
      </div>

      <Separator className="my-4" />

      <form
        className="relative space-y-5"
        onSubmit={form.handleSubmit((values) => mutation.mutate({ section: "identity", values }))}
      >
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Field>
            <Label htmlFor="profile-nickname">昵称（2-24 字，必填）</Label>
            <Input
              id="profile-nickname"
              placeholder="例如 夜行小队长"
              maxLength={24}
              autoComplete="nickname"
              {...form.register("nickname")}
            />
            <FieldError>{form.formState.errors.nickname?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-qq">QQ（5-16 位数字）</Label>
            <Input
              id="profile-qq"
              placeholder="例如 123456789"
              inputMode="numeric"
              maxLength={16}
              autoComplete="off"
              {...form.register("qq")}
            />
            <FieldError>{form.formState.errors.qq?.message}</FieldError>
          </Field>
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
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Field>
            {/* 上传控件自带 label，这里不再套一层 Label，避免出现两个「头像」 */}
            <Controller
              control={form.control}
              name="avatarUrl"
              render={({ field }) => (
                <ImageUpload
                  kind="avatar"
                  value={field.value}
                  onChange={field.onChange}
                  disabled={mutation.isPending}
                  hint="支持 JPG / PNG，单张不超过 2MB；上传后需点「保存档案」才会写入资料"
                />
              )}
            />
            <FieldError>{form.formState.errors.avatarUrl?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="profile-best-rank">最高段位（历史到过最高）</Label>
            <Controller
              control={form.control}
              name="bestRankTier"
              render={({ field }) => (
                <Select
                  id="profile-best-rank"
                  value={field.value}
                  onChange={(event) => field.onChange(event.target.value)}
                  onBlur={field.onBlur}
                  disabled={mutation.isPending}
                >
                  <option value="">未填写</option>
                  {RANK_TIERS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              )}
            />
            <FieldError>{form.formState.errors.bestRankTier?.message}</FieldError>
          </Field>
          <Field>
            {/* 审核材料按目录分开存：history-rank 与上赛季的 rank-proof 各归各的，
                赛事组在后台能按目录比对，以后清理某一类也不会误删另一类 */}
            <Controller
              control={form.control}
              name="historyRankScreenshotUrl"
              render={({ field }) => (
                <ImageUpload
                  kind="history-rank"
                  label="历史段位图（审核必填）"
                  value={field.value}
                  onChange={field.onChange}
                  disabled={mutation.isPending}
                  hint="历史赛季的段位截图，赛事组用它判断长期水平；单张不超过 2MB。截图应为历史段位、角色、旗帜、排位勋章页里面的各赛季段位勋章。"
                />
              )}
            />
            <FieldError>{form.formState.errors.historyRankScreenshotUrl?.message}</FieldError>
            {/* 一排摆完（Papa 12-19）：按钮 + 两张缩略图不折行，极窄屏横向滚 */}
            <div className="mt-2 flex flex-nowrap items-center gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setRankExamplesOpen(true)}
              >
                <ImageIcon className="h-4 w-4" />
                查看示例图
              </Button>
              {[1, 2].map((index) => (
                <button
                  key={index}
                  type="button"
                  title={`点击放大示例${index}`}
                  aria-label={`点击放大示例${index}`}
                  onClick={() => setRankExamplesOpen(true)}
                  className="group relative cursor-zoom-in border border-line/60"
                >
                  <img
                    src={`/examples/history-rank-${index}.webp`}
                    alt={`历史段位截图示例${index}（点击放大）`}
                    className="h-16 w-auto object-cover transition-opacity group-hover:opacity-75"
                  />
                </button>
              ))}
            </div>
          </Field>
          <Dialog
            open={rankExamplesOpen}
            onOpenChange={setRankExamplesOpen}
            title="历史段位截图示例"
            description="历史段位、角色、旗帜、排位勋章页里面的各赛季段位勋章"
            className="max-w-3xl"
          >
            <div className="space-y-3">
              <img
                src="/examples/history-rank-1.webp"
                alt="历史段位截图示例一"
                className="w-full border border-line/60"
              />
              <img
                src="/examples/history-rank-2.webp"
                alt="历史段位截图示例二"
                className="w-full border border-line/60"
              />
            </div>
          </Dialog>
        </div>

        <Field>
          <Controller
            control={form.control}
            name="rankScreenshotUrl"
            render={({ field }) => (
              <ImageUpload
                kind="rank-proof"
                label="上赛季排位截图（审核必填）"
                value={field.value}
                onChange={field.onChange}
                disabled={mutation.isPending}
                hint="上赛季结算的排位截图，赛事组据此核对当前水平；单张不超过 2MB"
              />
            )}
          />
          <FieldError>{form.formState.errors.rankScreenshotUrl?.message}</FieldError>
        </Field>

        <Field>
          <Label>常用定位（可多选）</Label>
          <Controller
            control={form.control}
            name="preferredRoles"
            render={({ field }) => <PositionPicker value={field.value} onChange={field.onChange} />}
          />
          <FieldError>{form.formState.errors.preferredRoles?.message}</FieldError>
        </Field>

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

        {!approved && (
          <FormProvider {...form}>
            <SettingsFields saving={mutation.isPending} approved={false} />
          </FormProvider>
        )}

        {!approved && (
          <VerifyCard
            user={user}
            missing={missing}
            submitting={verifyMutation.isPending}
            onSubmit={submitVerify}
            note={verifyNote}
            onNoteChange={setVerifyNote}
          />
        )}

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
    </div>
  );

  return (
    <div className="space-y-4">
      <MyPenaltiesCard />
      {approved && (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-mono text-xs tracking-[0.3em] text-ember/80">01 / SETTINGS</div>
              <h2 className="mt-1 font-display text-xl font-bold tracking-wider text-ink">常用设置</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              {(["identity", "password"] as const).map((name) => {
                const expanded = panel === name;
                const Icon = name === "identity" ? PencilLine : KeyRound;
                return (
                  <Button
                    key={name}
                    type="button"
                    variant={expanded ? "secondary" : "outline"}
                    aria-expanded={expanded}
                    aria-controls={`profile-${name}-panel`}
                    className="h-11 gap-1.5 px-3 text-[13px] tracking-wide"
                    onClick={() => setPanel(expanded ? null : name)}
                  >
                    <Icon className="size-4" />
                    {name === "identity" ? "编辑档案" : "修改密码"}
                    <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} />
                  </Button>
                );
              })}
            </div>
          </div>
          <div id="profile-password-panel" hidden={panel !== "password"} className="mt-4">
            {panel === "password" && <AccountSecurityCard onSaved={() => setPanel(null)} />}
          </div>
          {identityPanel}
          <FormProvider {...settings}>
            <form
              className="mt-4 space-y-5"
              onSubmit={settings.handleSubmit((values) => mutation.mutate({ section: "settings", values }))}
            >
              <SettingsFields saving={mutation.isPending} approved />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-4">
                <span className="text-xs text-muted" role="status">
                  {settings.formState.isDirty ? "有未保存的设置" : "上次更新 " + fromNow(user.updatedAt)}
                </span>
                <Button type="submit" disabled={!settings.formState.isDirty || mutation.isPending}>
                  <Save className="size-4" />
                  保存设置
                </Button>
              </div>
            </form>
          </FormProvider>
        </Card>
      )}
      {!approved && identityPanel}
    </div>
  );
}

// 只在身份档案加载佩戴状态，队伍、报名等列表共用的 MemberAvatar 不发请求。
function ProfileAvatar({ user }: { user: User }) {
  const { data: frame } = useQuery({
    queryKey: ["shop", "frame", user.id],
    queryFn: () => api.get<{ equippedFrameId: string; imageUrl: string }>(`/shop/frame/${user.id}`),
    staleTime: 60_000,
    retry: false,
  });

  return (
    <span className="relative flex shrink-0">
      <MemberAvatar
        name={user.username}
        avatarUrl={user.avatarUrl}
        className="h-20 w-20 border-2 border-panel text-xl shadow-[0_10px_30px_-10px_rgba(0,0,0,1)]"
      />
      {frame?.equippedFrameId && frame.imageUrl && (
        <img
          key={frame.imageUrl}
          src={frame.imageUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 size-full scale-[1.125] select-none object-contain"
          onError={(e) => { e.currentTarget.hidden = true; }}
        />
      )}
    </span>
  );
}

export default function Profile() {
  const user = useAuthStore((state) => state.user);
  // 「我的选手卡片」：和自己看别人的卡片走同一个弹窗，只是数据源 = 自己的 userId。
  const playerCard = usePlayerCardDialog();
  // 审核结论是后台改的：进档案页先对一次服务端 user，避免状态徽章停在旧值。
  useFreshMe();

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

  const approved = user.verifyStatus === "approved";
  const teams = teamsQuery.data?.items ?? [];
  // 只给 http(s) 链接渲染直播入口：老数据 / 手工改库可能塞进 javascript: 这类伪协议，
  // 直接放进 <a href> 等于给自己留一个点击即执行的洞。
  const liveHref = /^https?:\/\//i.test(user.liveUrl ?? "") ? (user.liveUrl ?? "") : "";
  // 个人 ELO 由服务端 user 直接带下来（后端 model.User 有 eloRating / eloGames），
  // 与选手卡片共用 readElo 的口径：没结算过任何一局就是「暂无」，不显示初始分 2400。
  const elo = readElo(user as User & EloSource);

  return (
    <div className="space-y-8">
      {/* 页头 */}
      <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <Aurora className="absolute inset-0" intensity={0.4} />
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative px-4 pb-8 pt-8 sm:px-6 sm:pb-10 sm:pt-10 lg:px-10">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:gap-x-7">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-wider text-ember sm:tracking-[0.32em]">
                <span className="hidden h-px w-8 bg-ember sm:block" />
                OPERATOR DOSSIER · 作战档案
              </div>
              <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl">
                <GradientText>个人档案</GradientText>
              </h1>
            </div>
            <AstraMedal userId={user.id} />
            <div className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-1">
              {!approved && (
                <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
                  完善作战身份信息，队长与队友可据此判断定位与实力。改动即时同步到战队阵容与自由人市场。
                </p>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Badge tone={isAdmin(user) ? "ember" : "ion"}>{isAdmin(user) ? "赛事裁判" : "注册玩家"}</Badge>
                <Badge tone="muted">{user.username}</Badge>
                <Badge tone={VERIFY_META[user.verifyStatus ?? "none"].tone}>
                  资料{VERIFY_META[user.verifyStatus ?? "none"].label}
                </Badge>
                <Badge tone={user.rankScreenshotUrl && user.historyRankScreenshotUrl ? "success" : "muted"}>
                  {user.rankScreenshotUrl && user.historyRankScreenshotUrl ? "段位凭证已上传" : "段位凭证待补齐"}
                </Badge>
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
              <div className="absolute left-4 top-3 font-mono text-[11px] uppercase tracking-[0.3em] text-muted">
                identity card · 身份档案
              </div>
            </div>

            <div className="relative p-5">
              <div className="-mt-14 flex items-end gap-4">
                <ProfileAvatar user={user} />
                <div className="min-w-0 pb-1">
                  <h2 className="truncate font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
                    {user.username}
                  </h2>
                  <p className="truncate font-mono text-[12px] text-muted">{user.email}</p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge tone={isAdmin(user) ? "ember" : "muted"}>{isAdmin(user) ? "裁判" : "玩家"}</Badge>
              </div>

              {liveHref && user.livePlatform ? (
                <a
                  href={liveHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="clip-notch-sm mt-2 inline-flex items-center gap-1.5 border border-ion/40 bg-ion/10 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.16em] text-ion transition-colors hover:border-ion/70"
                >
                  <Radio className="h-3 w-3" />
                  {livePlatformLabel(user.livePlatform)}
                </a>
              ) : null}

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
                {user.bio.length > 0 ? user.bio : "还没有填写个人简介。"}
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line/70 pt-3">
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">昵称</div>
                  <div className="mt-1 truncate font-mono text-xs text-ink">
                    {user.nickname && user.nickname.length > 0 ? user.nickname : "未填写"}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">QQ</div>
                  <div className="mt-1 truncate font-mono text-xs text-ink">
                    {user.qq && user.qq.length > 0 ? user.qq : "未填写"}
                  </div>
                </div>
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
                {/* ELO 归选手个人：赛事详情里已经不再有「ELO 榜」，这里才是它的归属 */}
                <div className="col-span-2 border-t border-line/40 pt-2">
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">ELO 评分</div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span
                      className={cn(
                        "truncate font-display text-sm font-bold tabular-nums",
                        elo.hasData ? "text-flare" : "text-muted",
                      )}
                    >
                      {elo.scoreText}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted">
                      {elo.games > 0 ? `${elo.games} 局已结算` : "还没打过 ELO 赛事"}
                    </span>
                  </div>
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
              <Badge tone={user.rankScreenshotUrl && user.historyRankScreenshotUrl ? "success" : "muted"}>
                {user.rankScreenshotUrl && user.historyRankScreenshotUrl ? "已上传" : "待补齐"}
              </Badge>
            </div>
            <RankMedalWall
              best={normalizeRank(user.bestRankTier) || normalizeRank(user.rankTier)}
              className="mt-3"
            />
            {approved ? (
              <details className="mt-3 border-t border-line/70">
                <summary className="cursor-pointer pt-3 text-sm text-muted hover:text-ink">查看段位截图</summary>
                <div className="mt-3 space-y-3">
                  <RankShot title="上赛季排位" url={user.rankScreenshotUrl} />
                  <RankShot title="历史段位" url={user.historyRankScreenshotUrl ?? ""} />
                </div>
              </details>
            ) : (
              <>
                <div className="mt-3 space-y-3">
                  <RankShot title="上赛季排位" url={user.rankScreenshotUrl} />
                  <RankShot title="历史段位" url={user.historyRankScreenshotUrl ?? ""} />
                </div>
                <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
                  两张图随「保存档案」写入资料
                </p>
              </>
            )}
          </Card>

          {/* 账号安全放最后：改密是低频操作，不该压住段位凭证 */}
          {!approved && <AccountSecurityCard />}
        </div>

        <div className="space-y-6 lg:col-span-8">
          <ProfileForm
            key={`${user.id}-${approved}`}
            user={user}
          />
          <MyOverstatCard />
          <MyMercenaryCard available={Boolean(user.mercenaryAvailable)} />
        </div>
      </div>

      {/* 底部：战队 + 快捷入口 */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="lg:col-span-2">
          <SectionTitle
            index="02 / SQUAD"
            title="我的战队"
            hint="当前所在的战队与人数，点进可管理成员。"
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
              description="自己建一支队伍；或开启本页的「接受转会」，等队长发转会邀请。"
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
                        {team.memberCount} 人 · {team.captainId === user.id ? "队长" : "队员"}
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

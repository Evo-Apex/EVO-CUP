import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { api } from "@/lib/api";

/**
 * 后端注册、自助改密与后台改密共用「密码至少 8 位（按字符数，不是字节）」的口径，
 * 改密不能比开号更松：注册不收 6 位、改密却能设成 6 位，同一个站里就有两套标准。
 */
const PASSWORD_MIN = 8;

/**
 * bcrypt 只认前 72 字节，后端对超长直接回 400（「新密码过长（最多 72 字节，约 24 个汉字）」）。
 *
 * 为什么按字节校验而不是按 maxLength：中文口令一个字 3 字节，
 * 用 72 个字符当上限会放过「24 个汉字 + 更多」这种后端一定拒的输入，
 * 玩家点提交才看到报错，还得回头猜是哪个框太长。
 */
const PASSWORD_MAX_BYTES = 72;

/** 用 TextEncoder 量 UTF-8 字节数（后端按字节算上限）。 */
function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * 改密表单。
 *
 * 为什么「确认密码」不发给后端：接口只有 currentPassword / newPassword，
 * 确认框纯粹是防手滑的本地校验，多传一个字段老后端可能直接 400。
 */
export const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, "请输入当前密码"),
    newPassword: z
      .string()
      .min(PASSWORD_MIN, `新密码至少 ${PASSWORD_MIN} 位`)
      .refine((value) => utf8Length(value) <= PASSWORD_MAX_BYTES, {
        message: `新密码最多 ${PASSWORD_MAX_BYTES} 字节（约 24 个汉字）`,
      }),
    confirmPassword: z.string().min(1, "请再输一次新密码"),
  })
  .refine((values) => values.newPassword === values.confirmPassword, {
    // path 指到确认框：根节点的错误 react-hook-form 渲染不出来，玩家只会看到「按钮没反应」
    path: ["confirmPassword"],
    message: "两次输入的新密码不一致",
  })
  // 后端也会拒「新密码 = 当前密码」：前端先拦一道，省掉一次 400 往返
  .refine((values) => values.newPassword !== values.currentPassword, {
    path: ["newPassword"],
    message: "新密码不能和当前密码相同",
  });

type PasswordFormValues = z.infer<typeof passwordSchema>;

const EMPTY_VALUES: PasswordFormValues = {
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
};

/**
 * 「账号安全」卡：改密码。
 *
 * 独立一张卡 + 独立 mutation：不并进上方的资料表单 —— 那张是整体 PATCH /me，
 * 混进来会让「保存档案」顺手把密码框当资料提交，改密失败还会连累资料存不进去。
 */
export function AccountSecurityCard({ onSaved }: { onSaved?: () => void }) {
  const form = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: EMPTY_VALUES,
  });

  const mutation = useMutation({
    // 只提交接口认识的字段：确认框是本地的，别把多出来的键丢给后端。
    mutationFn: (values: PasswordFormValues) =>
      api.patch<void>("/me/password", {
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      }),
    onSuccess: () => {
      // 成功后清空三个输入框：密码明文留在框里，截图、旁看都会泄露。
      form.reset(EMPTY_VALUES);
      toast.success("密码已更新，下次登录请使用新密码");
      onSaved?.();
    },
    onError: (error) => {
      // 错误原样透传后端文案（「当前密码不正确」「密码至少 8 位」），
      // 前端自己换一句话只会让玩家对不上到底哪一项填错了。
      toast.error((error as Error).message);
    },
  });

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-[12px] tracking-[0.3em] text-ember/80">SECURITY / 账号安全</div>
          <h2 className="mt-1 font-display text-xl font-bold uppercase tracking-[0.08em] text-ink">
            修改密码
          </h2>
        </div>
        <Badge tone="muted">
          <KeyRound className="h-3 w-3" />
          {PASSWORD_MIN} 位起
        </Badge>
      </div>

      <p className="mt-1 text-[12px] leading-relaxed text-muted">
        改密需要先验证当前密码。改完不会退出登录，其他设备上的旧登录也仍然有效。
      </p>

      <form
        className="mt-3 space-y-3"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <Field>
          <Label htmlFor="security-current-password">当前密码</Label>
          <Input
            id="security-current-password"
            type="password"
            autoComplete="current-password"
            placeholder="登录时使用的密码"
            maxLength={PASSWORD_MAX_BYTES}
            disabled={mutation.isPending}
            {...form.register("currentPassword")}
          />
          <FieldError>{form.formState.errors.currentPassword?.message}</FieldError>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="security-new-password">新密码</Label>
            <Input
              id="security-new-password"
              type="password"
              autoComplete="new-password"
              placeholder={`至少 ${PASSWORD_MIN} 位`}
              maxLength={PASSWORD_MAX_BYTES}
              disabled={mutation.isPending}
              {...form.register("newPassword")}
            />
            <FieldError>{form.formState.errors.newPassword?.message}</FieldError>
          </Field>
          <Field>
            <Label htmlFor="security-confirm-password">确认新密码</Label>
            <Input
              id="security-confirm-password"
              type="password"
              autoComplete="new-password"
              placeholder="再输一次新密码"
              maxLength={PASSWORD_MAX_BYTES}
              disabled={mutation.isPending}
              {...form.register("confirmPassword")}
            />
            <FieldError>{form.formState.errors.confirmPassword?.message}</FieldError>
          </Field>
        </div>

        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
          新密码至少 {PASSWORD_MIN} 位，最多 {PASSWORD_MAX_BYTES} 字节（约 24 个汉字）
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            <ShieldCheck className="h-3 w-3 text-success" />
            密码只用于本站登录
          </span>
          <Button type="submit" size="sm" disabled={mutation.isPending}>
            {mutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" />
            )}
            更新密码
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default AccountSecurityCard;

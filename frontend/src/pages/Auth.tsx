import { useCallback, useState, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";
import {
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Mail,
  Radar,
  ShieldCheck,
  Sparkles,
  Trophy,
  TriangleAlert,
  UserRound,
  Users,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { Spinner } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import type { AuthResult } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

export type AuthMode = "login" | "register";

export interface AuthPageProps {
  mode: AuthMode;
}

const DEMO_PASSWORD = "apexnexus2026";

interface DemoAccount {
  login: string;
  role: string;
  note: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { login: "referee", role: "管理员", note: "裁判台 · 赛程与结果录入" },
  { login: "wraith_king", role: "玩家", note: "Neon Wraiths 队长" },
];

interface SellingPoint {
  index: string;
  title: string;
  desc: string;
  icon: ReactNode;
}

const SELLING_POINTS: SellingPoint[] = [
  {
    index: "01",
    title: "三人小队 · 一码入队",
    desc: "队长生成邀请码，队友凭码直接落位；主力与替补角色随时调整，凑满三人即可报名。",
    icon: <Users className="h-4 w-4" />,
  },
  {
    index: "02",
    title: "20 队原子名额 · 自动候补",
    desc: "名额锁死在 20 队，满员自动排进候补队列；有人退赛即刻按序递补，绝不多发一个位。",
    icon: <Layers className="h-4 w-4" />,
  },
  {
    index: "03",
    title: "实时积分榜 · 赛点制",
    desc: "SSE 推送每一局的名次与击杀，ALGS 名次分即时结算；赛点门槛前吃鸡即冻结榜单。",
    icon: <Trophy className="h-4 w-4" />,
  },
];

const loginSchema = z.object({
  login: z.string().min(3, "账号至少 3 个字符").max(64, "账号最多 64 个字符"),
  password: z.string().min(1, "请输入登录密码").max(72, "密码最长 72 位"),
});

type LoginValues = z.infer<typeof loginSchema>;

const registerSchema = z
  .object({
    username: z
      .string()
      .min(3, "用户名至少 3 个字符")
      .max(20, "用户名最多 20 个字符")
      .regex(/^[A-Za-z0-9_]+$/, "仅允许字母、数字与下划线"),
    email: z.string().min(1, "请输入邮箱").max(160, "邮箱过长").email("邮箱格式不正确"),
    password: z.string().min(8, "密码至少 8 位").max(72, "密码最长 72 位"),
    confirm: z.string().min(1, "请再次输入密码"),
  })
  .refine((values) => values.password === values.confirm, {
    path: ["confirm"],
    message: "两次输入的密码不一致",
  });

type RegisterValues = z.infer<typeof registerSchema>;

function redirectTarget(state: unknown): string {
  if (state && typeof state === "object" && "from" in state) {
    const from = (state as { from?: unknown }).from;
    if (typeof from === "string" && from.startsWith("/")) return from;
  }
  return "/";
}

/** 登录/注册成功后的统一收尾：写入 store、刷新 me 查询、提示并跳转。 */
function useAuthenticated() {
  const setAuth = useAuthStore((state) => state.setAuth);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const target = redirectTarget(location.state);

  return useCallback(
    (result: AuthResult, message: string) => {
      setAuth(result.token, result.user);
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      toast.success(message);
      navigate(target, { replace: true });
    },
    [navigate, queryClient, setAuth, target],
  );
}

function LogoMark({ className }: { className?: string }) {
  const [broken, setBroken] = useState(false);

  if (broken) {
    return (
      <span
        className={cn(
          "clip-notch-sm flex items-center justify-center border border-ember/40 bg-ember/10 text-ember",
          className,
        )}
      >
        <Crosshair className="h-1/2 w-1/2" />
      </span>
    );
  }

  return (
    <img
      src="/assets/brand/app-icon-512.png"
      alt="ApexNexus"
      className={cn("object-contain", className)}
      onError={() => setBroken(true)}
    />
  );
}

function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="leading-none">
      <div
        className={cn(
          "font-display font-bold uppercase tracking-[0.16em] text-ink",
          compact ? "text-lg" : "text-2xl",
        )}
      >
        Apex<span className="text-ember">Nexus</span>
      </div>
      <div
        className={cn(
          "mt-1 font-mono uppercase text-muted",
          compact ? "text-[11px] tracking-[0.3em]" : "text-[11px] tracking-[0.34em]",
        )}
      >
        tournament ops console
      </div>
    </div>
  );
}

function BrandPanel() {
  return (
    <aside className="relative hidden w-[54%] shrink-0 flex-col justify-between overflow-hidden border-r border-line/70 bg-panel/50 px-10 py-12 lg:flex xl:px-16">
      <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-50 [mask-image:linear-gradient(to_bottom,black,transparent_88%)]" />
      <div className="pointer-events-none absolute inset-y-0 -left-1/3 w-1/3 animate-scan bg-gradient-to-r from-transparent via-ember/10 to-transparent" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(38rem_28rem_at_28%_8%,color-mix(in_srgb,var(--accent)_16%,transparent),transparent_62%)]" />

      <div className="relative">
        <div className="flex items-center gap-3">
          <LogoMark className="h-12 w-12" />
          <Wordmark />
        </div>

        <div className="mt-12">
          <span className="inline-flex items-center gap-2 border border-ion/30 bg-ion/5 px-2.5 py-1 font-mono text-[12px] uppercase tracking-[0.24em] text-ion">
            <Radar className="h-3 w-3" />
            战术频道已就绪
          </span>
          <h2 className="mt-5 font-display text-4xl font-bold leading-[1.12] tracking-[0.02em] text-ink xl:text-[3rem]">
            让二十支队伍跑在
            <br />
            <span className="text-glow text-ember">同一个频道</span>上
          </h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-muted">
            组队、报名、签到、计分、赛点判定 —— 全部收进一张战术 HUD。
            不用再拿表格对账，也不用半夜手动算分。
          </p>
        </div>

        <ul className="mt-10 divide-y divide-line/60 border border-line/70 bg-void/45">
          {SELLING_POINTS.map((point) => (
            <li key={point.index} className="flex gap-4 px-4 py-4">
              <span className="clip-notch-sm flex h-9 w-9 shrink-0 items-center justify-center border border-line bg-white/[0.04] text-ember">
                {point.icon}
              </span>
              <span className="min-w-0">
                <span className="flex items-baseline gap-2">
                  <span className="font-mono text-[12px] tracking-[0.24em] text-ember/70">
                    {point.index}
                  </span>
                  <span className="font-display text-sm font-semibold uppercase tracking-[0.1em] text-ink">
                    {point.title}
                  </span>
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-muted">{point.desc}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="relative mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line/70 pt-5 font-mono text-[12px] uppercase tracking-[0.22em] text-muted">
        <span className="inline-flex items-center gap-2">
          <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ion" />
          SSE 链路在线
        </span>
        <span>20 队 · 原子名额</span>
        <span>ALGS 赛点制</span>
        <span className="text-muted/60">v1.0 · CN</span>
      </div>
    </aside>
  );
}

function ModeTabs({ mode, state }: { mode: AuthMode; state: unknown }) {
  const tabs: { key: AuthMode; to: string; label: string }[] = [
    { key: "login", to: "/login", label: "登录" },
    { key: "register", to: "/register", label: "注册" },
  ];

  return (
    <div className="grid grid-cols-2 border-b border-line/70">
      {tabs.map((tab) => {
        const active = tab.key === mode;
        return (
          <Link
            key={tab.key}
            to={tab.to}
            state={state}
            replace
            aria-current={active ? "page" : undefined}
            className={cn(
              "py-3 text-center font-display text-xs font-semibold uppercase tracking-[0.2em] transition-colors",
              active ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:bg-white/[0.04] hover:text-ink",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}

function IconField({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted">
        {icon}
      </span>
      {children}
    </div>
  );
}

function FormAlert({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="clip-notch-sm flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-xs text-ember"
    >
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="leading-relaxed">{message}</span>
    </div>
  );
}

function LoginForm() {
  const onAuthenticated = useAuthenticated();
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { login: "", password: "" },
  });

  const mutation = useMutation({
    mutationFn: (values: LoginValues) =>
      api.post<AuthResult>("/auth/login", {
        login: values.login.trim(),
        password: values.password,
      }),
    onSuccess: (result) => onAuthenticated(result, `登录成功 · 欢迎归队 ${result.user.username}`),
    onError: (error) => toast.error(error.message),
  });

  const pending = mutation.isPending;

  const fillDemo = (login: string) => {
    setValue("login", login, { shouldValidate: true, shouldDirty: true });
    setValue("password", DEMO_PASSWORD, { shouldValidate: true, shouldDirty: true });
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit((values) => {
        mutation.mutate(values);
      })}
    >
      <Field>
        <Label htmlFor="login-account">账号</Label>
        <IconField icon={<UserRound className="h-4 w-4" />}>
          <Input
            id="login-account"
            type="text"
            autoComplete="username"
            placeholder="用户名或邮箱"
            className="pl-10"
            aria-invalid={errors.login ? true : undefined}
            {...register("login")}
          />
        </IconField>
        <FieldError>{errors.login?.message}</FieldError>
      </Field>

      <Field>
        <Label htmlFor="login-password">密码</Label>
        <IconField icon={<Lock className="h-4 w-4" />}>
          <Input
            id="login-password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            placeholder="输入登录密码"
            className="pl-10 pr-11"
            aria-invalid={errors.password ? true : undefined}
            {...register("password")}
          />
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? "隐藏密码" : "显示密码"}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-muted transition-colors hover:text-ink"
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </IconField>
        <FieldError>{errors.password?.message}</FieldError>
      </Field>

      <FormAlert message={mutation.error?.message} />

      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? (
          <>
            <Spinner className="h-4 w-4" />
            校验中…
          </>
        ) : (
          <>
            接入系统
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </Button>

      <div className="border border-line/80 bg-void/50 p-3">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
            演示账号 · 点击填充
          </span>
          <KeyRound className="h-3.5 w-3.5 text-ion" />
        </div>
        <div className="mt-2.5 grid gap-1.5">
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.login}
              type="button"
              onClick={() => fillDemo(account.login)}
              className={cn(
                "group flex items-center justify-between gap-3 border border-line/70 bg-white/[0.02] px-2.5 py-2 text-left transition-colors",
                "hover:border-ember/50 hover:bg-ember/5",
              )}
            >
              <span className="min-w-0">
                <span className="block truncate font-mono text-[12px] text-ink">{account.login}</span>
                <span className="mt-0.5 block truncate text-[12px] text-muted">{account.note}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.18em] text-ember/70 transition-colors group-hover:text-ember">
                {account.role}
              </span>
            </button>
          ))}
        </div>
        <p className="mt-2 font-mono text-[12px] text-muted/70">统一密码 · {DEMO_PASSWORD}</p>
      </div>
    </form>
  );
}

function RegisterForm() {
  const onAuthenticated = useAuthenticated();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { username: "", email: "", password: "", confirm: "" },
  });

  const mutation = useMutation({
    mutationFn: (values: RegisterValues) =>
      api.post<AuthResult>("/auth/register", {
        username: values.username.trim(),
        email: values.email.trim(),
        password: values.password,
      }),
    onSuccess: (result) => onAuthenticated(result, `档案已建立 · 欢迎加入 ${result.user.username}`),
    onError: (error) => toast.error(error.message),
  });

  const pending = mutation.isPending;

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit((values) => {
        mutation.mutate(values);
      })}
    >
      <Field>
        <Label htmlFor="register-username">用户名</Label>
        <IconField icon={<UserRound className="h-4 w-4" />}>
          <Input
            id="register-username"
            type="text"
            autoComplete="username"
            placeholder="例如 wraith_king"
            className="pl-10"
            aria-invalid={errors.username ? true : undefined}
            {...register("username")}
          />
        </IconField>
        <FieldError>{errors.username?.message}</FieldError>
        <p className="mt-1 font-mono text-[12px] text-muted/60">3-20 位 · 字母、数字、下划线</p>
      </Field>

      <Field>
        <Label htmlFor="register-email">邮箱</Label>
        <IconField icon={<Mail className="h-4 w-4" />}>
          <Input
            id="register-email"
            type="email"
            autoComplete="email"
            placeholder="pilot@apexnexus.gg"
            className="pl-10"
            aria-invalid={errors.email ? true : undefined}
            {...register("email")}
          />
        </IconField>
        <FieldError>{errors.email?.message}</FieldError>
      </Field>

      <Field>
        <Label htmlFor="register-password">密码</Label>
        <IconField icon={<Lock className="h-4 w-4" />}>
          <Input
            id="register-password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            placeholder="至少 8 位"
            className="pl-10 pr-11"
            aria-invalid={errors.password ? true : undefined}
            {...register("password")}
          />
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? "隐藏密码" : "显示密码"}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-muted transition-colors hover:text-ink"
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </IconField>
        <FieldError>{errors.password?.message}</FieldError>
        <p className="mt-1 font-mono text-[12px] text-muted/60">建议混合大小写与数字，长度 8-72 位</p>
      </Field>

      <Field>
        <Label htmlFor="register-confirm">确认密码</Label>
        <IconField icon={<ShieldCheck className="h-4 w-4" />}>
          <Input
            id="register-confirm"
            type={showConfirm ? "text" : "password"}
            autoComplete="new-password"
            placeholder="再输入一次密码"
            className="pl-10 pr-11"
            aria-invalid={errors.confirm ? true : undefined}
            {...register("confirm")}
          />
          <button
            type="button"
            onClick={() => setShowConfirm((value) => !value)}
            aria-label={showConfirm ? "隐藏密码" : "显示密码"}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-muted transition-colors hover:text-ink"
          >
            {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </IconField>
        <FieldError>{errors.confirm?.message}</FieldError>
      </Field>

      <FormAlert message={mutation.error?.message} />

      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? (
          <>
            <Spinner className="h-4 w-4" />
            写入中…
          </>
        ) : (
          <>
            建立档案
            <Sparkles className="h-4 w-4" />
          </>
        )}
      </Button>

      <div className="flex items-start gap-2 border border-line/70 bg-void/45 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
        <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ion/80" />
        <span>
          只想先看看界面？演示账号{" "}
          <span className="font-mono text-ink">referee</span> /{" "}
          <span className="font-mono text-ink">wraith_king</span>，统一密码{" "}
          <span className="font-mono text-ink">{DEMO_PASSWORD}</span>，在登录页可一键填充。
        </span>
      </div>
    </form>
  );
}

export default function AuthPage({ mode }: AuthPageProps) {
  const location = useLocation();
  const parentState = location.state;

  return (
    <div className="relative min-h-screen overflow-hidden bg-void">
      <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30 [mask-image:radial-gradient(78%_60%_at_50%_18%,black,transparent)]" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(50rem_36rem_at_14%_-8%,color-mix(in_srgb,var(--accent)_18%,transparent),transparent_60%),radial-gradient(44rem_30rem_at_92%_4%,color-mix(in_srgb,var(--accent-2)_10%,transparent),transparent_58%),radial-gradient(38rem_28rem_at_58%_112%,color-mix(in_srgb,var(--accent-3)_7%,transparent),transparent_60%)]" />
      <div className="scanline pointer-events-none absolute inset-0" />

      <div className="relative mx-auto flex min-h-screen w-full max-w-[1440px] flex-col lg:flex-row">
        <BrandPanel />

        <section className="relative flex flex-1 flex-col px-4 py-6 sm:px-8 sm:py-10 lg:px-12 lg:py-12 xl:px-16">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 lg:hidden">
              <LogoMark className="h-10 w-10" />
              <Wordmark compact />
            </div>
            <Link
              to="/"
              className="ml-auto inline-flex shrink-0 items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.22em] text-muted transition-colors hover:text-ember"
            >
              <ArrowLeft className="h-3 w-3" />
              返回指挥中心
            </Link>
          </div>

          <div className="flex flex-1 items-center justify-center py-8">
            <div className="animate-rise w-full max-w-[460px]">
              <Card>
                <ModeTabs mode={mode} state={parentState} />

                <div className="px-5 pb-5 pt-6 sm:px-7">
                  <div className="flex items-center justify-between gap-3 font-mono text-[12px] uppercase tracking-[0.28em]">
                    <span className="text-ember">
                      {mode === "login" ? "SEC-01" : "SEC-02"} · 身份校验
                    </span>
                    <span className="text-muted/70">
                      {mode === "login" ? "AUTH/LOGIN" : "AUTH/REGISTER"}
                    </span>
                  </div>
                  <h1 className="mt-3 font-display text-3xl font-bold uppercase tracking-[0.05em] text-ink">
                    {mode === "login" ? "接入指挥中心" : "建立作战档案"}
                  </h1>
                  <p className="mt-2 text-xs leading-relaxed text-muted">
                    {mode === "login"
                      ? "用用户名或邮箱登录，同步你的战队、报名状态与积分榜位置。"
                      : "注册即生成个人档案，之后可以自建小队、用邀请码入队，或投递自由人名片。"}
                  </p>
                </div>

                <div className="border-t border-line/70 px-5 pb-6 pt-5 sm:px-7">
                  {mode === "login" ? <LoginForm /> : <RegisterForm />}
                </div>

                <div className="border-t border-line/70 bg-void/45 px-5 py-3.5 text-center text-xs text-muted sm:px-7">
                  {mode === "login" ? (
                    <>
                      还没有作战档案？
                      <Link
                        to="/register"
                        state={parentState}
                        className="ml-1.5 font-display font-semibold uppercase tracking-[0.16em] text-ember transition-colors hover:text-ember-soft"
                      >
                        立即注册
                      </Link>
                    </>
                  ) : (
                    <>
                      已有账号？
                      <Link
                        to="/login"
                        state={parentState}
                        className="ml-1.5 font-display font-semibold uppercase tracking-[0.16em] text-ember transition-colors hover:text-ember-soft"
                      >
                        返回登录
                      </Link>
                    </>
                  )}
                </div>
              </Card>

              <p className="mt-5 flex items-center justify-center gap-2 font-mono text-[12px] uppercase tracking-[0.22em] text-muted/60">
                <ShieldCheck className="h-3 w-3 text-ion/70" />
                JWT 本地存储 · 仅用于本次会话
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-4 font-mono text-[12px] uppercase tracking-[0.22em] text-muted/60">
            <span>© 2026 ApexNexus · 社区驱动</span>
            <span>与 EA / Respawn 无隶属关系</span>
          </div>
        </section>
      </div>
    </div>
  );
}

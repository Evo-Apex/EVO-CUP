import { useCallback, useState, type ChangeEvent, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
  Layers,
  Lock,
  Mail,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trophy,
  TriangleAlert,
  UserRound,
  Users,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Seo } from "@/components/Seo";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { Skeleton, Spinner } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { brandForSkin } from "@/lib/brand";
import type { AuthResult } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import { usePreferencesStore } from "@/store/preferences";

export type AuthMode = "login" | "register";

export interface AuthPageProps {
  mode: AuthMode;
}

interface SellingPoint {
  index: string;
  title: string;
  desc: string;
  icon: ReactNode;
}

const SELLING_POINTS: SellingPoint[] = [
  {
    index: "01",
    title: "人数不限 · 转会入队",
    desc: "队长在转会大厅邀请队员，选手同意后入队；队里满 3 人就能报名，报名时选 3～4 人上场。",
    icon: <Users className="h-4 w-4" />,
  },
  {
    index: "02",
    title: "20 队名额 · 自动候补",
    desc: "名额上限 20 队，满员自动进入候补队列；有人退赛按序递补。",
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
    // 后端只认 5 位数字：这里先卡死格式，避免明知必错还发一次请求（还会累计验证码尝试次数）。
    captchaCode: z
      .string()
      .min(1, "请输入验证码")
      .regex(/^\d{5}$/, "验证码为 5 位数字"),
  })
  .refine((values) => values.password === values.confirm, {
    path: ["confirm"],
    message: "两次输入的密码不一致",
  });

type RegisterValues = z.infer<typeof registerSchema>;

interface CaptchaChallenge {
  /** 一次性票据号；随注册请求体回传，不占表单输入位。 */
  id: string;
  /** 已是 data:image/svg+xml;base64,...，可直接塞给 <img src>，无需再拼前缀。 */
  image: string;
  width: number;
  height: number;
  expiresIn: number;
}

/** 注册验证码每次下发都是全新的，因此不进全局 qk 缓存键，只在注册页局部使用。 */
function fetchCaptcha(): Promise<CaptchaChallenge> {
  // 带一个时间戳：某些反代/浏览器会把「验证码接口」当 GET 缓存住，
  // 刷新页面拿回来的还是同一张过期的图，看起来就是「刷新没反应」。
  return api.get<CaptchaChallenge>(`/auth/captcha?t=${Date.now()}`);
}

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
      // me 缓存先落一笔服务端视角的真数据（v33 · C3）：登录回包就是权威来源，
      // 后续任何消费 qk.me() 的组件第一帧拿到的就是新账号，而不是空缓存再闪一次。
      queryClient.setQueryData(qk.me(), result.user);
      void queryClient.invalidateQueries({ queryKey: qk.me() });
      toast.success(message);
      navigate(target, { replace: true });
    },
    [navigate, queryClient, setAuth, target],
  );
}

function LogoMark({ className }: { className?: string }) {
  const skin = usePreferencesStore((state) => state.skin);
  const brand = brandForSkin(skin);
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
      src={brand.logo}
      alt={brand.name}
      className={cn("object-contain", className)}
      onError={() => setBroken(true)}
    />
  );
}

function Wordmark({ compact = false }: { compact?: boolean }) {
  const skin = usePreferencesStore((state) => state.skin);
  const brand = brandForSkin(skin);
  const first = brand.id === "evo-cup" ? "EVO" : "Apex";
  const second = brand.id === "evo-cup" ? "CUP" : "NEXUS";
  return (
    <div className="leading-none">
      <div
        className={cn(
          "font-display font-bold uppercase tracking-[0.16em] text-ink",
          compact ? "text-lg" : "text-2xl",
        )}
      >
        {first}
        <span className="text-ember">{second}</span>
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
            组队、报名、计分与赛点判定集中在一处。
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
        <span>20 队 · 名额实时</span>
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
    onSuccess: (result) => onAuthenticated(result, `登录成功 · ${result.user.username}`),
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
    setValue,
    formState: { errors },
  } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { username: "", email: "", password: "", confirm: "", captchaCode: "" },
  });

  // 打开注册页就要有图，useQuery 的「首次挂载即取」正好对上；
  // gcTime 给 0 是因为验证码一次性且 5 分钟过期 —— 缓存一张旧图，下次进来点提交必然报错。
  const {
    data: captcha,
    isError: captchaFailed,
    isFetching: captchaFetching,
    error: captchaQueryError,
    refetch: refetchCaptcha,
  } = useQuery({
    queryKey: ["auth-captcha"],
    queryFn: fetchCaptcha,
    staleTime: 0,
    gcTime: 0,
    // 429 是限流，等 1.5 秒自动重试两次，用户不用手动点；
    // 其它错误（反代没配、跨域）重试也没用，立刻显示失败原因。
    retry: (failureCount, error) =>
      (error as { status?: number } | null)?.status === 429 && failureCount < 2,
    retryDelay: 1500,
    refetchOnWindowFocus: false,
  });

  /** 换一张：旧答案随旧图一起作废，输入框必须同步清空，否则用户会拿着上一张的答案提交。 */
  const refreshCaptcha = () => {
    setValue("captchaCode", "");
    void refetchCaptcha();
  };

  const mutation = useMutation({
    mutationFn: (values: RegisterValues) =>
      api.post<AuthResult>("/auth/register", {
        username: values.username.trim(),
        email: values.email.trim(),
        password: values.password,
        // captchaId 不在输入框里，跟着表单体一起提交即可（它就是服务端签发的票据号）。
        captchaId: captcha?.id ?? "",
        captchaCode: values.captchaCode,
      }),
    onSuccess: (result) => onAuthenticated(result, `档案已建立 · ${result.user.username}`),
    onError: (error) => {
      toast.error(error.message);
      // 验证码答错会累计尝试次数、答对即销毁，失败后拿同一个 id 重提必然再错；
      // 所以统一换一张并清空输入，用户只重填一次就能继续。
      refreshCaptcha();
    },
  });

  const pending = mutation.isPending;
  // 没有可用的验证码就别放行：请求注定 400，还会白白消耗一次验证码尝试。
  const captchaReady = Boolean(captcha) && !captchaFailed;
  const captchaError = (captchaQueryError as Error | null)?.message ?? "请检查网络后重试";

  /** 只收数字：maxLength 拦不住粘贴进来的字母与空格，脏字符留在框里会让人误以为输入有效。 */
  const handleCaptchaInput = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    const digits = raw.replace(/\D/g, "").slice(0, 5);
    // 输入框是非受控的：只改表单状态时脏字符可能还留在眼前，所以顺手把 DOM 值也改回来。
    if (digits !== raw) event.target.value = digits;
    setValue("captchaCode", digits, {
      shouldDirty: true,
      // 只有已经报过错才边输边校验，避免刚敲一位就弹「验证码为 5 位数字」。
      shouldValidate: Boolean(errors.captchaCode),
    });
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={handleSubmit((values) => {
        // 按钮 disabled 挡得住点击，但挡不住 Enter 的隐式提交：这里再兜一道，避免发出必错的请求。
        if (!captchaReady) {
          toast.error("验证码还没加载好，请点「换一张」重试");
          return;
        }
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
            placeholder="pilot@example.com"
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

      <Field>
        <Label htmlFor="register-captcha">验证码</Label>
        <div className="flex flex-wrap items-start gap-3">
          {/* 后端固定出 190×64 的 SVG：按原尺寸展示才不会把点阵字拉伸糊掉，窄屏交给 max-w-full 兜底 */}
          {captcha && !captchaFailed ? (
            <img
              src={captcha.image}
              alt="注册验证码"
              width={captcha.width}
              height={captcha.height}
              className="h-auto max-w-full shrink-0 border border-line bg-white/[0.04]"
            />
          ) : captchaFailed ? (
            <div className="flex h-16 w-[190px] shrink-0 flex-col items-stretch gap-1">
              <button
                type="button"
                onClick={refreshCaptcha}
                disabled={captchaFetching}
                className="clip-notch-sm flex min-h-9 flex-1 items-center justify-center border border-ember/40 bg-ember/10 px-2 text-center text-[12px] leading-relaxed text-ember transition-colors hover:bg-ember/15 disabled:opacity-60"
              >
                {captchaFetching ? "正在重试…" : "验证码加载失败，点此重试"}
              </button>
              <p className="line-clamp-2 text-[11px] leading-tight text-muted" title={captchaError}>
                {captchaError}
              </p>
            </div>
          ) : (
            <Skeleton className="h-16 w-[190px] shrink-0 border border-line" />
          )}

          <div className="flex min-w-0 flex-1 basis-[9rem] flex-col gap-2">
            <Input
              id="register-captcha"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={5}
              placeholder="5 位数字"
              className="font-mono tracking-[0.35em]"
              aria-invalid={errors.captchaCode ? true : undefined}
              {...register("captchaCode")}
              onChange={handleCaptchaInput}
            />
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              aria-label="换一张验证码"
              onClick={refreshCaptcha}
              disabled={captchaFetching}
            >
              {captchaFetching ? (
                <Spinner className="h-3.5 w-3.5" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              换一张
            </Button>
          </div>
        </div>
        <FieldError>{errors.captchaCode?.message}</FieldError>
        <p className="mt-1 font-mono text-[12px] text-muted/60">5 位数字 · 5 分钟内有效</p>
      </Field>

      <FormAlert message={mutation.error?.message} />

      <Button type="submit" size="lg" className="w-full" disabled={pending || !captchaReady}>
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

    </form>
  );
}

export default function AuthPage({ mode }: AuthPageProps) {
  const location = useLocation();
  const parentState = location.state;
  const skin = usePreferencesStore((state) => state.skin);
  const brand = brandForSkin(skin);

  return (
    <div className="relative min-h-screen overflow-hidden bg-void">
      {/* evo 皮肤：标题就是品牌主标题；其余皮肤落回 /login·/register 路由默认标题 */}
      <Seo title={brand.id === "evo-cup" ? "EVO CUP 玩家社区" : undefined} />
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
                      ? "用用户名或邮箱登录，同步战队、报名状态与积分榜位置。"
                      : "注册即生成个人档案，可自建战队，或开启「接受转会」等队长邀请。"}
                  </p>
                </div>

                <div className="border-t border-line/70 px-5 pb-6 pt-5 sm:px-7">
                  {mode === "login" ? <LoginForm /> : <RegisterForm />}
                </div>

                <div className="border-t border-line/70 bg-void/45 px-5 py-3.5 text-center text-xs text-muted sm:px-7">
                  {mode === "login" ? (
                    <>
                      还没有账号，可先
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
                      已有账号，直接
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
            <span>© 2026 {brand.name} · 社区驱动</span>
            <span>与 EA / Respawn 无隶属关系</span>
          </div>
        </section>
      </div>
    </div>
  );
}

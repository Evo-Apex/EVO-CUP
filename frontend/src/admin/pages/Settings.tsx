import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  DatabaseBackup,
  ExternalLink,
  Gauge,
  Globe,
  HeartPulse,
  Home,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ShieldHalf,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { Separator, Spinner } from "@/components/ui/misc";
import { ApiError, api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import {
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
} from "../components/AdminKit";

/** 与 frontend/package.json 的 version 保持一致（Vite 下不额外注入变量）。 */
const APP_VERSION = "1.0.0";

const API_DOC_URL = "https://github.com/Evo-Apex/evo-cup/blob/main/docs/API.md";

interface PermissionRow {
  capability: string;
  hint: string;
  player: boolean;
  admin: boolean;
}

const PERMISSIONS: PermissionRow[] = [
  { capability: "浏览前台内容", hint: "赛事 / 资讯 / 积分 / 战队", player: true, admin: true },
  { capability: "创建战队与报名", hint: "组队、报名", player: true, admin: true },
  { capability: "录入比分与推进赛程", hint: "admin/tournaments、matches 接口", player: false, admin: true },
  { capability: "发布与管理资讯", hint: "admin/news 增删改", player: false, admin: true },
  { capability: "用户与角色管理", hint: "admin/users 角色互转", player: false, admin: true },
  { capability: "查看运营总览与审计流水", hint: "admin/stats、admin/audit", player: false, admin: true },
];

/** 后台只认这一套 token：皮肤固定 apex、模式固定 dark，不做任何切换。 */
const TOKENS = [
  { name: "bg-void", value: "var(--bg)" },
  { name: "bg-panel", value: "var(--panel)" },
  { name: "bg-panel-2", value: "var(--panel2)" },
  { name: "border-line", value: "var(--line)" },
  { name: "text-ink", value: "var(--fg)" },
  { name: "text-muted", value: "var(--muted)" },
  { name: "text-ember", value: "var(--accent)" },
];

function InfoRow({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/50 py-1.5 last:border-0">
      <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
        {label}
      </span>
      <span
        className={
          mono
            ? "min-w-0 break-all text-right font-mono text-[12px] text-ink"
            : "min-w-0 break-all text-right text-[12px] text-ink"
        }
      >
        {value}
      </span>
    </div>
  );
}

function LinkRow({
  icon,
  title,
  hint,
  href,
  internal,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  href: string;
  internal?: boolean;
}) {
  const body = (
    <>
      <span className="grid h-6 w-6 shrink-0 place-items-center border border-line bg-void/40 text-ember">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-medium text-ink">{title}</span>
        <span className="block truncate font-mono text-[11px] text-muted">{hint}</span>
      </span>
      <ExternalLink className="h-3 w-3 shrink-0 text-muted" />
    </>
  );

  const className =
    "flex items-center gap-2 border border-line bg-void/40 px-2 py-1.5 transition-colors hover:border-ember/40 hover:bg-panel-2/60";

  return internal ? (
    <a href={href} className={className}>
      {body}
    </a>
  ) : (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {body}
    </a>
  );
}

/* -------------------------------------------------------------------------- */
/* 域名与主题卡                                                                */
/*   GET/PATCH /api/admin/settings 里的 evoDomains / evoLock                     */
/*   GET 也要 theme.manage（读不到就整卡只读）；PATCH 同样由 theme.manage 管写。    */
/* -------------------------------------------------------------------------- */

interface SiteSettings {
  evoDomains: string[];
  evoLock: boolean;
  /** 每日自动备份开关：旧后端不下发这个键时按「关闭」展示。 */
  backupDaily?: boolean;
  /** 备份保留天数（1-30）：旧后端不下发这个键时按默认 7 天展示。 */
  backupKeep?: number;
}

const SETTINGS_KEY = qk.admin("settings");

/* 自动备份：保留天数范围与默认值（后端还没下发 backupKeep 时按 7 天展示）。 */
const BACKUP_KEEP_MIN = 1;
const BACKUP_KEEP_MAX = 30;
const BACKUP_KEEP_DEFAULT = 7;

function readBackupDaily(value: unknown): boolean {
  return value === true;
}

function readBackupKeep(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= BACKUP_KEEP_MIN && parsed <= BACKUP_KEEP_MAX
    ? parsed
    : BACKUP_KEEP_DEFAULT;
}

/** 1-30 的整数；空串 / 小数 / 越界都不提交，避免后端一圈 400 才知道填错。 */
function parseBackupKeep(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= BACKUP_KEEP_MIN && value <= BACKUP_KEEP_MAX ? value : null;
}

/** 单个域名 1-120 个字符；最多 50 个。与后端校验保持同一口径。 */
const DOMAIN_MAX_LENGTH = 120;
const DOMAINS_MAX = 50;

/** 只收小写字母 / 数字 / 点 / 中划线；`*.` 只允许出现在最前面。 */
const DOMAIN_PATTERN = /^(\*\.)?[a-z0-9.-]+$/;

/** 后端可能把空值回成 null，这里一次收敛成数组，渲染时不用到处判空。 */
function readDomains(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * 保存前逐行校验：服务端还要再校验一次，前端先指出哪一行不对，运营才不会盲目重试。
 * 重复行直接去重而不是报错 —— 从表格里复制出来带重复是很常见的。
 */
function parseDomains(raw: string): { domains: string[]; errors: string[] } {
  const domains: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  raw.split(/\r?\n/).forEach((line, index) => {
    const value = line.trim();
    if (!value) return;
    const lineNo = index + 1;

    if (value.length > DOMAIN_MAX_LENGTH) {
      errors.push(`第 ${lineNo} 行超过 ${DOMAIN_MAX_LENGTH} 个字符`);
      return;
    }
    if (!DOMAIN_PATTERN.test(value)) {
      errors.push(`第 ${lineNo} 行「${value}」只能用小写字母、数字、点与中划线`);
      return;
    }

    const host = value.startsWith("*.") ? value.slice(2) : value;
    if (!host) {
      errors.push(`第 ${lineNo} 行「${value}」缺少 *. 后面的域名`);
      return;
    }
    if (host.includes("*")) {
      errors.push(`第 ${lineNo} 行「${value}」只允许一个 *. 前缀`);
      return;
    }

    if (seen.has(value)) return;
    seen.add(value);
    domains.push(value);
  });

  if (domains.length > DOMAINS_MAX) {
    errors.push(`最多 ${DOMAINS_MAX} 个域名，当前 ${domains.length} 个（重复项已去重）`);
  }

  return { domains, errors };
}

/* -------------------------------------------------------------------------- */
/* 能力闸门与域名匹配                                                          */
/*   · theme.manage    —— 改域名白名单与 EVO 皮肤锁                              */
/*   · settings.manage —— 改自动备份开关与保留天数                                */
/*   前端只做禁用与只读提示，真正的拒绝仍在服务端。                               */
/* -------------------------------------------------------------------------- */

const THEME_PERMISSION = "theme.manage";
const SETTINGS_PERMISSION = "settings.manage";

interface MyPermissionsPayload {
  permissions?: unknown;
}

interface PermissionCatalogPayload {
  matrix?: Record<string, Record<string, boolean>>;
}

interface PermissionGate {
  /** 权限结论还没拿到：按钮先禁用一帧，避免有权限的人先看到灰按钮。 */
  loading: boolean;
  /** 两个权限来源都读不到：按只读处理，并提示可以刷新重试。 */
  failed: boolean;
  /** 某个能力键是否可用；拿不到结论时一律 false。 */
  has: (key: string) => boolean;
}

/**
 * 当前账号的能力键：GET /api/me/permissions 为准，读不到时才退到权限矩阵。
 *
 * 为什么以「我的权限」为准：它回的是这个账号实际拥有的键（数据库里的
 * 角色覆盖也算进去了）；矩阵只是「我这个角色的默认列」，拿它当日常口径
 * 会在「同一角色、只给个别人开 theme.manage」的配置下判错。
 * 矩阵只在 /me/permissions 没挂载 / 被网关拦掉时兜底，避免整页永远只读。
 */
function usePermissionGate(): PermissionGate {
  const user = useAuthStore((s) => s.user);
  const role = String(user?.role ?? "").trim().toLowerCase();

  const meQuery = useQuery({
    queryKey: qk.admin("me-permissions"),
    queryFn: async () => {
      const payload = await api.get<MyPermissionsPayload>("/me/permissions");
      return Array.isArray(payload?.permissions)
        ? payload.permissions.filter((key): key is string => typeof key === "string")
        : [];
    },
    retry: false,
    staleTime: 60_000,
  });

  const me = meQuery.data ?? null;

  const catalogQuery = useQuery({
    // 与「权限」页的矩阵分开缓存：这一把只用来兜「我的权限」读不到的场。
    queryKey: qk.admin("permissions", "gate"),
    queryFn: () => api.get<PermissionCatalogPayload>("/admin/permissions"),
    enabled: meQuery.isError,
    retry: false,
    staleTime: 60_000,
  });

  const column = catalogQuery.data?.matrix?.[role] ?? {};

  const has = (key: string): boolean => {
    if (me !== null) return me.includes(key);
    return column[key] === true;
  };

  return {
    loading: meQuery.isLoading || (meQuery.isError && catalogQuery.isLoading),
    failed: meQuery.isError && catalogQuery.isError,
    has,
  };
}

/** hostname 归一化：小写、去端口、去末尾点（与前台 lib/siteSettings 同一口径）。 */
function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "");
}

/**
 * 与前台 lib/siteSettings 同一套匹配规则：精确 / `*.` 前缀通配 / `后缀.*` 通配。
 *
 * 两边各写一份是因为后台要拿「还没保存的草稿」比对；
 * 前台那份读的是启动时缓存的公开设置，拿它判草稿只会得出上一次保存的答案。
 */
function matchDomain(host: string, pattern: string): boolean {
  if (!host || !pattern) return false;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    return host.length > suffix.length && host.endsWith(suffix);
  }
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1);
    return host.length > prefix.length && host.startsWith(prefix);
  }
  return host === pattern;
}

function findMatchedDomain(host: string, domains: string[]): string | null {
  for (const pattern of domains) {
    if (matchDomain(host, pattern)) return pattern;
  }
  return null;
}

/** 站点设置：域名卡与备份卡共用一把缓存键，两张卡只会发一次请求。 */
function useSiteSettings() {
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => api.get<SiteSettings>("/site/settings"),
    // 403 / 404 重试也没用，只会让「读不到设置」的提示晚出现。
    retry: false,
    staleTime: 60_000,
  });
}

/** 开关小方钮：两处开关共用，避免一处像按钮、一处像装饰。 */
function SwitchKnob({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "flex h-4 w-8 shrink-0 items-center border px-0.5 transition-colors",
        on ? "justify-end border-ember/60 bg-ember/20" : "justify-start border-line bg-void",
      )}
    >
      <span className={cn("h-2.5 w-2.5", on ? "bg-ember" : "bg-muted/70")} />
    </span>
  );
}

/**
 * 只读提示条：必须写明「缺哪个权限、去哪授予」。
 * 只说「没有权限」等于让运营来问我们，而不是自己去要权限。
 */
function ReadOnlyNotice({
  label,
  permission,
  hint,
}: {
  label: string;
  permission: string;
  hint?: string;
}) {
  return (
    <div className="flex items-start gap-2.5 border-b border-ember/30 bg-ember/[0.06] px-4 py-2.5">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
      <p className="min-w-0 text-[13px] leading-relaxed text-muted">
        <span className="text-ink">需要「{label}」权限，请联系超管授予。</span>
        {`当前账号缺 ${permission}，这一卡只能查看；${
          hint ?? "超管可在「权限」页给角色勾上这一项。"
        }`}
      </p>
    </div>
  );
}

function DomainCard({ gate }: { gate: PermissionGate }) {
  const queryClient = useQueryClient();
  const settingsQuery = useSiteSettings();
  const forbidden =
    settingsQuery.error instanceof ApiError && settingsQuery.error.status === 403;

  // 读口 403（缺 theme.manage）时退到公开设置：域名白名单本来就是公开信息，
  // 这一卡要能显示「当前值 + 只读」，而不是给一块空板。
  const publicQuery = useQuery({
    queryKey: qk.admin("settings", "public-readonly"),
    queryFn: () => api.get<SiteSettings>("/public/settings"),
    enabled: forbidden,
    retry: false,
    staleTime: 60_000,
  });

  const saved = settingsQuery.data ?? publicQuery.data;
  const savedDomains = readDomains(saved?.evoDomains);
  const savedCount = savedDomains.length;

  const [text, setText] = useState("");
  const [lock, setLock] = useState(false);
  // 脏标记的用途是：后台自动刷新时不要把手上没保存的域名冲回上次保存的样子。
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!saved || dirty) return;
    setText(readDomains(saved.evoDomains).join("\n"));
    setLock(Boolean(saved.evoLock));
  }, [saved, dirty]);

  const parsed = parseDomains(text);

  // 权限结论没回来之前先禁用：有权限的人不该先看到一个灰按钮、过一秒再变亮。
  const checking = gate.loading;
  const canEdit = gate.has(THEME_PERMISSION);

  // 当前域名按「草稿」匹配：运营刚粘进来的域名还没保存，也要能立刻看到会不会命中。
  const hostname = typeof window === "undefined" ? "" : normalizeHost(window.location.hostname);
  const matchedDomain = hostname ? findMatchedDomain(hostname, parsed.domains) : null;

  const saveMutation = useMutation({
    mutationFn: (body: Pick<SiteSettings, "evoDomains" | "evoLock">) =>
      api.patch<Partial<SiteSettings>>("/site/settings", body),
    onSuccess: (result) => {
      // 回包为空（或只回一部分）时用本地这次提交的值兜底，别把刚保存的显示丢掉。
      const nextDomains = readDomains(result?.evoDomains ?? parsed.domains);
      const nextLock = result?.evoLock ?? lock;
      // 函数式合并：同一把缓存键上还有备份卡的两个字段，整对象覆盖会把它们抹掉。
      queryClient.setQueryData<SiteSettings>(SETTINGS_KEY, (old) => ({
        ...(old ?? { evoDomains: [], evoLock: false }),
        evoDomains: nextDomains,
        evoLock: nextLock,
      }));
      setText(nextDomains.join("\n"));
      setLock(nextLock);
      setDirty(false);
      toast.success(
        `已保存：${nextDomains.length} 个域名 · EVO 皮肤${nextLock ? "已锁定" : "未锁定"}`,
      );
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiError && error.status === 403
          ? "需要「域名与主题」权限，请联系超管授予"
          : (error as Error).message || "保存失败",
      );
    },
  });

  const pending = saveMutation.isPending;
  const missingThemePermission = !checking && !canEdit;
  // 读口（GET /admin/settings）也要 theme.manage：403 时既读不到、也改不了，
  // 这一卡按「公开值只读」处理，而不是弹一个无从下手的加载失败。
  const denied = missingThemePermission || forbidden;
  const errors = parsed.errors;
  // FieldError 只收单段字符串：先拼好，别把数组塞进去只显示成「,」。
  const errorText =
    errors.length === 0
      ? null
      : `${errors.slice(0, 3).join("；")}${
          errors.length > 3 ? `；…等 ${errors.length} 处` : ""
        }`;
  // 没改动也允许点保存（幂等 PATCH）：比一个灰掉的按钮更容易解释；
  // 但没 theme.manage（或读口已经 403）时连这个按钮也要锁住，不能让人点出一个 403。
  const canSave = errors.length === 0 && !pending && canEdit && !checking && !forbidden;

  const resetDraft = () => {
    setText(savedDomains.join("\n"));
    setLock(Boolean(saved?.evoLock));
    setDirty(false);
  };

  return (
    <Panel className="lg:col-span-12">
      <PanelHead
        title="域名与主题"
        hint="EVO domains / skin lock"
        icon={Globe}
        actions={
          <>
            {denied ? (
              <Badge tone="muted">
                <Lock className="h-3 w-3" />
                只读
              </Badge>
            ) : null}
            <Meta>
              当前生效 <span className="text-ink tabular-nums">{savedCount}</span> 个
            </Meta>
            <button
              type="button"
              onClick={() => {
                void settingsQuery.refetch();
                // 403 时显示的是公开值：重试也要把它一起刷新，否则只读视图会停在旧域名上。
                if (forbidden) void publicQuery.refetch();
              }}
              className="text-muted transition-colors hover:text-ember"
              aria-label="重新读取站点设置"
            >
              <RefreshCw
                className={cn("h-3 w-3", settingsQuery.isFetching && "animate-spin")}
              />
            </button>
          </>
        }
      />

      {settingsQuery.isLoading || (forbidden && publicQuery.isLoading) ? (
        <SkeletonRows rows={5} />
      ) : settingsQuery.isError && !forbidden ? (
        <div className="p-2">
          <ErrorBlock
            title="站点设置加载失败"
            message={(settingsQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void settingsQuery.refetch()}
          />
        </div>
      ) : (
        <>
          {denied ? (
            <ReadOnlyNotice
              label="域名与主题"
              permission={THEME_PERMISSION}
              hint={
                forbidden
                  ? "后台读口（GET /api/admin/settings）也要 theme.manage：这里显示的是公开接口 /api/public/settings 的当前值，保存与锁定 EVO 皮肤需要该权限。"
                  : gate.failed
                    ? "权限清单读取失败，暂按只读处理；可点右上角刷新或稍后再试。"
                    : "超管可在「权限」页给对应角色勾上这一项，勾上后刷新本页即可编辑。"
              }
            />
          ) : null}

          <div className="grid gap-3 px-4 py-3 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Field>
                <Label htmlFor="evo-domains">EVO 域名白名单</Label>
                <Textarea
                  id="evo-domains"
                  value={text}
                  readOnly={denied || checking}
                  onChange={(event) => {
                    setText(event.target.value);
                    setDirty(true);
                  }}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  placeholder={"evo.apexnexus.gg\n*.evo.apexnexus.gg"}
                  title={denied ? "需要「域名与主题」权限" : undefined}
                  className="min-h-36 font-mono text-[13px] leading-relaxed"
                />
                {/* 当前访问域名：按草稿实时匹配，保存前就能确认「这个域名到底进不进 EVO」 */}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 border border-line/70 bg-void/40 px-2 py-1.5">
                  <Meta>当前访问域名：</Meta>
                  <span
                    className="min-w-0 max-w-full truncate font-mono text-[12px] text-ink"
                    title={hostname || "无法读取 location.hostname"}
                  >
                    {hostname || "未知"}
                  </span>
                  <span className="text-muted">·</span>
                  {matchedDomain ? (
                    <Badge tone="success">
                      <Check className="h-3 w-3" />
                      命中
                    </Badge>
                  ) : (
                    <Badge tone="muted">未命中</Badge>
                  )}
                  {matchedDomain ? (
                    <span
                      className="min-w-0 truncate font-mono text-[11px] uppercase tracking-[0.08em] text-muted"
                      title={`命中规则 ${matchedDomain}`}
                    >
                      {matchedDomain}
                    </span>
                  ) : null}
                  <Meta className="ml-auto">{dirty ? "按草稿匹配" : "按已保存匹配"}</Meta>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  <span>每行一个域名，支持 *. 前缀通配</span>
                  <span className="tabular-nums">
                    {parsed.domains.length}/{DOMAINS_MAX}
                  </span>
                </div>
                {errorText ? <FieldError>{errorText}</FieldError> : null}
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                  1-120 个字符，只收小写字母、数字、点与中划线；重复行会自动去重。
                  清空表示没有 EVO 域名；*. 匹配其下所有子域（不含裸域名本身）。
                </p>
              </Field>
            </div>

            <div className="space-y-2 lg:col-span-5">
              <button
                type="button"
                role="switch"
                aria-checked={lock}
                disabled={denied || checking}
                onClick={() => {
                  setLock((prev) => !prev);
                  setDirty(true);
                }}
                className={cn(
                  "w-full border px-3 py-2.5 text-left transition-colors",
                  lock
                    ? "border-ember/50 bg-ember/10"
                    : "border-line bg-void/40 hover:border-ember/30",
                  (denied || checking) && "cursor-not-allowed opacity-60 hover:border-line",
                )}
                title={denied ? "需要「域名与主题」权限" : undefined}
              >
                <span className="flex items-center gap-2.5">
                  <SwitchKnob on={lock} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
                      锁定 EVO 皮肤
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
                      打开时 EVO 域名下的用户不能切回其它皮肤。
                    </span>
                  </span>
                  <Badge tone={lock ? "ember" : "muted"}>
                    {lock ? <Lock className="h-3 w-3" /> : null}
                    {lock ? "已锁定" : "未锁定"}
                  </Badge>
                </span>
              </button>

              <div className="border border-line/70 bg-void/40 px-3 py-2.5">
                <Meta>当前生效</Meta>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-display text-[28px] font-bold leading-none tabular-nums text-ink">
                    {savedCount}
                  </span>
                  <span className="text-[12px] text-muted">个域名</span>
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                  这个数字是服务端已保存的白名单；左边文本框里是本次要提交的内容。
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-2.5">
            <Meta>
              {dirty ? (
                <span className="text-ember">有未保存改动</span>
              ) : (
                <span>与服务端一致</span>
              )}
              {" · "}
              当前生效 <span className="text-ink tabular-nums">{savedCount}</span> 个域名
            </Meta>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={resetDraft}
                disabled={!dirty || pending}
              >
                撤销改动
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  saveMutation.mutate({ evoDomains: parsed.domains, evoLock: lock })
                }
                disabled={!canSave}
                title={denied ? "需要「域名与主题」权限" : undefined}
              >
                {pending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {pending ? "保存中" : "保存"}
              </Button>
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* 自动备份卡                                                                  */
/*   GET/PATCH /api/admin/settings { backupDaily, backupKeep }                 */
/*   备份写入 uploads/backup，含用户密码哈希 —— 恢复后用户直接用原密码登录。      */
/* -------------------------------------------------------------------------- */

function BackupCard({ gate }: { gate: PermissionGate }) {
  const queryClient = useQueryClient();
  const settingsQuery = useSiteSettings();

  const saved = settingsQuery.data;
  const savedDaily = readBackupDaily(saved?.backupDaily);
  const savedKeep = readBackupKeep(saved?.backupKeep);

  const [daily, setDaily] = useState(false);
  const [keepText, setKeepText] = useState(String(BACKUP_KEEP_DEFAULT));
  // 与域名卡同一套脏标记：后台刷新时不要把手上的改动冲掉。
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!saved || dirty) return;
    setDaily(readBackupDaily(saved.backupDaily));
    setKeepText(String(readBackupKeep(saved.backupKeep)));
  }, [saved, dirty]);

  const keep = parseBackupKeep(keepText);

  // 与域名卡不同的闸门：自动备份只认 settings.manage，不拿 theme.manage 放行。
  const checking = gate.loading;
  const canEdit = gate.has(SETTINGS_PERMISSION);
  const forbidden =
    settingsQuery.error instanceof ApiError && settingsQuery.error.status === 403;
  // 读口与域名卡共用 GET /admin/settings（要 theme.manage）：403 时连开关状态都看不到，
  // 不能拿「设置加载失败」糊过去，要写清缺的是哪个键、改的又是哪个键。
  const denied = (!checking && !canEdit) || forbidden;

  const saveMutation = useMutation({
    mutationFn: (body: { backupDaily: boolean; backupKeep: number }) =>
      api.patch<Partial<SiteSettings>>("/site/settings", body),
    onSuccess: (result) => {
      const nextDaily = typeof result?.backupDaily === "boolean" ? result.backupDaily : daily;
      const nextKeep = readBackupKeep(result?.backupKeep ?? keep);
      // 函数式合并：域名卡刚保存的 evoDomains / evoLock 不能被这一卡抹掉。
      queryClient.setQueryData<SiteSettings>(SETTINGS_KEY, (old) => ({
        ...(old ?? { evoDomains: [], evoLock: false }),
        backupDaily: nextDaily,
        backupKeep: nextKeep,
      }));
      setDaily(nextDaily);
      setKeepText(String(nextKeep));
      setDirty(false);
      toast.success(
        nextDaily
          ? `已保存：每天自动备份，保留 ${nextKeep} 天`
          : `已保存：自动备份已关闭（保留 ${nextKeep} 天）`,
      );
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiError && error.status === 403
          ? "需要「站点设置」权限，请联系超管授予"
          : (error as Error).message || "保存失败",
      );
    },
  });

  const pending = saveMutation.isPending;
  const canSave = keep !== null && !pending && canEdit && !checking;

  const resetDraft = () => {
    setDaily(savedDaily);
    setKeepText(String(savedKeep));
    setDirty(false);
  };

  return (
    <Panel className="lg:col-span-12">
      <PanelHead
        title="自动备份"
        hint="daily snapshot / retention"
        icon={DatabaseBackup}
        actions={
          <>
            {denied ? (
              <Badge tone="muted">
                <Lock className="h-3 w-3" />
                只读
              </Badge>
            ) : null}
            <Meta>写入 uploads/backup</Meta>
            <button
              type="button"
              onClick={() => void settingsQuery.refetch()}
              className="text-muted transition-colors hover:text-ember"
              aria-label="重新读取自动备份设置"
            >
              <RefreshCw
                className={cn("h-3 w-3", settingsQuery.isFetching && "animate-spin")}
              />
            </button>
          </>
        }
      />

      {settingsQuery.isLoading ? (
        <SkeletonRows rows={3} />
      ) : forbidden ? (
        <>
          <ReadOnlyNotice
            label="域名与主题"
            permission={THEME_PERMISSION}
            hint="自动备份与域名共用 GET /api/admin/settings，读不到就显示不了当前开关；改自动备份另需 settings.manage。"
          />
          <div className="px-4 py-3">
            <Meta>读不到自动备份状态 · 授予 theme.manage 后刷新本页</Meta>
          </div>
        </>
      ) : settingsQuery.isError ? (
        <div className="p-2">
          <ErrorBlock
            title="自动备份设置加载失败"
            message={(settingsQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void settingsQuery.refetch()}
          />
        </div>
      ) : (
        <>
          {denied ? (
            <ReadOnlyNotice
              label="站点设置"
              permission={SETTINGS_PERMISSION}
              hint={
                gate.failed
                  ? "权限清单读取失败，暂按只读处理；可点右上角刷新或稍后再试。"
                  : "超管可在「权限」页给对应角色勾上「站点设置」，勾上后刷新本页即可编辑。"
              }
            />
          ) : null}

          <div className="grid gap-3 px-4 py-3 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <button
                type="button"
                role="switch"
                aria-checked={daily}
                disabled={denied || checking}
                onClick={() => {
                  setDaily((prev) => !prev);
                  setDirty(true);
                }}
                className={cn(
                  "w-full border px-3 py-2.5 text-left transition-colors",
                  daily
                    ? "border-ember/50 bg-ember/10"
                    : "border-line bg-void/40 hover:border-ember/30",
                  (denied || checking) && "cursor-not-allowed opacity-60 hover:border-line",
                )}
                title={denied ? "需要「站点设置」权限" : undefined}
              >
                <span className="flex items-center gap-2.5">
                  <SwitchKnob on={daily} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
                      每日自动备份
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
                      每天自动导出一份整库快照，写入 uploads/backup；文件里含用户密码哈希。
                    </span>
                  </span>
                  <Badge tone={daily ? "ember" : "muted"}>
                    {daily ? "开启" : "关闭"}
                  </Badge>
                </span>
              </button>

              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                备份写入 <span className="font-mono text-ink">uploads/backup</span>，
                包含用户密码哈希：恢复后用户可直接用原密码登录，不再重置，请按敏感文件保管。
                排障时先看「数据备份」页的手动导出是否正常，再看这里的每日快照。
              </p>
            </div>

            <div className="lg:col-span-5">
              <Field>
                <Label htmlFor="backup-keep">保留天数</Label>
                <Input
                  id="backup-keep"
                  type="number"
                  inputMode="numeric"
                  min={BACKUP_KEEP_MIN}
                  max={BACKUP_KEEP_MAX}
                  step={1}
                  value={keepText}
                  readOnly={denied || checking}
                  onChange={(event) => {
                    setKeepText(event.target.value);
                    setDirty(true);
                  }}
                  className="h-9 text-[13px] tabular-nums"
                  aria-describedby="backup-keep-hint"
                />
                {keep === null ? (
                  <FieldError>
                    {`保留天数要填 ${BACKUP_KEEP_MIN}-${BACKUP_KEEP_MAX} 的整数`}
                  </FieldError>
                ) : null}
                <p
                  id="backup-keep-hint"
                  className="mt-1.5 text-[12px] leading-relaxed text-muted"
                >
                  只保留最近 {BACKUP_KEEP_MIN}-{BACKUP_KEEP_MAX} 天的快照，更早的自动清理；
                  关闭自动备份后这个数字仍会保存，方便下次打开时沿用。
                </p>
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-2.5">
            <Meta>
              {dirty ? (
                <span className="text-ember">有未保存改动</span>
              ) : (
                <span>与服务端一致</span>
              )}
              {" · "}
              已保存 每日{savedDaily ? "开启" : "关闭"} · 保留{" "}
              <span className="text-ink tabular-nums">{savedKeep}</span> 天
            </Meta>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={resetDraft}
                disabled={!dirty || pending}
              >
                撤销改动
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  saveMutation.mutate({
                    backupDaily: daily,
                    backupKeep: keep ?? BACKUP_KEEP_DEFAULT,
                  })
                }
                disabled={!canSave}
                title={denied ? "需要「站点设置」权限" : undefined}
              >
                {pending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {pending ? "保存中" : "保存"}
              </Button>
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

export default function Settings() {
  const user = useAuthStore((s) => s.user);
  // 能力闸门在页面级取一次：域名卡与自动备份卡各用各的键，只发一轮权限请求。
  const gate = usePermissionGate();

  const healthQuery = useQuery({
    queryKey: qk.admin("health"),
    queryFn: async () => {
      const startedAt = performance.now();
      await api.get<{ status: string; time: string }>("/health");
      return { latency: Math.max(1, Math.round(performance.now() - startedAt)) };
    },
    retry: false,
    staleTime: 30_000,
  });

  const apiBase = typeof window === "undefined" ? "/api" : `${window.location.origin}/api`;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / settings"
        title="系统设置"
        description="域名白名单、EVO 皮肤锁与每日自动备份可改并即时保存；运行环境只读，后台固定深色。"
        actions={
          <>
            <Badge tone="ember">{user?.role === "admin" ? "ADMIN" : (user?.role ?? "GUEST")}</Badge>
            <Meta>v{APP_VERSION}</Meta>
          </>
        }
      />

      <div className="grid gap-2.5 lg:grid-cols-12">
        {/* 能改的东西放最上面：这一页其余卡片基本是只读环境信息 */}
        <DomainCard gate={gate} />
        <BackupCard gate={gate} />

        <Panel className="lg:col-span-5">
          <PanelHead title="运行环境" hint="build / api" icon={Info} />
          <div className="px-4 py-2.5">
            <InfoRow label="前端版本" value={`v${APP_VERSION}`} />
            <InfoRow label="API 地址" value={apiBase} />
            <InfoRow label="外观" value="ApexNexus 站点品牌 · 深色（赛事品牌按赛事设置）" />
            <InfoRow label="运行环境" value={import.meta.env.MODE} />
            <InfoRow label="后台入口" value="/admin" />
            <InfoRow
              label="登录账号"
              value={user ? `${user.username} · ${user.role}` : "未登录"}
            />
          </div>

          <div className="border-t border-line px-4 py-2.5">
            <Meta>设计 token</Meta>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {TOKENS.map((token) => (
                <span
                  key={token.name}
                  className="inline-flex items-center gap-1.5 border border-line bg-void/40 px-1.5 py-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted"
                >
                  <span
                    className="inline-block h-2.5 w-2.5 border border-line"
                    style={{ background: token.value }}
                  />
                  {token.name}
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
              所有后台页面只消费 bg-void / panel / panel-2、text-ink / muted / ember 与 border-line，
              没有写死色值，也不提供皮肤或明暗切换入口。
            </p>
          </div>
        </Panel>

        <Panel className="lg:col-span-7">
          <PanelHead title="角色权限" hint="player vs admin" icon={ShieldHalf} />
          <TableWrap minWidth="min-w-[560px]">
            <THead>
              <TH>能力</TH>
              <TH>说明</TH>
              <TH className="w-14 text-center">玩家</TH>
              <TH className="w-14 text-center">管理员</TH>
            </THead>
            <tbody>
              {PERMISSIONS.map((row) => (
                <TR key={row.capability}>
                  <TD className="whitespace-nowrap font-medium text-ink">{row.capability}</TD>
                  <TD className="text-[12px] text-muted">{row.hint}</TD>
                  <TD className="text-center">
                    {row.player ? (
                      <Check className="mx-auto h-3.5 w-3.5 text-flare" />
                    ) : (
                      <X className="mx-auto h-3.5 w-3.5 text-muted/50" />
                    )}
                  </TD>
                  <TD className="text-center">
                    {row.admin ? (
                      <Check className="mx-auto h-3.5 w-3.5 text-ember" />
                    ) : (
                      <X className="mx-auto h-3.5 w-3.5 text-muted/50" />
                    )}
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
            <Meta>玩家只做前台动作；管理员额外拿到比分、资讯与用户管理权限。</Meta>
            {/* 这张表只是概览，真正按角色细调的矩阵在「权限」页 */}
            <Link
              to="/admin/permissions"
              className="font-mono text-[11px] uppercase tracking-[0.14em] text-ember/80 transition-colors hover:text-ember"
            >
              按角色细调 →
            </Link>
          </div>
        </Panel>

        <Panel className="lg:col-span-5">
          <PanelHead
            title="后端连通性"
            hint="GET /api/health"
            icon={HeartPulse}
            actions={
              <button
                type="button"
                onClick={() => void healthQuery.refetch()}
                className="text-muted transition-colors hover:text-ember"
                aria-label="重试健康检查"
              >
                <RefreshCw className={healthQuery.isFetching ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
              </button>
            }
          />
          <div className="px-4 py-2.5">
            {healthQuery.isLoading ? (
              <span className="flex items-center gap-1.5 font-mono text-[12px] text-muted">
                <Spinner className="h-3 w-3" />
                检测中
              </span>
            ) : healthQuery.isError ? (
              <span className="flex items-center gap-2">
                <Badge tone="ember">失败</Badge>
                <span className="max-w-[14rem] truncate font-mono text-[12px] text-muted">
                  {(healthQuery.error as Error)?.message ?? "连接失败"}
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-2">
                <Badge tone="success">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  正常
                </Badge>
                <span className="font-mono text-[12px] tabular-nums text-muted">
                  {healthQuery.data?.latency ?? 0}ms
                </span>
              </span>
            )}
          </div>
        </Panel>

        <Panel className="lg:col-span-7">
          <PanelHead title="快捷出口" hint="site / api / docs" icon={Gauge} />
          <div className="grid gap-1.5 px-4 py-2.5 sm:grid-cols-2">
            <LinkRow icon={<Home className="h-3 w-3" />} title="前台首页" hint="/" href="/" />
            <LinkRow
              icon={<HeartPulse className="h-3 w-3" />}
              title="API 健康检查"
              hint="/api/health"
              href="/api/health"
            />
            <LinkRow
              icon={<BookOpen className="h-3 w-3" />}
              title="接口文档"
              hint="docs/API.md"
              href={API_DOC_URL}
            />
            <LinkRow
              icon={<Info className="h-3 w-3" />}
              title="项目管理规范"
              hint="docs/PROJECT_SPEC.md"
              href="https://github.com/Evo-Apex/evo-cup/blob/main/docs/PROJECT_SPEC.md"
            />
          </div>
          <div className="border-t border-line px-4 py-2">
            <Separator className="mb-1.5" />
            <Meta>前台入口 / · 后台入口 /admin · 所有管理接口需 Bearer Token</Meta>
          </div>
        </Panel>
      </div>
    </div>
  );
}

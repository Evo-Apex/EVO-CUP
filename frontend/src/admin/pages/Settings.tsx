import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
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
  ShieldAlert,
  ShieldHalf,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Label, Textarea } from "@/components/ui/form";
import { Separator, Spinner } from "@/components/ui/misc";
import { ApiError, api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import {
  EmptyBlock,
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

const API_DOC_URL = "https://github.com/YtMour/ApexNexus/blob/main/docs/API.md";

interface PermissionRow {
  capability: string;
  hint: string;
  player: boolean;
  admin: boolean;
}

const PERMISSIONS: PermissionRow[] = [
  { capability: "浏览前台内容", hint: "赛事 / 资讯 / 积分 / 战队", player: true, admin: true },
  { capability: "创建战队与报名", hint: "组队、报名、签到", player: true, admin: true },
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
/*   GET/PATCH /api/admin/settings { evoDomains, evoLock }                     */
/* -------------------------------------------------------------------------- */

interface SiteSettings {
  evoDomains: string[];
  evoLock: boolean;
}

const SETTINGS_KEY = qk.admin("settings");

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

function DomainCard() {
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => api.get<SiteSettings>("/admin/settings"),
    // 403 / 404 重试也没用，只会让「读不到设置」的提示晚出现。
    retry: false,
    staleTime: 60_000,
  });

  const saved = settingsQuery.data;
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

  const saveMutation = useMutation({
    mutationFn: (body: SiteSettings) =>
      api.patch<Partial<SiteSettings>>("/admin/settings", body),
    onSuccess: (result) => {
      const next: SiteSettings = {
        // 回包为空（或只回一部分）时用本地这次提交的值兜底，别把刚保存的显示丢掉。
        evoDomains: readDomains(result?.evoDomains ?? parsed.domains),
        evoLock: result?.evoLock ?? lock,
      };
      queryClient.setQueryData(SETTINGS_KEY, next);
      setText(next.evoDomains.join("\n"));
      setLock(next.evoLock);
      setDirty(false);
      toast.success(
        `已保存：${next.evoDomains.length} 个域名 · EVO 皮肤${next.evoLock ? "已锁定" : "未锁定"}`,
      );
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiError && error.status === 403
          ? "仅超级管理员可修改设置"
          : (error as Error).message || "保存失败",
      );
    },
  });

  const pending = saveMutation.isPending;
  const forbidden =
    settingsQuery.error instanceof ApiError && settingsQuery.error.status === 403;
  const errors = parsed.errors;
  // FieldError 只收单段字符串：先拼好，别把数组塞进去只显示成「,」。
  const errorText =
    errors.length === 0
      ? null
      : `${errors.slice(0, 3).join("；")}${
          errors.length > 3 ? `；…等 ${errors.length} 处` : ""
        }`;
  // 没改动也允许点保存（幂等 PATCH）：比一个灰掉的按钮更容易解释。
  const canSave = errors.length === 0 && !pending;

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
            <Meta>
              当前生效 <span className="text-ink tabular-nums">{savedCount}</span> 个
            </Meta>
            <button
              type="button"
              onClick={() => void settingsQuery.refetch()}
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

      {settingsQuery.isLoading ? (
        <SkeletonRows rows={5} />
      ) : forbidden ? (
        <div className="p-3">
          <EmptyBlock
            icon={ShieldAlert}
            title="仅超级管理员可修改设置"
            hint="当前账号没有站点设置的读写权限；域名白名单与 EVO 皮肤锁只对超级管理员开放。"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => void settingsQuery.refetch()}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重试
              </Button>
            }
          />
        </div>
      ) : settingsQuery.isError ? (
        <div className="p-2">
          <ErrorBlock
            title="站点设置加载失败"
            message={(settingsQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void settingsQuery.refetch()}
          />
        </div>
      ) : (
        <>
          <div className="grid gap-3 px-4 py-3 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Field>
                <Label htmlFor="evo-domains">EVO 域名白名单</Label>
                <Textarea
                  id="evo-domains"
                  value={text}
                  onChange={(event) => {
                    setText(event.target.value);
                    setDirty(true);
                  }}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  placeholder={"evo.apexnexus.gg\n*.evo.apexnexus.gg"}
                  className="min-h-36 font-mono text-[13px] leading-relaxed"
                />
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  <span>每行一个域名，支持 *. 前缀通配</span>
                  <span className="tabular-nums">
                    {parsed.domains.length}/{DOMAINS_MAX}
                  </span>
                </div>
                {errorText ? <FieldError>{errorText}</FieldError> : null}
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                  1-120 个字符，只收小写字母、数字、点与中划线；重复行会自动去重。
                  清空表示没有 EVO 域名；*. 只匹配一层子域。
                </p>
              </Field>
            </div>

            <div className="space-y-2 lg:col-span-5">
              <button
                type="button"
                role="switch"
                aria-checked={lock}
                onClick={() => {
                  setLock((prev) => !prev);
                  setDirty(true);
                }}
                className={cn(
                  "w-full border px-3 py-2.5 text-left transition-colors",
                  lock
                    ? "border-ember/50 bg-ember/10"
                    : "border-line bg-void/40 hover:border-ember/30",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <span
                    className={cn(
                      "flex h-4 w-8 shrink-0 items-center border px-0.5 transition-colors",
                      lock
                        ? "justify-end border-ember/60 bg-ember/20"
                        : "justify-start border-line bg-void",
                    )}
                  >
                    <span className={cn("h-2.5 w-2.5", lock ? "bg-ember" : "bg-muted/70")} />
                  </span>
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
        description="域名白名单与 EVO 皮肤锁可改并即时保存；运行环境只读，后台固定深色。"
        actions={
          <>
            <Badge tone="ember">{user?.role === "admin" ? "ADMIN" : (user?.role ?? "GUEST")}</Badge>
            <Meta>v{APP_VERSION}</Meta>
          </>
        }
      />

      <div className="grid gap-2.5 lg:grid-cols-12">
        {/* 能改的东西放最上面：这一页其余卡片基本是只读环境信息 */}
        <DomainCard />

        <Panel className="lg:col-span-5">
          <PanelHead title="运行环境" hint="build / api" icon={Info} />
          <div className="px-4 py-2.5">
            <InfoRow label="前端版本" value={`v${APP_VERSION}`} />
            <InfoRow label="API 地址" value={apiBase} />
            <InfoRow label="外观" value="apex · 深色（固定，不可切换）" />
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
              href="https://github.com/YtMour/ApexNexus/blob/main/docs/PROJECT_SPEC.md"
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

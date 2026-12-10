import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  ExternalLink,
  Gauge,
  HeartPulse,
  Home,
  Info,
  RefreshCw,
  ShieldHalf,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Separator, Spinner } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

import {
  Meta,
  PageHeader,
  Panel,
  PanelHead,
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
        description="后台固定为 apex 深色运营台：外观不做切换，本页只读运行环境、权限矩阵与出口。"
        actions={
          <>
            <Badge tone="ember">{user?.role === "admin" ? "ADMIN" : (user?.role ?? "GUEST")}</Badge>
            <Meta>v{APP_VERSION}</Meta>
          </>
        }
      />

      <div className="grid gap-2.5 lg:grid-cols-12">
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
          <div className="border-t border-line px-4 py-2">
            <Meta>玩家只做前台动作；管理员额外拿到比分、资讯与用户管理权限。</Meta>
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

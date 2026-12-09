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
  Palette,
  RefreshCw,
  ShieldHalf,
  X,
} from "lucide-react";

import { PreferencesMenu } from "@/components/preferences/PreferencesMenu";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator, Spinner } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { LANGUAGES, SKINS, usePreferencesStore } from "@/store/preferences";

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
  { capability: "切换皮肤 / 语言 / 明暗", hint: "本地偏好，仅影响当前浏览器", player: true, admin: true },
  { capability: "录入比分与推进赛程", hint: "admin/tournaments、matches 接口", player: false, admin: true },
  { capability: "发布与管理资讯", hint: "admin/news 增删改", player: false, admin: true },
  { capability: "用户与角色管理", hint: "admin/users 角色互转", player: false, admin: true },
  { capability: "查看后台上线看板", hint: "/admin.html", player: false, admin: true },
];

function InfoRow({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/40 py-2 last:border-0">
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        {label}
      </span>
      <span
        className={
          mono
            ? "min-w-0 break-all text-right font-mono text-[11px] text-ink"
            : "min-w-0 break-all text-right text-xs text-ink"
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
      <span className="grid h-7 w-7 shrink-0 place-items-center border border-line/70 bg-void/50 text-ember">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-ink">{title}</span>
        <span className="block truncate font-mono text-[10px] text-muted">{hint}</span>
      </span>
      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted" />
    </>
  );

  const className =
    "flex items-center gap-2.5 border border-line/70 bg-void/40 px-2.5 py-2 transition-colors hover:border-ember/40 hover:bg-panel-2/70";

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
  const skin = usePreferencesStore((s) => s.skin);
  const language = usePreferencesStore((s) => s.language);
  const mode = usePreferencesStore((s) => s.mode);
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

  const skinLabel = SKINS.find((item) => item.value === skin)?.label ?? skin;
  const langLabel = LANGUAGES.find((item) => item.value === language)?.label ?? language;
  const apiBase = typeof window === "undefined" ? "/api" : `${window.location.origin}/api`;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / SETTINGS
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">
            系统设置
          </h1>
          <p className="mt-1 text-xs text-muted">
            外观偏好、运行环境与角色权限一目了然。皮肤与明暗切换即时生效，无需刷新。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="ember">{user?.role === "admin" ? "ADMIN" : (user?.role ?? "GUEST")}</Badge>
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            v{APP_VERSION}
          </span>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Palette className="h-4 w-4 text-ember" />
              外观与偏好
            </CardTitle>
            <p className="text-[11px] text-muted">
              三套皮肤 × 明暗双模式 × 8 种语言，选择会写入 localStorage 并立即应用。
            </p>
          </CardHeader>
          <CardContent className="space-y-3 p-4 pt-1">
            <div className="flex flex-wrap items-center gap-3 border border-line/70 bg-void/40 px-3 py-3">
              <PreferencesMenu align="left" />
              <span className="font-mono text-[10px] uppercase leading-relaxed tracking-[0.16em] text-muted">
                点击打开偏好面板
                <br />
                皮肤 / 语言 / 明暗
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              {[
                { label: "皮肤", value: skinLabel },
                { label: "语言", value: langLabel },
                { label: "模式", value: mode === "dark" ? "深色" : "浅色" },
              ].map((item) => (
                <div key={item.label} className="border border-line/70 bg-panel-2/50 px-3 py-2">
                  <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                    {item.label}
                  </div>
                  <div className="mt-0.5 truncate text-sm font-medium text-ink">{item.value}</div>
                </div>
              ))}
            </div>

            <p className="text-[11px] leading-relaxed text-muted">
              所有页面只用设计 token（bg-void / panel / panel-2、text-ink / muted / ember、border-line），
              因此换皮肤不会出现写死的颜色残留。
            </p>
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Info className="h-4 w-4 text-ion" />
              系统信息
            </CardTitle>
            <p className="text-[11px] text-muted">当前构建与运行环境。</p>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <InfoRow label="前端版本" value={`v${APP_VERSION}`} />
            <InfoRow label="API 地址" value={apiBase} />
            <InfoRow label="当前皮肤" value={skinLabel} mono={false} />
            <InfoRow label="当前语言" value={langLabel} mono={false} />
            <InfoRow label="当前模式" value={mode === "dark" ? "深色 DARK" : "浅色 LIGHT"} />
            <InfoRow label="运行环境" value={import.meta.env.MODE} />
            <InfoRow label="登录账号" value={user ? `${user.username} · ${user.role}` : "未登录"} />
          </CardContent>
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Gauge className="h-4 w-4 text-flare" />
              快捷链接
            </CardTitle>
            <p className="text-[11px] text-muted">常用出口，后端连通性可直接看健康检查。</p>
          </CardHeader>
          <CardContent className="space-y-2 p-4 pt-1">
            <div className="flex items-center justify-between gap-2 border border-line/70 bg-void/40 px-2.5 py-2">
              <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                <HeartPulse className="h-3.5 w-3.5 text-ember" />
                后端连通性
              </span>
              {healthQuery.isLoading ? (
                <span className="flex items-center gap-1.5 font-mono text-[10px] text-muted">
                  <Spinner className="h-3 w-3" />
                  检测中
                </span>
              ) : healthQuery.isError ? (
                <span className="flex items-center gap-1.5">
                  <span className="max-w-[9rem] truncate font-mono text-[10px] text-ember">
                    {(healthQuery.error as Error)?.message ?? "连接失败"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void healthQuery.refetch()}
                    className="text-muted transition-colors hover:text-ember"
                    aria-label="重试健康检查"
                  >
                    <RefreshCw className="h-3 w-3" />
                  </button>
                </span>
              ) : (
                <Badge tone="success">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  正常 · {healthQuery.data?.latency ?? 0}ms
                </Badge>
              )}
            </div>

            <LinkRow
              icon={<Home className="h-3.5 w-3.5" />}
              title="前台首页"
              hint="/"
              href="/"
            />
            <LinkRow
              icon={<HeartPulse className="h-3.5 w-3.5" />}
              title="API 健康检查"
              hint="/api/health"
              href="/api/health"
            />
            <LinkRow
              icon={<BookOpen className="h-3.5 w-3.5" />}
              title="接口文档"
              hint="docs/API.md"
              href={API_DOC_URL}
            />
            <Separator />
            <p className="font-mono text-[10px] leading-relaxed tracking-[0.12em] text-muted">
              后台入口 /admin.html · 前台入口 / · 所有管理接口需 Bearer Token
            </p>
          </CardContent>
        </Card>

        <Card className="lg:col-span-8">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldHalf className="h-4 w-4 text-ember" />
              角色权限
            </CardTitle>
            <p className="text-[11px] text-muted">
              玩家只做前台动作；管理员额外拿到比分、资讯与用户管理权限。
            </p>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                    <th className="py-2 pr-3 font-medium">能力</th>
                    <th className="py-2 pr-3 font-medium">说明</th>
                    <th className="w-16 py-2 pr-3 text-center font-medium">玩家</th>
                    <th className="w-16 py-2 text-center font-medium">管理员</th>
                  </tr>
                </thead>
                <tbody>
                  {PERMISSIONS.map((row) => (
                    <tr
                      key={row.capability}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                    >
                      <td className="whitespace-nowrap py-2 pr-3 font-medium text-ink">
                        {row.capability}
                      </td>
                      <td className="py-2 pr-3 text-[11px] text-muted">{row.hint}</td>
                      <td className="py-2 pr-3 text-center">
                        {row.player ? (
                          <Check className="mx-auto h-3.5 w-3.5 text-ion" />
                        ) : (
                          <X className="mx-auto h-3.5 w-3.5 text-muted/50" />
                        )}
                      </td>
                      <td className="py-2 text-center">
                        {row.admin ? (
                          <Check className="mx-auto h-3.5 w-3.5 text-ember" />
                        ) : (
                          <X className="mx-auto h-3.5 w-3.5 text-muted/50" />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

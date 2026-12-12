import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import {
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  UserCog,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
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
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";
import { isSuperAdmin, normalizeRole } from "../components/roles";

/* -------------------------------------------------------------------------- */
/* 接口形状（与后端 service.AdminUserView / AdminAdminStats 同形）              */
/*   GET /api/admin/admins        → { items: AdminRow[] }（AdminAccess 口径）  */
/*   GET /api/admin/admins/stats  → AdminsStats（四张计数卡）                  */
/*   POST /api/admin/users/:id/suspend|resume                                 */
/*   PATCH /api/admin/users/:id   { role }（改角色沿用 Users 页端点）           */
/* -------------------------------------------------------------------------- */

interface AdminRow {
  id: string;
  username: string;
  email: string;
  role: string;
  roleLabel: string;
  rank: number;
  status: string;
  lastLoginAt?: string | null;
  suspendedAt?: string | null;
  createdAt: string;
  avatarUrl?: string;
}

interface AdminsStats {
  superAdmins: number;
  maintainers: number;
  customStaffRoles: number;
  staleAdminAccounts: number;
}

interface RoleMeta {
  key: string;
  label: string;
  base: string;
  builtin: boolean;
  rank: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeAdmins(raw: unknown): AdminRow[] {
  const list = isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
  const out: AdminRow[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const id = String(entry.id ?? "");
    if (!id) continue;
    out.push({
      id,
      username: String(entry.username ?? ""),
      email: String(entry.email ?? ""),
      role: String(entry.role ?? "").trim().toLowerCase(),
      roleLabel: String(entry.roleLabel ?? "").trim(),
      rank: typeof entry.rank === "number" && Number.isFinite(entry.rank) ? entry.rank : 0,
      status: String(entry.status ?? "active"),
      lastLoginAt: typeof entry.lastLoginAt === "string" ? entry.lastLoginAt : null,
      suspendedAt: typeof entry.suspendedAt === "string" ? entry.suspendedAt : null,
      createdAt: String(entry.createdAt ?? ""),
      avatarUrl: typeof entry.avatarUrl === "string" ? entry.avatarUrl : undefined,
    });
  }
  return out;
}

/** 角色元数据表：等级分禁选、base 徽章与下拉排序都从这来。 */
function normalizeRoleMeta(raw: unknown): Map<string, RoleMeta> {
  const map = new Map<string, RoleMeta>();
  const list = isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const key = String(entry.key ?? "").trim().toLowerCase();
    if (!key) continue;
    map.set(key, {
      key,
      label: String(entry.label ?? "").trim() || key,
      base: String(entry.base ?? "").trim().toLowerCase(),
      builtin: entry.builtin === true,
      rank: typeof entry.rank === "number" && Number.isFinite(entry.rank) ? entry.rank : 0,
    });
  }
  return map;
}

/** 相对时间：管理员页要回答的是「多久没来了」，不是精确到分钟。 */
function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "从未登录";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "——";
  const diff = Date.now() - ts;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

function isStale(row: AdminRow): boolean {
  if (!row.lastLoginAt) return true;
  const ts = Date.parse(row.lastLoginAt);
  return Number.isFinite(ts) && Date.now() - ts > 30 * 86_400_000;
}

function RoleBadgeCell({ row, roleMeta }: { row: AdminRow; roleMeta: Map<string, RoleMeta> }) {
  const meta = roleMeta.get(row.role);
  return (
    <div className="flex items-center gap-1.5">
      <Badge tone={meta?.builtin ? "ion" : "flare"} title={meta ? `继承 ${meta.base}` : undefined}>
        {row.roleLabel || meta?.label || row.role || "未知角色"}
      </Badge>
      <span
        className="font-mono text-[10px] tabular-nums text-muted/70"
        title="身份等级分（与后端等级闸门同一张表）"
      >
        L{row.rank || meta?.rank || 0}
      </span>
    </div>
  );
}

function StatCard({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: number;
  tone?: "danger";
  hint: string;
}) {
  return (
    <div
      className={cn(
        "border border-line bg-panel px-4 py-3",
        tone === "danger" && value > 0 && "border-ember/50 bg-ember/[0.05]",
      )}
    >
      <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-2xl font-semibold tabular-nums",
          tone === "danger" && value > 0 ? "text-ember" : "text-ink",
        )}
      >
        {value}
      </div>
      <div className="mt-1 text-[11px] leading-relaxed text-muted/80">{hint}</div>
    </div>
  );
}

export default function Admins() {
  const me = useAuthStore((s) => s.user);
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  // 停用/恢复的两段确认：第一个点把该行按钮换成「确认」，第二个点才发请求。
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const adminsQuery = useQuery({
    queryKey: qk.admin("admins", keyword),
    queryFn: async () =>
      normalizeAdmins(
        await api.get<unknown>(`/admin/admins${keyword ? `?q=${encodeURIComponent(keyword)}` : ""}`),
      ),
    placeholderData: keepPreviousData,
  });

  const statsQuery = useQuery({
    queryKey: qk.admin("admins", "stats"),
    queryFn: () => api.get<AdminsStats>("/admin/admins/stats"),
    // 旧后端没这两个端点：404 / 403 不重试，计数卡整条隐藏。
    retry: false,
    staleTime: 60_000,
  });

  // 角色元数据：等级分禁选（rank ≥ 自己就不许选）与 base 徽章都靠它。
  const roleMetaQuery = useQuery({
    queryKey: qk.admin("roles", "meta"),
    queryFn: async () => normalizeRoleMeta(await api.get<unknown>("/admin/roles")),
    retry: false,
    staleTime: 60_000,
  });
  const roleMeta = roleMetaQuery.data;

  const myRole = normalizeRole(me?.role);
  const mySuper = isSuperAdmin(myRole);
  const myRank = me ? (roleMeta?.get(myRole)?.rank ?? 0) : 0;

  const rows = adminsQuery.data ?? [];
  const suspendedCount = rows.filter((row) => row.status === "suspended").length;

  const queryClient = useQueryClient();
  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "admins"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
  };

  const statusMutation = useMutation({
    mutationFn: async ({ id, suspend }: { id: string; suspend: boolean }) => {
      await api.post<unknown>(`/admin/users/${encodeURIComponent(id)}/${suspend ? "suspend" : "resume"}`);
      return { id, suspend };
    },
    onSuccess: ({ id, suspend }) => {
      const row = rows.find((item) => item.id === id);
      toast.success(suspend ? "账号已停用" : "账号已恢复", {
        description: suspend
          ? `${row?.username ?? ""} 的下一次请求会收到 403 account_suspended，已写审计并通知本人。`
          : `${row?.username ?? ""} 可以重新登录了。`,
      });
      setConfirmId(null);
      invalidateAll();
    },
    onError: (error) => {
      setConfirmId(null);
      toast.error((error as Error).message || "操作失败");
    },
  });

  const roleMutation = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: string }) => {
      await api.patch<unknown>(`/admin/users/${encodeURIComponent(id)}`, { role });
      return role;
    },
    onSuccess: (_role, { id }) => {
      const row = rows.find((item) => item.id === id);
      toast.success("角色已更新", { description: `${row?.username ?? ""} → ${_role}` });
      invalidateAll();
    },
    onError: (error) => toast.error((error as Error).message || "改角色失败"),
  });

  const pending = statusMutation.isPending || roleMutation.isPending;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / admins"
        title="管理员"
        description="AdminAccess 口径的全部账号：内置 admin / maintainer 加 base 指向它们的自建角色。停用即踢出——下一次请求就 403。"
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={adminsQuery.isFetching}
            onClick={() => {
              void adminsQuery.refetch();
              void statsQuery.refetch();
            }}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", adminsQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        }
      />

      {/* 四张计数卡：30 天未登录的后台账号是安全信号，>0 时整卡烧红 */}
      {statsQuery.data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="超级管理员" value={statsQuery.data.superAdmins} hint="内置 admin 角色的账号数" />
          <StatCard label="管理维护员" value={statsQuery.data.maintainers} hint="内置 maintainer 角色的账号数" />
          <StatCard
            label="自建 staff 角色"
            value={statsQuery.data.customStaffRoles}
            hint="base 指向 admin / maintainer 的自建角色定义数"
          />
          <StatCard
            label="30 天未登录"
            tone="danger"
            value={statsQuery.data.staleAdminAccounts}
            hint="后台账号 30 天没登录或从未登录：先查是谁，再考虑停用"
          />
        </div>
      ) : null}

      <Panel>
        <PanelHead
          title="管理员名单"
          hint={`${rows.length} 人 · 停用 ${suspendedCount} 人`}
          icon={UserCog}
          actions={<Meta>按等级分降序 · 老资格在下沉的维护员下面</Meta>}
        />

        <Toolbar>
          <ToolbarField label="搜索" htmlFor="admins-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="admins-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索用户名 / 邮箱 / EA ID"
                aria-label="搜索管理员"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>
          <Meta className="ml-auto tabular-nums">
            显示 <span className="text-ink">{rows.length}</span> 人
          </Meta>
        </Toolbar>

        {adminsQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="管理员名单加载失败"
              message={(adminsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void adminsQuery.refetch()}
            />
          </div>
        ) : null}

        {adminsQuery.isLoading ? (
          <SkeletonRows rows={6} />
        ) : rows.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={ShieldAlert}
              title={keyword ? "没有匹配的管理员" : "还没有管理员"}
              hint={
                keyword
                  ? `没有命中「${keyword}」。清掉搜索看全量。`
                  : "至少应该有超管本人——检查 /api/admin/admins 是否返回了 items。"
              }
              action={
                keyword ? (
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                    清除搜索
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => void adminsQuery.refetch()}>
                    再拉一次
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1080px]">
            <THead>
              <TH className="w-[18%]">用户</TH>
              <TH className="w-[16%]">邮箱</TH>
              <TH className="w-[12rem]">角色</TH>
              <TH className="w-[6rem]">状态</TH>
              <TH className="w-[10rem]">最近登录</TH>
              <TH className="w-[9.5rem] max-[1365px]:hidden">创建时间</TH>
              <TH className="w-[13rem] text-right">操作</TH>
            </THead>
            <tbody>
              {rows.map((row) => {
                const isSelf = me?.id === row.id;
                const suspended = row.status === "suspended";
                const stale = isStale(row);
                // 改角色的禁选：等级分 ≥ 自己（且自己不是超管）时选不动。
                const roleOptions = [...(roleMeta?.values() ?? [])].sort((a, b) => b.rank - a.rank);
                return (
                  <TR key={row.id}>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={row.avatarUrl} name={row.username} size="xs" />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-ink">{row.username}</span>
                            {isSelf ? <Badge tone="ion">本人</Badge> : null}
                            {stale ? (
                              <span
                                className="shrink-0 font-mono text-[9px] uppercase tracking-[0.12em] text-ember"
                                title="30 天未登录或从未登录"
                              >
                                静默
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </div>
                    </TD>
                    <TD className="max-w-[13rem] truncate text-muted">{row.email || "——"}</TD>
                    <TD>
                      <RoleBadgeCell row={row} roleMeta={roleMeta ?? new Map()} />
                    </TD>
                    <TD>
                      {suspended ? (
                        <Badge tone="ember" title={row.suspendedAt ? `停用于 ${formatDateTime(row.suspendedAt)}` : undefined}>
                          <ShieldX className="h-3 w-3" />
                          停用
                        </Badge>
                      ) : (
                        <Badge tone="muted">
                          <ShieldCheck className="h-3 w-3" />
                          正常
                        </Badge>
                      )}
                    </TD>
                    <TD
                      className={cn(
                        "whitespace-nowrap font-mono text-[12px] tabular-nums",
                        stale ? "text-ember/90" : "text-muted",
                      )}
                      title={row.lastLoginAt ? formatDateTime(row.lastLoginAt) : "从未登录"}
                    >
                      {relativeTime(row.lastLoginAt)}
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-1">
                        {/* 改角色：rank ≥ 自己禁选（超管豁免），提交走 Users 页同款 PATCH */}
                        <Select
                          aria-label={`修改 ${row.username} 的角色`}
                          className="h-8 w-[9.5rem] text-[12px]"
                          value={row.role}
                          disabled={pending || isSelf}
                          title={isSelf ? "不能改自己（走用户页 / 等级闸门）" : undefined}
                          onChange={(event) => {
                            const next = event.target.value;
                            if (next && next !== row.role) {
                              roleMutation.mutate({ id: row.id, role: next });
                            }
                          }}
                        >
                          {roleOptions.map((option) => {
                            const blocked = !mySuper && !isSelf && option.rank >= myRank;
                            return (
                              <option key={option.key} value={option.key} disabled={blocked}>
                                {option.label} · L{option.rank}
                                {blocked ? "（等级≥你）" : ""}
                              </option>
                            );
                          })}
                        </Select>
                        {/* 停用 / 恢复：两段确认，第二个点才发请求 */}
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            "h-8 gap-1 px-2 text-[12px]",
                            suspended ? "text-ion hover:bg-ion/10" : "text-ember hover:bg-ember/10",
                          )}
                          title={
                            isSelf
                              ? "不能停用自己"
                              : suspended
                                ? `恢复 ${row.username}`
                                : `停用 ${row.username}（下一次请求即 403）`
                          }
                          disabled={pending || isSelf}
                          onClick={() => {
                            if (confirmId !== row.id) {
                              setConfirmId(row.id);
                              return;
                            }
                            statusMutation.mutate({ id: row.id, suspend: !suspended });
                          }}
                        >
                          {statusMutation.isPending && statusMutation.variables?.id === row.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : suspended ? (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          ) : (
                            <ShieldX className="h-3.5 w-3.5" />
                          )}
                          {confirmId === row.id ? (suspended ? "确认恢复" : "确认停用") : suspended ? "恢复" : "停用"}
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-4 py-2">
          <Meta>
            GET /api/admin/admins · 停用/恢复走 users/:id/suspend|resume · 改动写审计并通知本人
          </Meta>
          <Meta>
            最后一名启用中的超管不可停用（409）· 不能停用自己 · 改密码请回「用户」页
          </Meta>
        </div>
      </Panel>
    </div>
  );
}
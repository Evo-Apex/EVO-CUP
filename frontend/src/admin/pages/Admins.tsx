import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import {
  Loader2,
  Lock,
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
import { Dialog } from "@/components/ui/dialog";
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

/* -------------------------------------------------------------------------- */
/* 权限抽屉（RolePermsDialog）接口形状与归一                                      */
/*   GET /api/admin/permissions            → { permissions:[{key,label,group}] } */
/*   GET /api/admin/roles/:key             → { role, basePermissions, permissions } */
/*   PUT /api/admin/roles/:key/permissions { permissions }（整矩阵差集保存）      */
/*   DELETE /api/admin/roles/:key/permissions（重置回默认）                      */
/* -------------------------------------------------------------------------- */

interface PermissionItem {
  key: string;
  label: string;
  group: string;
}

/** 详情回包的角色身份块：单对象（不是数组），与权限页 RoleView 同源。 */
interface RoleDetail {
  key: string;
  label: string;
  base: string;
  builtin: boolean;
  userCount: number;
  rank: number;
  overrideCount: number;
  description: string;
}

interface RoleDetailView {
  role: RoleDetail;
  /** base 的默认矩阵：「≠ 默认」标记的基准线。 */
  basePermissions: Record<string, boolean>;
  /** 默认 + 覆盖之后的当前生效矩阵。 */
  permissions: Record<string, boolean>;
}

/** 矩阵归一：只收 key → bool，非 true 一律当 false。 */
function toBoolMap(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (isRecord(value)) {
    for (const [key, allowed] of Object.entries(value)) out[key] = allowed === true;
  }
  return out;
}

/**
 * 权限目录归一：只收 {key,label,group} 条目，坏条目直接丢。
 *
 * 为什么要认两种形状：这个查询与「权限」页共享缓存键（qk.admin("permissions")），
 * 权限页先填缓存时 data 是它的 PermissionsPayload（{roles,permissions,matrix}），
 * 我们先填时才是 queryFn 自己拉的原始回包——两种都在这里折成同一份数组。
 */
function pickPermissionCatalog(raw: unknown): PermissionItem[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.permissions)
      ? raw.permissions
      : [];
  const out: PermissionItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const key = String(entry.key ?? "").trim();
    if (!key) continue;
    out.push({
      key,
      label: String(entry.label ?? "").trim(),
      group: String(entry.group ?? "").trim(),
    });
  }
  return out;
}

/**
 * 角色详情归一：原始回包与权限页缓存里已归一的视图都认
 * （两边都是 {role, basePermissions, permissions}，role 都是单对象）。
 */
function normalizeRoleDetail(raw: unknown): RoleDetailView | null {
  if (!isRecord(raw) || !isRecord(raw.role)) return null;
  const record = raw.role;
  const key = String(record.key ?? "").trim().toLowerCase();
  if (!key) return null;
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  return {
    role: {
      key,
      label: String(record.label ?? "").trim() || key,
      base: String(record.base ?? "").trim().toLowerCase(),
      builtin: record.builtin === true,
      userCount: num(record.userCount),
      rank: num(record.rank),
      overrideCount: num(record.overrideCount),
      description: String(record.description ?? "").trim(),
    },
    basePermissions: toBoolMap(raw.basePermissions),
    permissions: toBoolMap(raw.permissions),
  };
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

/* -------------------------------------------------------------------------- */
/* 角色权限抽屉：Admins 页每行的「权限」入口                                       */
/*                                                                           */
/* 角色下拉只回答「这个人是什么角色」，抽屉回答「这个角色 possess 什么」。          */
/* 观感照权限页 RoleDrawer，代码自包含在这里（两边独立演进，谁改谁的文件）：        */
/*   · 目录与权限页共享缓存键 qk.admin("permissions")——从管理员页开抽屉         */
/*     不再多打一次 /admin/permissions；                                       */
/*   · 详情与权限页同键 qk.admin("role:"+key)——矩阵里改过的格与抽屉看到         */
/*     的永远互相反映；                                                        */
/*   · 保存 PUT 整矩阵差集、重置 DELETE 回收覆盖行——与权限页同一对端点。          */
/* -------------------------------------------------------------------------- */

function RolePermsDialog({
  roleKey,
  username,
  canManage,
  open,
  onOpenChange,
}: {
  roleKey: string;
  /** 行用户名：只进标题与提示语，让人知道点的是哪一行。 */
  username: string;
  canManage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();

  // 目录查询：与权限页同键共享缓存（queryFn 只在缓存空时跑，命中时拿到的
  // 可能是权限页归一好的 payload，所以渲染端用 pickPermissionCatalog 兜两种形状）。
  const catalogQuery = useQuery({
    queryKey: qk.admin("permissions"),
    queryFn: () => api.get<unknown>("/admin/permissions"),
    // 403 重试也没用，只会让提示条晚出现几秒。
    retry: false,
    staleTime: 30_000,
  });
  const permissions = useMemo(() => pickPermissionCatalog(catalogQuery.data), [catalogQuery.data]);

  // 详情查询：与权限页的 roleDetailKey 同键（qk.admin("role:"+roleKey)）。
  const detailQuery = useQuery({
    queryKey: qk.admin(`role:${roleKey}`),
    queryFn: async () => {
      const view = normalizeRoleDetail(
        await api.get<unknown>(`/admin/roles/${encodeURIComponent(roleKey)}`),
      );
      if (!view) throw new Error("角色详情回包形状不对");
      return view;
    },
    enabled: open && roleKey !== "",
    retry: false,
  });
  const detail = detailQuery.data;

  // 草稿：首载时用服务端生效矩阵初始化；之后的后台重取不冲掉勾到一半的手。
  // 关闭抽屉清回 null，下次打开重新初始化（照权限页 RoleDrawer 的模式）。
  const [draft, setDraft] = useState<Record<string, boolean> | null>(null);
  useEffect(() => {
    if (!open) {
      setDraft(null);
      return;
    }
    if (detail) {
      setDraft((prev) => (prev === null ? { ...detail.permissions } : prev));
    }
  }, [open, detail]);

  // 重置是两段确认：第一个点把按钮换成「确认重置？」，第二个点才发 DELETE。
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    if (!open) setConfirmReset(false);
  }, [open]);

  /**
   * 超管列锁定：admin 角色永远拥有一切能力，勾得动它等于给自己留一个
   * 「把超管也锁在后台外面」的按钮——前端禁用，服务端也不接受对 admin 的改写。
   */
  const locked = roleKey === "admin";
  /** 只读：超管锁定或没有 permissions.manage（后者仍可打开看，看也是权利）。 */
  const readonly = locked || !canManage;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.admin("permissions") });
    void queryClient.invalidateQueries({ queryKey: qk.admin(`role:${roleKey}`) });
    // 与页面级 invalidateAll 同的两对键：名单行的角色徽章与用户页计数也要跟着更新。
    void queryClient.invalidateQueries({ queryKey: ["admin", "admins"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
  };

  const saveMutation = useMutation({
    mutationFn: (next: Record<string, boolean>) =>
      api.put<unknown>(`/admin/roles/${encodeURIComponent(roleKey)}/permissions`, {
        permissions: next,
      }),
    onSuccess: () => {
      toast.success("角色权限已保存", {
        description: `已按默认矩阵差集落库：${username} 的角色 ${roleKey} 覆盖已更新。`,
      });
      invalidate();
    },
    onError: (error) => toast.error((error as Error).message || "保存失败"),
  });

  const resetMutation = useMutation({
    mutationFn: () => api.del<unknown>(`/admin/roles/${encodeURIComponent(roleKey)}/permissions`),
    onSuccess: () => {
      toast.success("已重置为默认矩阵", { description: "全部覆盖行已回收，回到基础角色的默认能力。" });
      invalidate();
    },
    onError: (error) => toast.error((error as Error).message || "重置失败"),
  });

  /** 与默认基准不同的格子数（草稿 vs base 默认矩阵）。 */
  const changedVsDefault =
    detail && draft
      ? permissions.filter(
          (item) => (draft[item.key] ?? false) !== (detail.basePermissions[item.key] ?? false),
        ).length
      : 0;
  /** 本次草稿相对服务端生效矩阵的改动数。 */
  const dirtyCells =
    detail && draft
      ? permissions.filter(
          (item) => (draft[item.key] ?? false) !== (detail.permissions[item.key] ?? false),
        ).length
      : 0;
  const dirty = dirtyCells > 0;
  const busy = saveMutation.isPending || resetMutation.isPending;

  /** 分组：后端目录顺序，不重排（与权限页同口径）。 */
  const groups = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const item of permissions) {
      const group = item.group || "其它";
      const items = map.get(group);
      if (items) items.push(item);
      else map.set(group, [item]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [permissions]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`权限 · ${detail?.role.label ?? roleKey}`}
      description={`${username} 的角色 ${roleKey} possess 的能力。勾的是最终生效值；「≠ 默认」标出与基础角色默认矩阵不同的格子。保存按差集落库，重置一键回默认。`}
      className="max-w-2xl"
      footer={
        <>
          <Button
            variant="ghost"
            type="button"
            disabled={!dirty || busy || readonly}
            onClick={() => {
              if (detail) setDraft({ ...detail.permissions });
            }}
          >
            放弃改动
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy || !detail || readonly}
            title="清掉这个角色全部覆盖行，回到基础角色的默认矩阵"
            onClick={() => {
              if (!confirmReset) {
                setConfirmReset(true);
                return;
              }
              setConfirmReset(false);
              resetMutation.mutate();
            }}
          >
            {resetMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {confirmReset ? "确认重置？" : "重置为默认"}
          </Button>
          <Button
            type="button"
            disabled={!dirty || busy || readonly}
            onClick={() => {
              if (draft) saveMutation.mutate(draft);
            }}
          >
            {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {dirty && !saveMutation.isPending ? `保存（${dirtyCells} 格改动）` : "保存"}
          </Button>
        </>
      }
    >
      {catalogQuery.isLoading || detailQuery.isLoading ? (
        <SkeletonRows rows={8} />
      ) : catalogQuery.isError || detailQuery.isError || !detail || !draft ? (
        <ErrorBlock
          title="角色权限加载失败"
          message={
            (catalogQuery.error as Error)?.message ||
            (detailQuery.error as Error)?.message ||
            "回包形状不对"
          }
          onRetry={() => {
            void catalogQuery.refetch();
            void detailQuery.refetch();
          }}
        />
      ) : (
        <div className="space-y-4">
          {/* 角色身份行：key/内置徽章、等级、继承、人数、覆盖数——抽屉里不用翻回角色表 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-line bg-void/30 px-3 py-2 text-[12px] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-mono text-[13px] text-ink">{detail.role.key}</span>
              <Badge tone={detail.role.builtin ? "muted" : "flare"}>
                {detail.role.builtin ? "内置" : "自建"}
              </Badge>
            </span>
            <span className="font-mono">
              等级 <span className="text-ink">{detail.role.rank || "——"}</span>
            </span>
            <span className="font-mono">
              继承 <span className="text-ink">{detail.role.base || "——"}</span>
            </span>
            <span className="font-mono">
              用户 <span className="text-ink">{detail.role.userCount}</span>
            </span>
            <span className="font-mono">
              覆盖 <span className="text-ink">{detail.role.overrideCount}</span> 格
            </span>
            <span className="ml-auto font-mono text-muted/80">
              与默认不同 <span className="text-ember">{changedVsDefault}</span> / {permissions.length} 格
            </span>
          </div>

          {/* 只读提示：超管锁定优先（它天生全能力）；没 permissions.manage 次之（仍可查看） */}
          {locked ? (
            <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[12px] text-warning">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>超管列只读：它永远拥有一切能力。勾得动它等于给自己留一个「把超管也锁在后台外面」的按钮。</span>
            </p>
          ) : !canManage ? (
            <p className="flex items-start gap-2 border border-line bg-void/30 px-3.5 py-2.5 text-[12px] text-muted">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>你没有 permissions.manage，只能看：保存 / 重置已禁用，服务端 403 是最终裁判。</span>
            </p>
          ) : null}

          {detail.role.description ? (
            <p className="text-[12px] leading-relaxed text-muted">{detail.role.description}</p>
          ) : null}

          {/* 权限清单：逐格勾选 + 「≠ 默认」标记（与权限页 RoleDrawer 同观感） */}
          <div className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
            {groups.map((group) => (
              <div key={group.name}>
                <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ember/80">
                  {group.name}
                </div>
                <div className="mt-1 grid gap-1 sm:grid-cols-2">
                  {group.items.map((item) => {
                    const checked = draft[item.key] === true;
                    const offDefault = checked !== (detail.basePermissions[item.key] ?? false);
                    return (
                      <label
                        key={item.key}
                        className={cn(
                          "flex cursor-pointer items-start gap-1.5 border px-2 py-1 transition-colors",
                          checked
                            ? "border-ember/40 bg-ember/[0.06]"
                            : offDefault
                              ? "border-warning/40 bg-warning/[0.05]"
                              : "border-line bg-panel-2/30",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setDraft((prev) => (prev ? { ...prev, [item.key]: !prev[item.key] } : prev))
                          }
                          disabled={busy || readonly}
                          className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className="block truncate text-[12px] text-ink">
                              {item.label || item.key}
                            </span>
                            {offDefault ? (
                              <span
                                className="shrink-0 font-mono text-[9px] uppercase tracking-[0.12em] text-warning"
                                title="与基础角色默认矩阵不同"
                              >
                                ≠默认
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate font-mono text-[10px] tracking-[0.08em] text-muted/80">
                            {item.key}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}

export default function Admins() {
  const me = useAuthStore((s) => s.user);
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  // 停用/恢复的两段确认：第一个点把该行按钮换成「确认」，第二个点才发请求。
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // 权限抽屉目标：非 null 时打开；roleKey 取行的角色（不是用户 id——权限挂在角色上）。
  const [permsTarget, setPermsTarget] = useState<{ roleKey: string; username: string } | null>(null);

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

  /**
   * canManage 闸门：GET /me/permissions，取法与 Settings 页同款（同缓存键）。
   *
   * 为什么「乐观当 true」：本页已在后台闸内，服务端 403 是最终裁判——查询
   * 出错或还没回时若按 false 处理，有权限的人会看到几秒（端点没挂时是永远）
   * 灰按钮；拿到结论后再禁也不迟。me.role 是 admin 则直接 true：超管永远
   * 拥有一切能力，不必等查询。
   */
  const mePermsQuery = useQuery({
    queryKey: qk.admin("me-permissions"),
    queryFn: async () => {
      const payload = await api.get<unknown>("/me/permissions");
      return isRecord(payload) && Array.isArray(payload.permissions)
        ? payload.permissions.filter((key): key is string => typeof key === "string")
        : [];
    },
    retry: false,
    staleTime: 60_000,
  });
  const canManagePerms =
    mySuper || mePermsQuery.isError || mePermsQuery.data === undefined
      ? true
      : mePermsQuery.data.includes("permissions.manage");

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
        description="AdminAccess 口径的全部账号：内置 admin / maintainer 加 base 指向它们的自建角色。停用即踢出——下一次请求就 403。每行的『权限』直接改这个角色 possess 的能力。"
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
          <TableWrap minWidth="min-w-[1160px]">
            <THead>
              <TH className="w-[18%]">用户</TH>
              <TH className="w-[16%]">邮箱</TH>
              <TH className="w-[12rem]">角色</TH>
              <TH className="w-[6rem]">状态</TH>
              <TH className="w-[10rem]">最近登录</TH>
              <TH className="w-[9.5rem] max-[1365px]:hidden">创建时间</TH>
              <TH className="w-[18.5rem] text-right">操作</TH>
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
                        {/* 权限抽屉：Select 只改「这个人是什么角色」，这里改「这个角色 possess 什么」。
                            不受 pending / isSelf 限制：看别人的权限不需要等级闸门，服务端 403 兜底。 */}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 gap-1 px-2 text-[12px] text-muted hover:text-ember"
                          title={`查看 / 修改 ${row.username} 的角色 ${row.role} 的权限`}
                          onClick={() => setPermsTarget({ roleKey: row.role, username: row.username })}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          权限
                        </Button>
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

      {/* 权限抽屉：常挂载、按 permsTarget 开关——关闭时 roleKey 为空串，
          detailQuery 的 enabled 挡住请求，草稿在 onOpenChange(false) 时清空。 */}
      <RolePermsDialog
        roleKey={permsTarget?.roleKey ?? ""}
        username={permsTarget?.username ?? ""}
        canManage={canManagePerms}
        open={permsTarget !== null}
        onOpenChange={(next) => {
          if (!next) setPermsTarget(null);
        }}
      />
    </div>
  );
}
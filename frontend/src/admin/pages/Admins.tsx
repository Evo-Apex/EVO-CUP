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
/*   GET/PUT/DELETE /api/admin/users/:id/permissions（个人覆盖，差集对角色列）   */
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
  /** 管理员页开放态：null/undefined = 无覆盖行（默认开放），false = 显式关闭。 */
  pageAdmins?: boolean | null;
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
      pageAdmins: typeof entry.pageAdmins === "boolean" ? entry.pageAdmins : null,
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
/* 权限抽屉（UserPermsDialog）接口形状与归一                                       */
/*   GET    /api/admin/permissions           → { permissions:[{key,label,group}] } */
/*   GET    /api/admin/users/:id/permissions → { user, rolePermissions, overrides, */
/*                                              effective, locked, overrideCount } */
/*   PUT    /api/admin/users/:id/permissions { permissions }（差集对角色生效列）   */
/*   DELETE /api/admin/users/:id/permissions （个人覆盖清零）                     */
/* -------------------------------------------------------------------------- */

interface PermissionItem {
  key: string;
  label: string;
  group: string;
}

/** 个人权限详情回包：这个人个人 possess 什么（差集基准是角色生效列）。 */
interface UserPermsView {
  user: { id: string; username: string; role: string; roleLabel: string; rank: number };
  /** 角色生效列：目标用户当前 role possess 的能力——个人覆盖的差集基准。 */
  rolePermissions: Record<string, boolean>;
  /** 个人覆盖行（稀疏）：只回「有覆盖行的键」。 */
  overrides: Record<string, boolean>;
  /** 最终生效矩阵：角色生效列叠上个人覆盖。 */
  effective: Record<string, boolean>;
  /** 目标恰为 admin（超管列只读）：overrides 恒空、effective 全 true。 */
  locked: boolean;
  overrideCount: number;
  /** 页面级开关（page.* 键，默认开放）：谁能打开哪个后台页面。 */
  pages: { key: string; label: string; path: string; allowed: boolean }[];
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
 * 个人权限详情归一：user 块缺 id 直接当坏回包（调用方抛「回包形状不对」），
 * 三张矩阵经 toBoolMap 折叠——非 true 一律 false，缺矩阵当空表。
 */
function normalizeUserPerms(raw: unknown): UserPermsView | null {
  if (!isRecord(raw) || !isRecord(raw.user)) return null;
  const record = raw.user;
  const id = String(record.id ?? "");
  if (!id) return null;
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  // 页面开关块：坏条目直接丢；老后端没这个字段时给空数组（不画页面块）。
  const pages = (Array.isArray(raw.pages) ? raw.pages : []).flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const key = String(entry.key ?? "").trim();
    if (!key) return [];
    return [
      {
        key,
        label: String(entry.label ?? "").trim(),
        path: String(entry.path ?? "").trim(),
        allowed: entry.allowed === true,
      },
    ];
  });
  return {
    user: {
      id,
      username: String(record.username ?? ""),
      role: String(record.role ?? "").trim().toLowerCase(),
      roleLabel: String(record.roleLabel ?? "").trim(),
      rank: num(record.rank),
    },
    rolePermissions: toBoolMap(raw.rolePermissions),
    overrides: toBoolMap(raw.overrides),
    effective: toBoolMap(raw.effective),
    locked: raw.locked === true,
    overrideCount: num(raw.overrideCount),
    pages,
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
/* 个人权限抽屉：Admins 页每行的「权限」入口                                       */
/*                                                                           */
/* 角色下拉只回答「这个人是什么角色」，抽屉回答「这个人 possess 什么」：超管给      */
/* 某个维护员个人开/关几格，不动他的角色。观感照权限页 RoleDrawer，代码自包含在    */
/* 这里（两边独立演进，谁改谁的文件）：                                           */
/*   · 目录与权限页共享缓存键 qk.admin("permissions")——从管理员页开抽屉          */
/*     不再多打一次 /admin/permissions；                                       */
/*   · 详情独占 qk.admin("user-perms:"+id)——个人覆盖挂在人身上，与角色无关；     */
/*   · 保存 PUT 全量草稿、重置 DELETE 清覆盖行——差集由服务端对角色生效列算，      */
/*     目录外键忽略、幂等；                                                    */
/*   · canManage 只剩一档：行内入口已按 permissions.manage 过滤，抽屉内不再有     */
/*     只读档（服务端 403 是最终裁判），只留超管列只读的提示条。                  */
/* -------------------------------------------------------------------------- */

function UserPermsDialog({
  user,
  open,
  onOpenChange,
}: {
  /** 行快照：id 拿去查个人覆盖详情，其余只进标题与身份行；关闭时可为 null。 */
  user: { id: string; username: string; role: string; roleLabel: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const userId = user?.id ?? "";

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

  // 详情查询：个人覆盖挂在人身上——键带用户 id，与角色页的 role:"+key" 各走各的。
  const detailQuery = useQuery({
    queryKey: qk.admin(`user-perms:${userId}`),
    queryFn: async () => {
      const view = normalizeUserPerms(
        await api.get<unknown>(`/admin/users/${encodeURIComponent(userId)}/permissions`),
      );
      if (!view) throw new Error("个人权限回包形状不对");
      return view;
    },
    enabled: open && userId !== "",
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
      setDraft((prev) => (prev === null ? { ...detail.effective } : prev));
    }
  }, [open, detail]);

  // 重置是两段确认：第一个点把按钮换成「确认重置？」，第二个点才发 DELETE。
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    if (!open) setConfirmReset(false);
  }, [open]);

  /**
   * 超管列锁定：目标恰为 admin 时它永远拥有一切能力——勾得动它等于给自己留
   * 一个「把超管也锁在后台外面」的按钮。以服务端 locked 为准（行快照的 role
   * 只够兜底标题），锁定时前端禁用，服务端对 PUT/DELETE 回 409「超管列只读」。
   */
  const locked = detail?.locked ?? false;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.admin(`user-perms:${userId}`) });
    // 名单与用户页的两对键跟着刷新；个人覆盖会改「这个人」的 /me/permissions——
    // 那是他自己会话的事，本页只失效名单与详情，不打他的缓存。
    void queryClient.invalidateQueries({ queryKey: ["admin", "admins"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
  };

  const saveMutation = useMutation({
    mutationFn: async (next: Record<string, boolean>) => {
      // 全量草稿上送：服务端拿它对角色生效列做差集——目标==角色列的键删覆盖行、
      // ≠ 的 upsert true/false，目录外键忽略、幂等，前端不用自己算差集。
      const raw = await api.put<unknown>(`/admin/users/${encodeURIComponent(userId)}/permissions`, {
        permissions: next,
      });
      return normalizeUserPerms(raw);
    },
    onSuccess: (view) => {
      toast.success("个人权限已保存", {
        description: `差集已对角色生效列落库：${user?.username ?? ""} 现有 ${view?.overrideCount ?? 0} 格个人覆盖。`,
      });
      invalidate();
    },
    onError: (error) => toast.error((error as Error).message || "保存失败"),
  });

  const resetMutation = useMutation({
    mutationFn: async () =>
      normalizeUserPerms(
        await api.del<unknown>(`/admin/users/${encodeURIComponent(userId)}/permissions`),
      ),
    onSuccess: (view) => {
      toast.success("已重置为个人覆盖", {
        description: `全部个人覆盖行已回收：${user?.username ?? ""} 的个人覆盖 ${view?.overrideCount ?? 0} 格，回到角色生效列。`,
      });
      invalidate();
    },
    onError: (error) => toast.error((error as Error).message || "重置失败"),
  });

  /** 本次草稿相对服务端生效矩阵的改动数（权限格 + 页面开关一起数）。 */
  const dirtyCells =
    detail && draft
      ? permissions.filter(
          (item) => (draft[item.key] ?? false) !== (detail.effective[item.key] ?? false),
        ).length +
        detail.pages.filter(
          (page) => (draft[page.key] ?? false) !== (detail.effective[page.key] ?? false),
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
      title={`个人权限 · ${user?.username ?? ""}`}
      description={`${user?.username ?? ""} 个人 possess 的能力。勾的是最终生效值；「个人」标出覆盖行与角色生效列不同的格子。保存全量上送、服务端对角色生效列取差集；重置一键回收全部覆盖行。`}
      className="max-w-2xl"
      footer={
        <>
          <Button
            variant="ghost"
            type="button"
            disabled={!dirty || busy || locked}
            onClick={() => {
              if (detail) setDraft({ ...detail.effective });
            }}
          >
            放弃改动
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy || !detail || locked}
            title="清掉这个人全部个人覆盖行，回到角色生效列"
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
            {confirmReset ? "确认重置？" : "重置为个人覆盖"}
          </Button>
          <Button
            type="button"
            disabled={!dirty || busy || locked}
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
          title="个人权限加载失败"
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
          {/* 身份行：用户名、角色徽章、等级分、个人覆盖格数——抽屉里不用翻回名单 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-line bg-void/30 px-3 py-2 text-[12px] text-muted">
            <span className="font-medium text-ink">{user?.username}</span>
            <Badge tone={detail.user.role === "admin" ? "ion" : "flare"}>
              {user?.roleLabel || detail.user.roleLabel || detail.user.role || "未知角色"}
            </Badge>
            <span className="font-mono">
              L<span className="text-ink">{detail.user.rank}</span>
            </span>
            <span className="font-mono">
              个人覆盖 <span className="text-ink">{detail.overrideCount}</span> 格
            </span>
            <span className="ml-auto font-mono text-muted/80">
              与生效不同 <span className="text-ember">{dirtyCells}</span> / {permissions.length + detail.pages.length} 格
            </span>
          </div>

          {/* 超管列锁定提示：admin 角色天生全能力，覆盖无从谈起。
              canManage 已收进行内入口的过滤，抽屉内不再有「只能看」档。 */}
          {locked ? (
            <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[12px] text-warning">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>超管列只读：它永远拥有一切能力。勾得动它等于给自己留一个「把超管也锁在后台外面」的按钮。</span>
            </p>
          ) : null}

          {/* 页面开放：page.* 键与权限格同表同差集，独立成块——超管逐人开关
              「谁能打开这个后台页面」。关掉后三层生效：导航隐藏、gate 弹回、
              名单接口 403（RequirePageAccess）。默认开放，个人覆盖才关。 */}
          {detail.pages.length > 0 ? (
            <div>
              <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ember/80">
                页面开放
              </div>
              <div className="mt-1 grid gap-1 sm:grid-cols-2">
                {detail.pages.map((page) => {
                  const checked = draft[page.key] === true;
                  // 「个人」标：有覆盖行就算（页面键没有角色基线可言，
                  // 有行 = 被单独开关过）。
                  const isPersonal = page.key in detail.overrides;
                  return (
                    <label
                      key={page.key}
                      className={cn(
                        "flex cursor-pointer items-start gap-1.5 border px-2 py-1 transition-colors",
                        checked
                          ? "border-ember/40 bg-ember/[0.06]"
                          : isPersonal
                            ? "border-warning/40 bg-warning/[0.05]"
                            : "border-line bg-panel-2/30",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraft((prev) => (prev ? { ...prev, [page.key]: !prev[page.key] } : prev))
                        }
                        disabled={busy || locked}
                        className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1">
                          <span className="block truncate text-[12px] text-ink">
                            {page.label || page.key}
                          </span>
                          {isPersonal ? (
                            <Badge
                              tone="ion"
                              className="shrink-0 px-1 py-0 text-[9px] tracking-[0.12em]"
                              title="有个人覆盖行（这个页面被单独开关过）"
                            >
                              个人
                            </Badge>
                          ) : null}
                        </span>
                        <span className="block truncate font-mono text-[10px] tracking-[0.08em] text-muted/80">
                          {page.path}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* 权限清单：逐格勾选 + 「个人」小标（覆盖行存在且与角色生效列不同） */}
          <div className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
            {groups.map((group) => (
              <div key={group.name}>
                <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ember/80">
                  {group.name}
                </div>
                <div className="mt-1 grid gap-1 sm:grid-cols-2">
                  {group.items.map((item) => {
                    const checked = draft[item.key] === true;
                    // 「个人」标：overrides 是稀疏回包——键得有覆盖行（in 判定），
                    // 且值与角色生效列不同，才说明这格真是被这个人个人改出来的。
                    const isPersonal =
                      item.key in detail.overrides &&
                      (detail.overrides[item.key] ?? false) !== (detail.rolePermissions[item.key] ?? false);
                    return (
                      <label
                        key={item.key}
                        className={cn(
                          "flex cursor-pointer items-start gap-1.5 border px-2 py-1 transition-colors",
                          checked
                            ? "border-ember/40 bg-ember/[0.06]"
                            : isPersonal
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
                          disabled={busy || locked}
                          className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className="block truncate text-[12px] text-ink">
                              {item.label || item.key}
                            </span>
                            {isPersonal ? (
                              <Badge
                                tone="ion"
                                className="shrink-0 px-1 py-0 text-[9px] tracking-[0.12em]"
                                title="有个人覆盖行，且与角色生效列不同"
                              >
                                个人
                              </Badge>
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
  // 权限抽屉目标：非 null 时打开；存行快照（id 查个人覆盖详情，其余进标题/身份行）。
  const [permsTarget, setPermsTarget] =
    useState<{ id: string; username: string; role: string; roleLabel: string } | null>(null);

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
   * 为什么是严格档（不再乐观放行）：行内「权限」按钮的入口过滤只剩这一档——
   * 维护员能打开只读抽屉看别人的权限信息是设计漏洞，「看也是权利」档砍掉。
   * 查询失败 / 在途一律 false 不渲染按钮，data 里明确有 permissions.manage
   * 才渲染；真放进来了，服务端 403 是最终裁判。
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
  const canManagePerms = mePermsQuery.data?.includes("permissions.manage") === true;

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

  // 页面开关（page.admins）：名单行的明面开关。稀疏差集——只送页面键，
  // 其余键「这次没动」，角色矩阵与个人权限格子都不被波及。
  const pageMutation = useMutation({
    mutationFn: async ({ id, allowed }: { id: string; allowed: boolean }) => {
      await api.put<unknown>(`/admin/users/${encodeURIComponent(id)}/permissions`, {
        permissions: { "page.admins": allowed },
      });
      return { id, allowed };
    },
    onSuccess: ({ id, allowed }) => {
      const row = rows.find((item) => item.id === id);
      toast.success(allowed ? "管理员页已开放" : "管理员页已关闭", {
        description: allowed
          ? `${row?.username ?? ""} 可以打开 /admin/admins 了。`
          : `${row?.username ?? ""} 打开 /admin/admins 会收到 403「管理员页未开放」。`,
      });
      invalidateAll();
    },
    onError: (error) => toast.error((error as Error).message || "页面开关保存失败"),
  });

  const pending = statusMutation.isPending || roleMutation.isPending || pageMutation.isPending;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / admins"
        title="管理员"
        description="AdminAccess 口径的全部账号：内置 admin / maintainer 加 base 指向它们的自建角色。停用即踢出——下一次请求就 403。「页面」列按人开关 admin/admins 准入；角色级页面开放在权限页抽屉，行内『权限』开个人格子。"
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
          <TableWrap minWidth="min-w-[1240px]">
            <THead>
              <TH className="w-[17%]">用户</TH>
              <TH className="w-[15%]">邮箱</TH>
              <TH className="w-[12rem]">角色</TH>
              {canManagePerms ? <TH className="w-[7.5rem]">页面</TH> : null}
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
                    {/* 页面开关：admin/admins 的准入就在这一下。超管行恒开（页面键
                        对超管列只读）；其余一行覆盖 false 即关，null = 默认开放。 */}
                    {canManagePerms ? (
                      <TD>
                        {(() => {
                          const isSuper = isSuperAdmin(row.role);
                          const open = row.pageAdmins !== false;
                          const busyThis = pageMutation.isPending && pageMutation.variables?.id === row.id;
                          return (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={open}
                              aria-label={`${row.username} 的管理员页开关`}
                              disabled={isSuper || pageMutation.isPending}
                              title={
                                isSuper
                                  ? "超管恒开放（页面键对超管列只读）"
                                  : open
                                    ? `关闭 ${row.username} 的管理员页`
                                    : `开放 ${row.username} 的管理员页`
                              }
                              onClick={() => pageMutation.mutate({ id: row.id, allowed: !open })}
                              className={cn(
                                "inline-flex items-center gap-1.5",
                                (isSuper || pageMutation.isPending) && "cursor-not-allowed opacity-60",
                              )}
                            >
                              <span
                                className={cn(
                                  "inline-flex h-5 w-9 items-center rounded-full border px-0.5 transition-colors",
                                  open ? "border-ion/50 bg-ion/20" : "border-warning/40 bg-warning/10",
                                )}
                              >
                                <span
                                  className={cn(
                                    "h-3.5 w-3.5 rounded-full transition-transform",
                                    open ? "translate-x-4 bg-ion" : "translate-x-0 bg-warning",
                                  )}
                                />
                              </span>
                              <span
                                className={cn(
                                  "font-mono text-[10px] uppercase tracking-[0.12em]",
                                  open ? "text-muted" : "text-warning",
                                )}
                              >
                                {busyThis ? "…" : isSuper ? "恒开" : open ? "开放" : "关闭"}
                              </span>
                            </button>
                          );
                        })()}
                      </TD>
                    ) : null}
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
                        {/* 个人权限抽屉：Select 只改「这个人是什么角色」，这里改「这个人 possess 什么」。
                            仅 permissions.manage 持有者渲染：能打开只读抽屉看权限信息=设计漏洞，
                            在途/查询失败一律不渲染（没有乐观放行）。 */}
                        {canManagePerms ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 gap-1 px-2 text-[12px] text-muted hover:text-ember"
                            title={`开闭 ${row.username} 的个人权限（差集对角色生效列）`}
                            onClick={() =>
                              setPermsTarget({
                                id: row.id,
                                username: row.username,
                                role: row.role,
                                roleLabel: row.roleLabel,
                              })
                            }
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            权限
                          </Button>
                        ) : null}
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
            GET /api/admin/admins · 停用/恢复走 users/:id/suspend|resume · 个人权限 GET/PUT/DELETE /api/admin/users/:id/permissions · 差集对角色生效列
          </Meta>
          <Meta>
            最后一名启用中的超管不可停用（409）· 不能停用自己 · 改密码请回「用户」页
          </Meta>
        </div>
      </Panel>

      {/* 个人权限抽屉：常挂载、按 permsTarget 开关——关闭时 user 为 null，
          detailQuery 的 enabled 挡住请求，草稿在 onOpenChange(false) 时清空。 */}
      <UserPermsDialog
        user={permsTarget}
        open={permsTarget !== null}
        onOpenChange={(next) => {
          if (!next) setPermsTarget(null);
        }}
      />
    </div>
  );
}
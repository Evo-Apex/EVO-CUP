import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  ImageOff,
  KeyRound,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Trash2,
  TriangleAlert,
  UserPlus,
  UsersRound,
  X,
  ZoomIn,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Pager } from "@/admin/components/Pager";
import type {
  BulkDeleteResult,
  RankTier,
  TeamView,
  VerifyStatus,
} from "@/lib/types";
import { useAuthStore } from "@/store/auth";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";
import {
  ADMIN_ROLES,
  ROLE_HINTS,
  ROLE_LABELS,
  ROLE_TONES,
  isSuperAdmin,
  normalizeRole,
  type AdminRole,
} from "../components/roles";
import { VERIFY_FILTERS, VerifyBadge, verifyStatusOf } from "../components/verifyStatus";
import { AdminOverstatForm, OverstatClaimInfo, OverstatClaimsPanel, useOverstatClaims } from "@/admin/components/OverstatClaims";
import { refreshElo } from "@/admin/components/elo/shared";


/**
 * 后台用户行：后端 /admin/users 回包字段。
 * teamName / teamTag 是可选增强字段，缺省时用 /admin/teams 现算的战队列兜底。
 * rankTierLabel 由后端给出中文名，前端只在它缺失时用本地字典兜底。
 */
export interface AdminUserRow {
  id: string;
  username: string;
  email: string;
  role: string;
  eaId: string;
  rankTier: RankTier | "";
  rankTierLabel?: string;
  /** 最高段位（勋章墙口径）：dossier 弹窗展示；空 = 老用户没补填。 */
  bestRankTier?: string;
  bestRankTierLabel?: string;
  preferredRoles?: string[] | null;
  avatarUrl?: string;
  bio?: string;
  createdAt: string;
  teamName?: string;
  teamTag?: string;
  /** v33 · C9：账号状态三件套（后端 AdminUserView 直出）。 */
  rank?: number;
  lastLoginAt?: string | null;
  status?: string;
  suspendedAt?: string | null;
}

/**
 * 角色选项：内置五个 + /admin/roles 里自建的（主播 / 合作方等）。
 *
 * 为什么用户页也要读角色表：权限页负责新建角色，但「把人放进这个角色」只能在这里；
 * 下拉写死五级的话，自建角色永远没有人，权限页建出来的列也就永远空着。
 */
interface RoleOption {
  key: string;
  label: string;
  builtin: boolean;
}

function isBuiltinRoleKey(key: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(key);
}

/** 角色中文名：内置走本地字典，自建没名字就退回 key（别把人家标成「玩家」）。 */
function roleOptionLabel(key: string, label?: string): string {
  const text = (label ?? "").trim();
  if (text) return text;
  return isBuiltinRoleKey(key) ? ROLE_LABELS[key as AdminRole] : key;
}

/** 角色说明：内置有固定职责，自建角色的职责写在权限矩阵里。 */
function roleOptionHint(key: string): string {
  const value = key.trim().toLowerCase();
  return isBuiltinRoleKey(value)
    ? ROLE_HINTS[value as AdminRole]
    : "自建角色：能做什么由权限矩阵决定";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 角色表归一：兼容数组 / {items} / 纯字符串 / {value,label} 四种形状。 */
function normalizeRoleOptions(raw: unknown): RoleOption[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.items)
      ? raw.items
      : [];
  const out: RoleOption[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const record = isRecord(entry) ? entry : null;
    const key = String(record?.key ?? record?.value ?? (typeof entry === "string" ? entry : ""))
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: roleOptionLabel(key, typeof record?.label === "string" ? record.label : ""),
      builtin: typeof record?.builtin === "boolean" ? record.builtin : isBuiltinRoleKey(key),
    });
  }
  return out;
}

/** 角色下拉：角色表优先，读不到 / 缺内置值时用本地五角色补齐。 */
function useRoleOptions(): RoleOption[] {
  const rolesQuery = useQuery({
    // 与「权限」页的角色表分开缓存：那一页要完整的 base / 说明 / 用户数，
    // 这里只要 key / label；同一把键下两套形状会互相把对方的字段读没。
    queryKey: qk.admin("roles", "options"),
    queryFn: async () => normalizeRoleOptions(await api.get<unknown>("/admin/roles")),
    // 旧后端没有这个接口：404 / 403 重试也没用，直接退到本地五角色。
    retry: false,
    staleTime: 60_000,
  });

  return useMemo(() => {
    const out = [...(rolesQuery.data ?? [])];
    const seen = new Set(out.map((option) => option.key));
    for (const key of ADMIN_ROLES) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, label: ROLE_LABELS[key], builtin: true });
    }
    return out;
  }, [rolesQuery.data]);
}

function RoleBadge({ role }: { role: unknown }) {
  const raw = String(role ?? "").trim().toLowerCase();
  if (isBuiltinRoleKey(raw)) {
    const builtin = normalizeRole(raw);
    return (
      <Badge tone={ROLE_TONES[builtin]} title={ROLE_HINTS[builtin]}>
        {ROLE_LABELS[builtin]}
      </Badge>
    );
  }
  // 自建角色显示 key 本身：落到「玩家」会让人误以为可以把人家改回内置角色
  return (
    <Badge tone="flare" title="自建角色：能做什么由权限矩阵决定">
      {raw || "未知角色"}
    </Badge>
  );
}

/* -------------------------------------------------------------------------- */
/* 改密码的能力闸门                                                            */
/*   · users.password —— 只有拿到这个键才能替别人重置密码                          */
/*   前端只负责禁用，真正的拒绝仍在服务端（403）；先挡住是为了别让人填完两遍才失败。    */
/* -------------------------------------------------------------------------- */

const PASSWORD_PERMISSION = "users.password";

/**
 * 角色等级分：与后端 builtinRoleRanks 同一张表，只用于前端灰按钮。
 * 最终判定在服务端 AuthorizeTargetRank（/me/permissions 回的 rank 同源）。
 */
const ROLE_RANKS: Record<string, number> = {
  admin: 50,
  maintainer: 40,
  organizer: 30,
  captain: 20,
  player: 10,
};

interface MyPermissionsPayload {
  permissions?: unknown;
  /** 操作者自己的等级分（与 AuthorizeTargetRank 同源表）。 */
  rank?: number;
}

interface PermissionCatalogPayload {
  matrix?: Record<string, Record<string, boolean>>;
}

/**
 * 当前账号的能力键：GET /api/me/permissions 为准，读不到才退到矩阵。
 *
 * 与「数据备份」页用同一把缓存键（qk.admin("me-permissions")）：同一份能力清单
 * 在后台各页之间复用，不会因为多开一个后台页就多发一次请求。
 */
function usePermissionKeys(): { loading: boolean; failed: boolean; has: (key: string) => boolean; rank: number } {
  const user = useAuthStore((s) => s.user);
  const role = String(user?.role ?? "").trim().toLowerCase();

  const meQuery = useQuery({
    queryKey: qk.admin("me-permissions"),
    queryFn: async () => {
      const payload = await api.get<MyPermissionsPayload>("/me/permissions");
      const keys = Array.isArray(payload?.permissions)
        ? payload.permissions.filter((key): key is string => typeof key === "string")
        : [];
      return { keys, rank: typeof payload?.rank === "number" ? payload.rank : 0 };
    },
    retry: false,
    staleTime: 60_000,
  });

  const catalogQuery = useQuery({
    queryKey: qk.admin("permissions", "gate"),
    queryFn: () => api.get<PermissionCatalogPayload>("/admin/permissions"),
    enabled: meQuery.isError,
    retry: false,
    staleTime: 60_000,
  });

  const me = meQuery.data?.keys ?? null;
  const column = catalogQuery.data?.matrix?.[role] ?? {};

  return {
    loading: meQuery.isLoading || (meQuery.isError && catalogQuery.isLoading),
    failed: meQuery.isError && catalogQuery.isError,
    // 拿不到结论时一律 false：宁可先禁用，也不要让没权限的人白填两遍密码。
    has: (key: string) => (me !== null ? me.includes(key) : column[key] === true),
    rank: meQuery.data?.rank ?? 0,
  };
}

/* -------------------------------------------------------------------------- */
/* 编辑用户                                                                    */
/* -------------------------------------------------------------------------- */

const editUserSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_]{3,20}$/, "用户名需为 3-20 位字母 / 数字 / 下划线"),
  email: z
    .string()
    .trim()
    .min(3, "请填写邮箱")
    .max(160, "邮箱最多 160 个字符")
    .refine((value) => value.includes("@"), "请输入有效邮箱"),
  eaId: z.string().trim().max(64, "EA ID 最多 64 个字符"),
  // 角色不再写死五级：权限页能自建角色，这里必须能保留 / 选中它们。
  // 只读时（维护员 / 本人）Select 是 disabled，RHF 会把它从提交值里摘掉，
  // 所以这里必须可选，另在提交时按原值兜底。
  role: z.string().trim().max(32, "角色标识过长").optional(),
});

type EditUserValues = z.infer<typeof editUserSchema>;

function buildUserDefaults(user: AdminUserRow | null): EditUserValues {
  return {
    username: user?.username ?? "",
    email: user?.email ?? "",
    eaId: user?.eaId ?? "",
    // 角色保留原值：自建角色不在本地字典里，落到 player 会在保存时把人悄悄降级。
    role: String(user?.role ?? "").trim().toLowerCase() || "player",
  };
}

function EditUserDialog({
  user,
  open,
  onOpenChange,
  canEditRole,
  isSelf,
  roleOptions,
  canChangePassword,
  onChangePassword,
}: {
  user: AdminUserRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEditRole: boolean;
  isSelf: boolean;
  /** 可选角色：内置五个 + 权限页自建的。 */
  roleOptions: RoleOption[];
  /** 是否有 users.password：没有时「改密码」只显示但不可点。 */
  canChangePassword: boolean;
  /** 打开「改密码」：由父组件负责关掉本弹窗再开另一个，避免两层遮罩抢 body 滚动锁。 */
  onChangePassword: (user: AdminUserRow) => void;
}) {
  const queryClient = useQueryClient();
  const lockRole = !canEditRole || isSelf;

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<EditUserValues>({
    resolver: zodResolver(editUserSchema),
    defaultValues: buildUserDefaults(user),
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(buildUserDefaults(user));
    // 只在打开 / 换人时重置，后台刷新不冲掉正在填的内容
  }, [open, user?.id, reset]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; payload: Record<string, unknown> }) =>
      api.patch<AdminUserRow>(`/admin/users/${vars.id}`, vars.payload),
    onSuccess: (saved) => {
      toast.success(`${saved.username} 的资料已保存`);
      // 前缀失效：列表按 keyword 分键，这里一次刷全部分页
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!user) return;
    const payload: Record<string, unknown> = {
      username: values.username.trim(),
      email: values.email.trim(),
      eaId: values.eaId.trim(),
    };
    // maintainer 传 role 会 403，所以只有超级管理员才带这一项；
    // 只读时 value 可能被 RHF 摘掉，退回用户当前角色，别把空串发上去。
    if (canEditRole && !isSelf) {
      payload.role = (values.role ?? user.role ?? "").trim().toLowerCase() || "player";
    }
    mutation.mutate({ id: user.id, payload });
  });

  const pending = mutation.isPending;
  const role = watch("role");

  /**
   * 下拉里的角色：角色表 + 当前值。
   *
   * 库里的角色可能已从角色表删掉（或只是角色接口读不到）：不把它列出来，
   * Select 找不到对应 option 会落到第一项，一保存就把人改成了超管。
   */
  const roleChoices = useMemo(() => {
    const current = (role ?? "").trim().toLowerCase();
    if (!current) return roleOptions;
    if (roleOptions.some((option) => option.key === current)) return roleOptions;
    return [...roleOptions, { key: current, label: `${current}（已下线）`, builtin: false }];
  }, [roleOptions, role]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑用户"
      description={user ? `${user.username} · ${user.id.slice(0, 8)}` : undefined}
      className="max-w-xl"
      footer={
        <>
          {/* 改密码放在弹窗左下：它和「保存资料」是两条独立请求，
              混进同一张表单会让运营以为必须点保存才会改密码。 */}
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            disabled={pending || !user || !canChangePassword}
            title={canChangePassword ? undefined : "需要 users.password 权限才能改密码"}
            onClick={() => {
              if (user) onChangePassword(user);
            }}
          >
            <KeyRound className="h-4 w-4" />
            改密码
          </Button>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="edit-user-form" disabled={pending || !user}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
            {pending ? "保存中" : "保存修改"}
          </Button>
        </>
      }
    >
      <form id="edit-user-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        {/* 复核块：头像 + 行内全字段——用户自己上传的图与资料在这里一眼对完。 */}
        {user ? (
          <div className="flex items-start gap-4 border border-line/70 bg-void/30 p-3">
            <TeamLogo src={user.avatarUrl} name={user.username} size="lg" />
            <dl className="grid min-w-0 flex-1 gap-x-4 gap-y-1 text-[12px]">
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">邮箱</dt>
                <dd className="min-w-0 truncate text-ink">{user.email}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">EA ID</dt>
                <dd className="min-w-0 truncate text-ink">{user.eaId || "—"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">战队</dt>
                <dd className="min-w-0 truncate text-ink">
                  {user.teamName ? `${user.teamName}${user.teamTag ? ` · ${user.teamTag}` : ""}` : "—"}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">段位</dt>
                <dd className="min-w-0 truncate text-ink">{user.rankTierLabel || user.rankTier || "—"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-14 shrink-0 text-muted">注册</dt>
                <dd className="min-w-0 truncate text-ink">{user.createdAt?.slice(0, 10) || "—"}</dd>
              </div>
            </dl>
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="eu-username">
              用户名 <span className="text-ember">*</span>
            </Label>
            <Input id="eu-username" maxLength={20} autoComplete="off" {...register("username")} />
            <FieldError>{errors.username?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="eu-ea">EA ID</Label>
            <Input
              id="eu-ea"
              maxLength={64}
              placeholder="留空表示清空"
              className="font-mono text-[13px]"
              {...register("eaId")}
            />
            <FieldError>{errors.eaId?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="eu-email">
            邮箱 <span className="text-ember">*</span>
          </Label>
          <Input id="eu-email" type="email" maxLength={160} autoComplete="off" {...register("email")} />
          <FieldError>{errors.email?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="eu-role">角色</Label>
          <Select id="eu-role" disabled={lockRole} {...register("role")}>
            {roleChoices.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label} · {option.key}
              </option>
            ))}
          </Select>
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {isSelf
              ? "不能修改自己的角色"
              : canEditRole
                ? roleOptionHint(role ?? "player")
                : "仅超级管理员可修改角色，此处只读"}
          </p>
          <FieldError>{errors.role?.message}</FieldError>
        </Field>

        <div className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <p>创建于 {user ? formatDateTime(user.createdAt) : "——"}</p>
          <p>角色变更、资料修改都会写入审计流水，可在「审计日志」复查。</p>
        </div>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 改密码                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 改密码只要两个字段：新密码 + 二次确认。
 *
 * 为什么不要求输入旧密码：后台这个入口是给运营「帮人重置」用的，
 * 管理员本来就不该知道对方的密码；服务端会记录操作人与目标用户，事后可追溯。
 * 二次确认放在前端拦：少打一位的密码写进库，对方就再也登不上，
 * 而运营手上又没有旧密码可以改回来。
 */
const changePasswordSchema = z
  .object({
    password: z
      .string()
      .min(8, "密码至少 8 位")
      // bcrypt 只吃前 72 字节，超了服务端会报错；中文按 3 字节算，不能只看字符数。
      .refine(
        (value) => new TextEncoder().encode(value).length <= 72,
        "密码过长：按字节算不能超过 72（一个汉字通常占 3 字节）",
      ),
    confirm: z.string(),
  })
  .refine((values) => values.password === values.confirm, {
    message: "两次输入的密码不一致",
    path: ["confirm"],
  });

type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

/** 每次打开都从空值开始：上一轮输入的密码不该留在表单里被下一个人看到。 */
const EMPTY_PASSWORD_FORM: ChangePasswordValues = { password: "", confirm: "" };

function ChangePasswordDialog({
  user,
  open,
  onOpenChange,
}: {
  user: AdminUserRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: EMPTY_PASSWORD_FORM,
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(EMPTY_PASSWORD_FORM);
    // 只在打开 / 换人时重置，后台刷新不该冲掉正在输入的新密码
  }, [open, user?.id, reset]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; password: string }) =>
      api.patch<unknown>(`/admin/users/${vars.id}/password`, { password: vars.password }),
    onSuccess: () => {
      toast.success(`已重置 ${user?.username ?? "该用户"} 的密码`, {
        description: "新密码立即生效：请线下交给本人，后台不会再次显示。",
      });
      // 列表里的「更新时间 / 审计」可能跟着变，前缀失效一次刷全部分页
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "改密码失败");
    },
  });

  const onSubmit = handleSubmit((values) => {
    if (!user) return;
    // 密码原样提交：服务端按用户输入哈希，前端 trim 会把「有意的空格」吃掉。
    mutation.mutate({ id: user.id, password: values.password });
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="修改密码"
      description={user ? `${user.username} · ${user.email || "无邮箱"}` : undefined}
      className="max-w-md"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="change-password-form" disabled={pending || !user}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {pending ? "保存中" : "保存新密码"}
          </Button>
        </>
      }
    >
      <form id="change-password-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <Field>
          <Label htmlFor="cp-password">
            新密码 <span className="text-ember">*</span>
          </Label>
          <Input
            id="cp-password"
            type="password"
            maxLength={72}
            autoComplete="new-password"
            placeholder="至少 8 位"
            {...register("password")}
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            立即生效 · 旧密码作废
          </p>
          <FieldError>{errors.password?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="cp-confirm">
            再次输入 <span className="text-ember">*</span>
          </Label>
          <Input
            id="cp-confirm"
            type="password"
            maxLength={72}
            autoComplete="new-password"
            placeholder="再输一遍，防止打错"
            {...register("confirm")}
          />
          <FieldError>{errors.confirm?.message}</FieldError>
        </Field>

        <div className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-warning">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            后台无法查看密码，改完只能由你把新密码线下交给本人；
            这次操作会写入审计流水（谁改了谁的密码）。
          </span>
        </div>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 新建用户（后台代建）                                                         */
/* -------------------------------------------------------------------------- */

/**
 * 建号口径照抄后端 RegisterUser：用户名 3-20 位字母/数字/下划线、邮箱 ≤160、
 * 密码至少 8 位、昵称 2-24 个字符（可留空）。前台两套说法的时候，
 * 运营看到「密码太短」却只收到「密码至少 8 位」，只会以为自己填错地方。
 */
const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_]{3,20}$/, "用户名需为 3-20 位字母 / 数字 / 下划线"),
  email: z
    .string()
    .trim()
    .min(3, "请填写邮箱")
    .max(160, "邮箱最多 160 个字符")
    .refine((value) => value.includes("@"), "请输入有效邮箱"),
  // bcrypt 只吃前 72 字节，超了会直接报错 —— 先在表单里按字节挡住。
  // 中文一个字符 3 字节，所以不能只看字符数。
  password: z
    .string()
    .min(8, "密码至少 8 位")
    .refine(
      (value) => new TextEncoder().encode(value).length <= 72,
      "密码过长：按字节算不能超过 72（一个汉字通常占 3 字节）",
    ),
  // 角色由后端二次校验：维护员可建非超管账号，但建 admin 仍只留给超管。
  // 这里用宽松字符串：权限页能自建角色，前端写死五级会让新角色永远建不出来。
  role: z.string().trim().min(1, "请选择角色").max(32, "角色标识过长").optional(),
  eaId: z.string().trim().max(64, "EA ID 最多 64 个字符"),
  nickname: z
    .string()
    .trim()
    .max(24, "昵称最多 24 个字符")
    .refine((value) => value === "" || Array.from(value).length >= 2, "昵称至少 2 个字符"),
});

type CreateUserValues = z.infer<typeof createUserSchema>;

/**
 * 建号请求体。
 *
 * 为什么不用 lib/types 的 AdminUserCreateInput：它的 role 是内置五级的联合类型，
 * 权限页新建的自建角色塞不进去；这里放宽成 string，真正的校验交给后端。
 */
interface CreateUserPayload {
  username: string;
  email: string;
  password: string;
  role: string;
  eaId?: string;
  nickname?: string;
}

/** 建号默认值：角色给「玩家」，超管再按需往上调。 */
const EMPTY_CREATE_USER: CreateUserValues = {
  username: "",
  email: "",
  password: "",
  role: "player",
  eaId: "",
  nickname: "",
};

function CreateUserDialog({
  open,
  onOpenChange,
  canAssignAdmin,
  roleOptions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 仅超级管理员可建超管账号；维护员能建其它角色。 */
  canAssignAdmin: boolean;
  /** 可选角色：内置五个 + 权限页自建的。 */
  roleOptions: RoleOption[];
}) {
  const queryClient = useQueryClient();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<CreateUserValues>({
    resolver: zodResolver(createUserSchema),
    defaultValues: EMPTY_CREATE_USER,
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(EMPTY_CREATE_USER);
    // 只在打开时重置，后台刷新不该冲掉正在填的账号。
  }, [open, reset]);

  const mutation = useMutation({
    mutationFn: (payload: CreateUserPayload) =>
      api.post<{ id: string; username: string }>("/admin/users", payload),
    onSuccess: (created) => {
      toast.success(`用户 ${created.username || "新账号"} 已创建，可以用这组账号密码登录`);
      // 用户总数与筛选计数都从列表回包现算，前缀失效一次刷全部分页。
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      // 站点分析的「注册用户」总数也会变，顺手刷掉。
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "创建用户失败");
    },
  });

  const onSubmit = handleSubmit((values) => {
    // 维护员选不到超管这一项；万一表单里残留了旧值，也在这里拦下并说清原因。
    const role = values.role ?? "player";
    if (role === "admin" && !canAssignAdmin) {
      toast.error("仅超级管理员可创建超级管理员账号");
      return;
    }
    const eaId = values.eaId.trim();
    const nickname = values.nickname.trim();
    mutation.mutate({
      username: values.username.trim(),
      email: values.email.trim(),
      password: values.password,
      role,
      // 空串不提交：后端会按「没填」落库，传空串没有额外含义。
      ...(eaId ? { eaId } : {}),
      ...(nickname ? { nickname } : {}),
    });
  });

  const pending = mutation.isPending;
  const role = (watch("role") ?? "player").trim() || "player";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="新建用户"
      description="后台代建账号：创建后对方即可用这组账号密码登录。"
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="create-user-form" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            {pending ? "创建中" : "创建用户"}
          </Button>
        </>
      }
    >
      <form id="create-user-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="cu-username">
              用户名 <span className="text-ember">*</span>
            </Label>
            <Input
              id="cu-username"
              maxLength={20}
              autoComplete="off"
              placeholder="3-20 位字母 / 数字 / 下划线"
              {...register("username")}
            />
            <FieldError>{errors.username?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="cu-ea">EA ID</Label>
            <Input
              id="cu-ea"
              maxLength={64}
              autoComplete="off"
              placeholder="可留空，之后再补"
              className="font-mono text-[13px]"
              {...register("eaId")}
            />
            <FieldError>{errors.eaId?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="cu-email">
            邮箱 <span className="text-ember">*</span>
          </Label>
          <Input
            id="cu-email"
            type="email"
            maxLength={160}
            autoComplete="off"
            placeholder="登录账号之一，必须是唯一邮箱"
            {...register("email")}
          />
          <FieldError>{errors.email?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="cu-password">
            初始密码 <span className="text-ember">*</span>
          </Label>
          <Input
            id="cu-password"
            type="password"
            maxLength={72}
            autoComplete="new-password"
            placeholder="至少 8 位；请线下交给本人"
            {...register("password")}
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            创建后无法在此查看，请当场记下
          </p>
          <FieldError>{errors.password?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="cu-role">角色</Label>
          <Select id="cu-role" {...register("role")}>
            {roleOptions.map((option) => (
              // 超管账号等于权限升级：维护员能建其它角色，但这一项只能由超管建。
              <option
                key={option.key}
                value={option.key}
                disabled={option.key === "admin" && !canAssignAdmin}
              >
                {option.label} · {option.key}
                {option.key === "admin" && !canAssignAdmin ? "（仅超管）" : ""}
              </option>
            ))}
          </Select>
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {canAssignAdmin
              ? roleOptionHint(role)
              : `${roleOptionHint(role)}；维护员可建非超管账号，超管账号只能由超管创建`}
          </p>
          <FieldError>{errors.role?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="cu-nickname">昵称</Label>
          <Input
            id="cu-nickname"
            maxLength={24}
            autoComplete="off"
            placeholder="对外展示名，可留空"
            {...register("nickname")}
          />
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            2-24 个字符；不填就用用户名兜底
          </p>
          <FieldError>{errors.nickname?.message}</FieldError>
        </Field>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 删除用户                                                                    */
/* -------------------------------------------------------------------------- */

function DeleteUserDialog({
  user,
  open,
  onOpenChange,
}: {
  user: AdminUserRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    if (open) setReason(null);
  }, [open, user?.id]);

  const mutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/users/${id}`),
    onSuccess: () => {
      toast.success(`${user?.username ?? "用户"} 已删除`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      onOpenChange(false);
    },
    onError: (error) => {
      const message = (error as Error).message || "删除失败";
      setReason(message);
      toast.error(message);
    },
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="删除用户"
      description="不可撤销，用户、报名与战队关联会被一并清理。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !user}
            onClick={() => {
              if (user) mutation.mutate(user.id);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : "确认删除"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={user?.avatarUrl} name={user?.username ?? "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {user?.username ?? "——"}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {user?.email || "无邮箱"} · {user ? roleOptionLabel(user.role) : "——"}
            </div>
          </div>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">
          确定删除这个账号？以下情况服务端会拒绝并给出原因：
        </p>
        <ul className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <li>· 最后一名超级管理员</li>
          <li>· 该用户是战队队长且队内还有其他人</li>
          <li>· 该战队已经打过比赛（有对局与积分记录）</li>
        </ul>

        {reason ? (
          <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{reason}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 批量删除                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 底部批量条：固定贴底，长表格翻到哪儿都能直接删。
 * z-40 压在页面内容上、低于弹窗的 z-50，二次确认层不会被这条挡住。
 */
function BulkSelectionBar({
  count,
  onDelete,
  onCancel,
}: {
  count: number;
  onDelete: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 border border-ember/40 bg-panel/95 px-3.5 py-2.5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9)] backdrop-blur">
      <Meta className="flex items-center gap-1.5">
        <ListChecks className="h-3.5 w-3.5 text-ember" />
        已选 <span className="text-ink tabular-nums">{count}</span> 项
      </Meta>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button variant="danger" size="sm" onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5" />
          批量删除
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          <X className="h-3.5 w-3.5" />
          取消
        </Button>
      </div>
    </div>
  );
}

function BulkDeleteUsersDialog({
  users,
  open,
  onOpenChange,
  onResult,
}: {
  users: AdminUserRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 把成功/失败结果交回页面：成功项从选中集合移除，失败项留下可重试。 */
  onResult: (result: BulkDeleteResult) => void;
}) {
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<BulkDeleteResult | null>(null);

  useEffect(() => {
    if (open) setOutcome(null);
  }, [open]);

  const mutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<BulkDeleteResult>("/admin/bulk-delete", { resource: "users", ids }),
    onSuccess: (result) => {
      setOutcome(result);
      onResult(result);
      // 删除会连带战队/报名与审核队列，相关列表的筛选计数一起刷新。
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "teams"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
      if (result.failed === 0) {
        toast.success(`成功 ${result.deleted}，失败 0`);
        onOpenChange(false);
        return;
      }
      const failures = result.results.filter((item) => !item.ok);
      // toast 只列前 12 条完整 id；更多失败项在弹窗结果区里逐条列出，避免 toast 撑爆。
      const listed = failures
        .slice(0, 12)
        .map((item) => `${item.id} · ${item.error || "未知原因"}`)
        .join("；");
      const more = failures.length > 12 ? `；…等 ${failures.length} 项，完整列表见弹窗` : "";
      toast.error(`成功 ${result.deleted}，失败 ${result.failed}`, {
        description: `${listed}${more}`,
        duration: 15_000,
      });
    },
    onError: (error) => {
      toast.error((error as Error).message || "批量删除失败");
    },
  });

  const pending = mutation.isPending;
  const count = users.length;
  const failures = outcome?.results.filter((item) => !item.ok) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 请求进行中不许关窗，否则运营看不到逐条结果。
        if (!next && pending) return;
        onOpenChange(next);
      }}
      title={`批量删除用户（${count} 个）`}
      description="不可撤销；服务端逐条判定，被拒绝的账号会原样保留。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            {failures.length > 0 ? "关闭" : "取消"}
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || count === 0}
            onClick={() => mutation.mutate(users.map((user) => user.id))}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : `确认删除 ${count} 个`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">批量目标</div>
          <p className="mt-1 text-[13px] text-ink">
            将对 <span className="font-mono tabular-nums">{count}</span> 个账号执行删除
          </p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {users.slice(0, 8).map((user) => (
              <li
                key={user.id}
                className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {user.username}
              </li>
            ))}
            {count > 8 ? (
              <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">…等 {count} 个</li>
            ) : null}
          </ul>
        </div>

        <p className="text-[13px] leading-relaxed text-muted">删除账号会连带清理这些数据：</p>
        <ul className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <li>· 战队成员关系；他作为队长且队内只有自己时，战队与赛事报名一并删除</li>
          <li>· 转会邀请与记录、求组队（LFT）与观战申请</li>
          <li>· 站内通知、聊天消息 / 禁言 / 拦截记录、大厅帖子与点赞评论</li>
          <li>· 反馈与埋点保留内容，但会把账号脱敏成匿名</li>
        </ul>
        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            最后一名超级管理员、仍是战队队长且队内还有别人的账号会被服务端拒绝，失败项会在结果里列出原因。
          </span>
        </p>

        {outcome && failures.length > 0 ? (
          <div className="space-y-1.5 border border-ember/40 bg-ember/10 px-3 py-2.5">
            <div className="font-display text-[13px] font-semibold text-ink">
              成功 {outcome.deleted}，失败 {outcome.failed}
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {failures.map((item) => (
                <li
                  key={item.id}
                  className="break-words font-mono text-[11px] leading-relaxed text-ember"
                >
                  {item.id} · {item.error || "未知原因"}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 选手资料审核（面板抽到 PlayerVerificationPanel，Users 页只挂）              */
/* -------------------------------------------------------------------------- */
import { PlayerVerificationPanel, UserQuickDialog, type PlayerVerificationRow } from "@/admin/components/PlayerVerificationPanel";

/** 顶部数据栏一格：全量口径计数，窄屏两列、中屏三列、宽屏六列。 */
function StatCard({ label, value, tone }: { label: string; value: number; tone?: "warning" | "ember" }) {
  return (
    <div className="border border-line/70 bg-panel/60 px-3 py-2.5">
      <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-2xl font-bold tabular-nums",
          tone === "warning" ? "text-warning" : tone === "ember" ? "text-ember" : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function AdminTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "-mb-px flex items-center gap-2 border-b-2 px-3.5 py-2.5 font-display text-[13px] font-semibold uppercase tracking-[0.12em] transition-colors",
        active
          ? "border-ember text-ink"
          : "border-transparent text-muted hover:border-line hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

export default function Users() {
  const me = useAuthStore((s) => s.user);
  const myRole = normalizeRole(me?.role);
  // 角色下拉与筛选项：内置五个 + 权限页自建的角色（/admin/roles 读不到时只有内置）。
  const roleOptions = useRoleOptions();
  // 改密码的闸门：users.password 不在时按钮禁用（服务端也会 403）。
  const permissions = usePermissionKeys();
  const canSetPassword = permissions.has(PASSWORD_PERMISSION);
  const superAdmin = isSuperAdmin(myRole);
  // 自己的等级分：优先 /me/permissions 回的 rank，回包没带再按角色查表兜底。
  const myRank = permissions.rank > 0 ? permissions.rank : (ROLE_RANKS[myRole as string] ?? 10);
  // 身份等级闸的前端影子：目标等级比本账号高（且自己不是超管）时改不了，
  // 行内按钮直接灰掉并写明原因，不让人对着服务端 403 猜。
  const rankBlocked = (row: AdminUserRow) => !superAdmin && (row.rank ?? 0) > myRank;

  const [tab, setTab] = useState<"users" | "verify">("users");
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  /** 用户名点开的快捷 dossier；「编辑资料」从它转进 EditUserDialog。 */
  const [quickUser, setQuickUser] = useState<AdminUserRow | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleting, setDeleting] = useState<AdminUserRow | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [passwordUser, setPasswordUser] = useState<AdminUserRow | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  // 停用/恢复的两段确认：第一个点只把该行按钮换成「确认…」，第二个点才发请求。
  // 只存 id 不存行对象——列表刷新会换掉行引用，id 才是稳定标识（与管理员页同款）。
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // 多选集合只存 id：列表刷新会换掉行对象，id 才是稳定标识。
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // 服务端分页：offset 由 page / pageSize 算好发给后端；
  // 搜索词 / 角色筛选 / 每页条数任一变化都回到第一页。
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [keyword, roleFilter, pageSize]);

  const usersQuery = useQuery({
    queryKey: qk.admin("users", `${keyword}|${roleFilter}|${page}|${pageSize}`),
    queryFn: () =>
      api.get<{
        items: AdminUserRow[];
        total: number;
        roleCounts: Record<string, number>;
        mercenaryCount?: number;
      }>(
        `/admin/users?limit=${pageSize}&offset=${(page - 1) * pageSize}${
          keyword ? `&q=${encodeURIComponent(keyword)}` : ""
        }${roleFilter !== "all" ? `&role=${encodeURIComponent(roleFilter)}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  // 战队归属：老接口不带 teamName，这里用战队名册现算一张 userId → 战队 的表兜底
  const teamsQuery = useQuery({
    queryKey: qk.admin("teams", "user-map"),
    queryFn: () => api.get<{ items: TeamView[] }>("/admin/teams?limit=200"),
    staleTime: 60_000,
  });

  // 待审计数：页签上的红点数字。limit=1 只为了拿 total，列表内容一律不看。
  const pendingVerifyQuery = useQuery({
    queryKey: qk.admin("player-verifications", "pending-count"),
    queryFn: () =>
      api.get<{ items: PlayerVerificationRow[]; total: number }>(
        "/admin/player-verifications?status=pending&limit=1",
      ),
    staleTime: 60_000,
    retry: false,
  });
  const pendingVerify = pendingVerifyQuery.data?.total ?? 0;
  // 页签上的数字把待确认的 Overstat 账号也算进去：它们在同一页处理
  const pendingReview = pendingVerify + useOverstatClaims().length;

  const teamByUser = useMemo(() => {
    const map = new Map<string, { name: string; tag: string }>();
    for (const team of teamsQuery.data?.items ?? []) {
      for (const member of team.members ?? []) {
        map.set(member.userId, { name: team.name, tag: team.tag });
      }
    }
    return map;
  }, [teamsQuery.data]);

  const users = usersQuery.data?.items ?? [];
  const usersTotal = usersQuery.data?.total ?? 0;
  // 角色过滤下推到服务端（role 参数）：每页只拿当前页的数据，
  // 用户涨到几千也不被单页上限卡死。
  const filtered = users;

  // 服务端分页：offset 由 page / pageSize 算好发给后端，这里不再切渲染窗口。
  const paged = filtered;

  // 角色分布来自后端全量口径（roleCounts），翻页 / 换角色筛选都不影响这两个数字。
  const roleCounts = usersQuery.data?.roleCounts ?? {};
  const admins = roleCounts.admin ?? 0;
  const staff = roleCounts.maintainer ?? 0;
  // 佣兵市场开放人数：后端和用户列表同一次回包带回来，数据栏用。
  const mercCount = usersQuery.data?.mercenaryCount ?? 0;
  const filtersActive = keyword !== "" || roleFilter !== "all";

  /**
   * 可选行：仅超管能删用户，且不能删自己。
   * 过滤掉自己是为了让「全选当前页」不会把本人勾进去，点删除才不会被服务端拒绝。
   */
  const selectableUsers = useMemo(
    () => (superAdmin ? filtered.filter((user) => user.id !== me?.id) : []),
    [filtered, superAdmin, me?.id],
  );

  const selectedUsers = useMemo(
    () => selectableUsers.filter((user) => selectedIds.has(user.id)),
    [selectableUsers, selectedIds],
  );
  const allSelected = selectableUsers.length > 0 && selectedUsers.length === selectableUsers.length;
  const someSelected = selectedUsers.length > 0 && !allSelected;

  // 选中集合始终收敛到当前可见行：筛选一变就剔掉看不见的人，
  // 免得批量删除作用到运营已经看不到的账号上。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(selectableUsers.map((user) => user.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visible.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [selectableUsers]);

  // checkbox 的 indeterminate 只能走 DOM 属性，React 没有对应 prop。
  // 依赖里带上 tab：切到审核队列再切回来时表头会重新挂载，indeterminate 不会自己保留。
  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = someSelected;
  }, [someSelected, tab]);

  const toggleUser = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllUsers = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) selectableUsers.forEach((user) => next.delete(user.id));
      else selectableUsers.forEach((user) => next.add(user.id));
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const resetFilters = () => {
    setSearch("");
    setRoleFilter("all");
  };

  const queryClient = useQueryClient();

  /**
   * 停用 / 恢复：POST /admin/users/:id/suspend|resume（users.manage 闸 + 审计 + 通知本人）。
   *
   * 为什么前端只挡「自己」这一条：用户表动辄上千行，前端再抄一份角色 rank 口径
   * 迟早和后端算得不一致；等级不足(403) 与「最后一名启用中的超管」(409) 都能从
   * 服务端 message 里读清楚，直接进 toast 比灰按钮更好解释。只有「不能停用自己」
   * 是纯前端就能判的约束（停用自己会把自己踢出后台），所以本地禁用。
   * 恢复方向清掉停用水位，本人下一次请求即重新放行。
   */
  const statusMutation = useMutation({
    mutationFn: async ({ id, suspend }: { id: string; suspend: boolean }) => {
      await api.post<unknown>(
        `/admin/users/${encodeURIComponent(id)}/${suspend ? "suspend" : "resume"}`,
      );
      return { id, suspend };
    },
    onSuccess: ({ id, suspend }) => {
      const row = users.find((item) => item.id === id);
      toast.success(suspend ? "账号已停用" : "账号已恢复", {
        description: suspend
          ? `${row?.username ?? ""} 的下一次请求会收到 403 account_suspended，已写审计并通知本人。`
          : `${row?.username ?? ""} 的停用水位已清除，可以重新登录了。`,
      });
      setConfirmId(null);
      // 前缀失效：列表按 keyword 分键，停用后状态徽章要跟着翻面，一次刷全部分页键
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      // 管理员页与用户页读的是同一份 status（自建管理员角色也进用户表），一起刷
      void queryClient.invalidateQueries({ queryKey: ["admin", "admins"] });
    },
    onError: (error) => {
      setConfirmId(null);
      toast.error((error as Error).message || "操作失败");
    },
  });

  const openEdit = (user: AdminUserRow) => {
    setEditing(user);
    setEditOpen(true);
  };

  /**
   * 改密码：先关掉编辑弹窗，再开自己的。
   *
   * 两层 Dialog 各自锁 body 滚动、各自监听 ESC —— 关掉上层时会把滚动锁一起解掉，
   * 下层还开着页却能滚。串行开关最省事，也避免两个表单同时写同一个用户。
   */
  const openPassword = (user: AdminUserRow) => {
    if (!canSetPassword) {
      // 与按钮的禁用提示一致：能力清单还没回来 / 真没这个键时，直接说清缺什么。
      toast.error("需要 users.password 权限才能改密码");
      return;
    }
    setEditOpen(false);
    setEditing(null);
    setPasswordUser(user);
    setPasswordOpen(true);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / users"
        title="用户管理"
        description="用户表检索、角色维护与重置密码；「选手审核」页签处理资料队列（待审核优先）。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{users.length}</span> 人 · 超管{" "}
              <span className="text-ink">{admins}</span> · 维护{" "}
              <span className="text-ink">{staff}</span>
            </Meta>
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <UserPlus className="h-3.5 w-3.5" />
              新建用户
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void usersQuery.refetch();
                void pendingVerifyQuery.refetch();
              }}
              disabled={usersQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", usersQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      {/* 顶部数据栏（波 J）：全量口径，不是当前页计数——角色分布走 roleCounts
          （关键词全量），待审走审核队列，佣兵市场走后端 MercenaryOpenCount。 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <StatCard label="总用户" value={usersTotal} />
        <StatCard label="超级管理员" value={admins} />
        <StatCard label="维护者" value={staff} />
        <StatCard label="玩家" value={roleCounts.player ?? 0} />
        <StatCard label="待审核" value={pendingVerify} tone="warning" />
        <StatCard label="佣兵市场开放" value={mercCount} tone="ember" />
      </div>

      {/* 两个页签共用一个页面：用户表与审核队列各有独立筛选，别把状态糊在一起 */}
      <div className="flex flex-wrap items-center border-b border-line">
        <AdminTab active={tab === "users"} onClick={() => setTab("users")}>
          用户列表
          <span className="font-mono text-[11px] tracking-[0.14em] text-muted">{usersTotal}</span>
        </AdminTab>
        <AdminTab active={tab === "verify"} onClick={() => setTab("verify")}>
          选手审核
          <span
            className={cn(
              "border px-1.5 font-mono text-[11px] tabular-nums tracking-[0.14em]",
              pendingReview > 0
                ? "border-warning/40 bg-warning/10 text-warning"
                : "border-line bg-void/40 text-muted",
            )}
          >
            {pendingReview}
          </span>
        </AdminTab>
      </div>

      {/* 待审提醒只挂在用户列表页签上：审核队列自己就在处理这件事，再提示一遍是噪音 */}
      {tab === "users" && pendingVerify > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border border-warning/40 bg-warning/10 px-3 py-2.5">
          <span className="flex items-start gap-2 text-[13px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            有 {pendingVerify} 份选手资料在等审核。没通过审核的玩家建不了队，也报不了名。
          </span>
          <Button size="sm" variant="outline" onClick={() => setTab("verify")}>
            去审核
          </Button>
        </div>
      ) : null}

      {tab === "verify" ? (
        <>
          <AdminOverstatForm />
          <OverstatClaimsPanel />
          <PlayerVerificationPanel pendingCount={pendingVerify} />
        </>
      ) : (
        <>
          <Panel>
            <Toolbar>
              <ToolbarField label="搜索" htmlFor="user-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <Input
                    id="user-search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索用户名 / 邮箱 / EA ID"
                    aria-label="搜索用户"
                    className="h-9 pl-8 text-[13px]"
                  />
                </div>
              </ToolbarField>

              <ToolbarField label="角色" htmlFor="user-role" className="w-36">
                <Select
                  id="user-role"
                  value={roleFilter}
                  onChange={(event) => setRoleFilter(event.target.value)}
                  className="h-9 text-[13px]"
                >
                  <option value="all">全部</option>
                  {roleOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </ToolbarField>

              {filtersActive ? (
                <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
                  清除筛选
                </Button>
              ) : null}

              <Meta className="ml-auto">
                命中 <span className="text-ink">{filtered.length}</span>
                {keyword ? ` · q=${keyword}` : ""}
              </Meta>
            </Toolbar>

            {usersQuery.isError ? (
              <div className="p-2">
                <ErrorBlock
                  title="用户列表加载失败"
                  message={(usersQuery.error as Error)?.message ?? "未知错误"}
                  onRetry={() => void usersQuery.refetch()}
                />
              </div>
            ) : null}

            {usersQuery.isLoading ? (
              <SkeletonRows rows={9} />
            ) : filtered.length === 0 ? (
              <div className="p-3">
                <EmptyBlock
                  icon={UsersRound}
                  title={filtersActive ? "没有匹配的用户" : "还没有注册用户"}
                  hint={
                    filtersActive
                      ? "换个关键词，或清掉角色筛选。"
                      : "等第一个玩家注册后再回来。"
                  }
                  action={
                    filtersActive ? (
                      <Button size="sm" variant="outline" onClick={resetFilters}>
                        清除筛选
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <TableWrap minWidth="min-w-[1080px]">
                <THead>
                  {superAdmin ? (
                    <TH className="w-10">
                      <input
                        ref={headerCheckboxRef}
                        type="checkbox"
                        checked={allSelected}
                        disabled={usersQuery.isFetching || selectableUsers.length === 0}
                        onChange={toggleAllUsers}
                        aria-label="全选当前用户列表"
                        className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                      />
                    </TH>
                  ) : null}
                  <TH className="w-[18%]">用户名</TH>
                  <TH className="w-[16%]">邮箱</TH>
                  <TH className="w-[8rem]">角色</TH>
                  <TH className="w-[10rem]">战队</TH>
                  <TH className="w-[8rem]">EA ID</TH>
                  {/* v33 · C9：最近登录 + 状态两列（窄屏收起，与创建时间同档） */}
                  <TH className="w-[7.5rem] max-[1365px]:hidden">最近登录</TH>
                  <TH className="w-[6rem] max-[1365px]:hidden">状态</TH>
                  <TH className="w-[8.5rem] max-[1365px]:hidden">创建时间</TH>
                  {/* 多了一个停用/恢复图标位：6.5rem 只塞得下三颗按钮，宽到 8.5rem */}
                  <TH className="w-[8.5rem] text-right">操作</TH>
                </THead>
                <tbody>
                  {paged.map((user) => {
                    const isSelf = me?.id === user.id;
                    // 状态口径与状态列徽章同源：后端 AdminUserView 的 status 字段
                    const suspended = user.status === "suspended";
                    // 角色保留原值：自建角色交给 RoleBadge 显示 key，不在这里归一到「玩家」。
                    const role = user.role;
                    const team = teamByUser.get(user.id);
                    const teamName = user.teamName || team?.name || "";
                    const teamTag = user.teamTag || team?.tag || "";
                    const blockedByRank = rankBlocked(user);
                    return (
                      <TR key={user.id}>
                        {superAdmin ? (
                          <TD>
                            <input
                              type="checkbox"
                              checked={selectedIds.has(user.id)}
                              disabled={isSelf}
                              onChange={() => toggleUser(user.id)}
                              title={isSelf ? "不能删除自己" : undefined}
                              aria-label={isSelf ? "不能删除自己" : `选择 ${user.username}`}
                              className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                            />
                          </TD>
                        ) : null}
                        <TD>
                          <div className="flex items-center gap-2">
                            <TeamLogo src={user.avatarUrl} name={user.username} size="xs" />
                            <button
                              type="button"
                              onClick={() => setQuickUser(user)}
                              title="点开用户档案"
                              className="truncate font-medium text-ink underline-offset-4 transition-colors hover:text-ember hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
                            >
                              {user.username}
                            </button>
                            {isSelf ? <Badge tone="ion">本人</Badge> : null}
                          </div>
                        </TD>
                        <TD className="max-w-[13rem] truncate text-muted">{user.email || "——"}</TD>
                        <TD>
                          <RoleBadge role={role} />
                        </TD>
                        <TD className="max-w-[11rem] truncate">
                          {teamName ? (
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-ink">{teamName}</span>
                              {teamTag ? (
                                <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                                  {teamTag}
                                </span>
                              ) : null}
                            </span>
                          ) : (
                            <span className="text-muted">自由人</span>
                          )}
                        </TD>
                        <TD className="max-w-[9rem] truncate font-mono text-[12px] text-muted">
                          {user.eaId || "——"}
                        </TD>
                        {/* v33 · C9：最近登录（从未登录烧红）+ 状态徽章 */}
                        <TD
                          className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden"
                          title={user.lastLoginAt ? formatDateTime(user.lastLoginAt) : "从未登录"}
                        >
                          {user.lastLoginAt ? formatDateTime(user.lastLoginAt) : (
                            <span className="text-ember/90">从未登录</span>
                          )}
                        </TD>
                        <TD className="max-[1365px]:hidden">
                          {suspended ? (
                            <Badge tone="ember" title={user.suspendedAt ? `停用于 ${formatDateTime(user.suspendedAt)}` : undefined}>
                              停用
                            </Badge>
                          ) : (
                            <Badge tone="muted">正常</Badge>
                          )}
                        </TD>
                        <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                          {formatDateTime(user.createdAt)}
                        </TD>
                        <TD>
                          <div className="flex items-center justify-end gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title={
                                blockedByRank
                                  ? "目标账号等级高于本账号：身份级改密只能作用于同级或更低，超级管理员除外"
                                  : canSetPassword
                                    ? "改密码"
                                    : "需要 users.password 权限"
                              }
                              aria-label={`修改 ${user.username} 的密码`}
                              disabled={!canSetPassword || blockedByRank}
                              onClick={() => openPassword(user)}
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="编辑资料"
                              aria-label={`编辑 ${user.username}`}
                              onClick={() => openEdit(user)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            {/* 停用 / 恢复：两段确认，第二个点才发请求（与管理员页同款口径）。
                                排在删除左边：删除是收尾动作，停用只是把会话踢出去。
                                本页操作列是纯图标按钮，没有文字位可以改「确认停用」，
                                所以确认态靠 title 改写 + 一圈描边提示第二击；
                                用 border 不用 ring——按钮基类带 clip-notch-sm，
                                clip-path 会把 ring 那圈 box-shadow 一起裁掉。 */}
                            <Button
                              variant="ghost"
                              size="icon"
                              className={cn(
                                "h-8 w-8 border border-transparent",
                                confirmId === user.id
                                  ? suspended
                                    ? "border-ion/60 bg-ion/10 text-ion"
                                    : "border-ember/60 bg-ember/10 text-ember"
                                  : suspended
                                    ? "text-ion hover:bg-ion/10"
                                    : isSelf
                                      ? "text-muted/50"
                                      : "text-ember hover:bg-ember/10",
                              )}
                              title={
                                isSelf
                                  ? "不能停用自己"
                                  : confirmId === user.id
                                    ? suspended
                                      ? `确认恢复 ${user.username}`
                                      : `确认停用 ${user.username}（下一次请求即 403）`
                                    : suspended
                                      ? `恢复 ${user.username}（清掉停用水位）`
                                      : `停用 ${user.username}（下一次请求即 403）`
                              }
                              aria-label={suspended ? `恢复 ${user.username}` : `停用 ${user.username}`}
                              disabled={isSelf || statusMutation.isPending}
                              onClick={() => {
                                if (confirmId !== user.id) {
                                  setConfirmId(user.id);
                                  return;
                                }
                                statusMutation.mutate({ id: user.id, suspend: !suspended });
                              }}
                            >
                              {statusMutation.isPending && statusMutation.variables?.id === user.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : suspended ? (
                                <ShieldCheck className="h-3.5 w-3.5" />
                              ) : (
                                <ShieldX className="h-3.5 w-3.5" />
                              )}
                            </Button>
                            {superAdmin ? (
                              <Button
                                variant="ghost"
                                size="icon"
                                className={cn(
                                  "h-8 w-8",
                                  isSelf ? "text-muted/50" : "text-ember hover:bg-ember/10",
                                )}
                                title={isSelf ? "不能删除自己" : `删除 ${user.username}`}
                                aria-label={`删除 ${user.username}`}
                                disabled={isSelf}
                                onClick={() => setDeleting(user)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </TD>
                      </TR>
                    );
                  })}
                </tbody>
              </TableWrap>
            )}

            <Pager
              total={usersTotal}
              page={page}
              pageSize={pageSize}
              onPage={setPage}
              onPageSize={setPageSize}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
              <Meta>
                PATCH /api/admin/users/:id · 改密码 /:id/password · 停用/恢复走
                users/:id/suspend|resume · 超级管理员 {admins} 人
                {superAdmin ? " · 删除与批量走 /admin/bulk-delete" : " · 维护员只读角色"}
                {" "}· 最后一名启用中的超管不可停用（409）· 不能停用自己
              </Meta>
              <Meta className="tabular-nums">
                显示 {filtered.length} / {users.length} 人
              </Meta>
            </div>
          </Panel>

          <EditUserDialog
            open={editOpen}
            user={editing}
            canEditRole={superAdmin}
            isSelf={editing?.id === me?.id}
            roleOptions={roleOptions}
            canChangePassword={canSetPassword && (!editing || !rankBlocked(editing))}
            onChangePassword={openPassword}
            onOpenChange={(open) => {
              setEditOpen(open);
              if (!open) setEditing(null);
            }}
          />

          <UserQuickDialog
            user={quickUser}
            open={Boolean(quickUser)}
            onOpenChange={(open) => {
              if (!open) setQuickUser(null);
            }}
            onEdit={(row) => {
              setQuickUser(null);
              setEditing(row);
              setEditOpen(true);
            }}
          />

          <ChangePasswordDialog
            open={passwordOpen}
            user={passwordUser}
            onOpenChange={(open) => {
              setPasswordOpen(open);
              if (!open) setPasswordUser(null);
            }}
          />

          <DeleteUserDialog
            open={deleting !== null}
            user={deleting}
            onOpenChange={(open) => {
              if (!open) setDeleting(null);
            }}
          />
        </>
      )}

      {/* 批量条只在用户列表页签出现：审核队列有自己的多选口径，别把两套勾选混在一起 */}
      {tab === "users" && superAdmin && selectedUsers.length > 0 ? (
        <BulkSelectionBar
          count={selectedUsers.length}
          onDelete={() => setBulkOpen(true)}
          onCancel={clearSelection}
        />
      ) : null}

      <CreateUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        canAssignAdmin={superAdmin}
        roleOptions={roleOptions}
      />

      <BulkDeleteUsersDialog
        users={selectedUsers}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onResult={(result) => {
          // 只把失败的留在选中集合里：成功的账号已经删掉，再勾着只会报「不存在」。
          setSelectedIds(new Set(result.results.filter((item) => !item.ok).map((item) => item.id)));
        }}
      />
    </div>
  );
}

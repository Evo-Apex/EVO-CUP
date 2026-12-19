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
interface AdminUserRow {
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
/* 选手资料审核                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 审核队列的一行：对应后端 service.PlayerVerificationView。
 *
 * 字段全按可选处理：队列是「历史数据 + 新数据」混在一起的地方，
 * 一条缺 QQ 缺截图的老记录不应该让整张表渲染失败。
 */
interface PlayerVerificationRow {
  id: string;
  username: string;
  nickname?: string;
  qq?: string;
  eaId?: string;
  rankTier?: RankTier | "";
  rankTierLabel?: string;
  rankScreenshotUrl?: string;
  historyRankScreenshotUrl?: string;
  avatarUrl?: string;
  verifyStatus?: VerifyStatus;
  verifyNote?: string;
  /** 后端现算的「现在还缺哪些必填项」，比只看状态更能反映能不能通过。 */
  missingFields?: string[];
  /** 通过资料时没绑上的 Overstat 账号和原因，只有审核那一次的回包带。 */
  overstatProblems?: string[];
  createdAt?: string;
  updatedAt?: string;
}

/** 一屏 50 条：与后端 playerVerifyListDefault 一致，翻页时行为可预期。 */
const VERIFY_PAGE_SIZE = 50;

/** 备注上限与后端 playerVerifyNoteMax 对齐，超了后端会 400。 */
const VERIFY_NOTE_MAX = 300;

function displayNameOf(row: PlayerVerificationRow): string {
  return (row.nickname ?? "").trim() || row.username;
}

/** 截图缩略图：没图时给一个「缺」占位，别让整格空着让人以为是加载失败。 */
function ScreenshotThumb({
  src,
  label,
  onOpen,
}: {
  src?: string;
  label: string;
  onOpen: () => void;
}) {
  const url = (src ?? "").trim();
  if (!url) {
    return (
      <span
        className="flex h-9 w-12 shrink-0 flex-col items-center justify-center gap-0.5 border border-dashed border-line text-[10px] text-muted/70"
        title={`${label}未上传`}
      >
        <ImageOff className="h-3 w-3" />
        缺
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`查看${label}`}
      aria-label={`查看${label}`}
      className="group h-9 w-12 shrink-0 overflow-hidden border border-line bg-void/60 transition-colors hover:border-ember/60 focus-visible:border-ember focus-visible:outline-none"
    >
      <img
        src={url}
        alt={`${label}缩略图`}
        loading="lazy"
        className="h-full w-full object-cover opacity-80 transition-opacity group-hover:opacity-100"
      />
    </button>
  );
}

/** 打开大图时看的是一张哪来的截图（列表缩略图与审核弹窗共用这一份形状）。 */
interface ShotPreview {
  src: string;
  title: string;
}

/**
 * 缩放档位：1x 看整张，2x 看段位数字。只给三档 —— 手机截图再放大就只剩马赛克。
 * 循环切换（1 → 1.5 → 2 → 1），一个按钮就能满足「看得清」这个唯一目的。
 */
const ZOOM_STEPS = [1, 1.5, 2] as const;
type ZoomStep = (typeof ZOOM_STEPS)[number];

/**
 * 截图放大层：点开一张后可在 1x / 1.5x / 2x 之间切换。
 *
 * 为什么要 createPortal：审核弹窗自带 animate-rise（transform）动画，
 * 直接写 fixed 会被那个 transform 关进弹窗里裁掉，大图就看不全了。
 * Esc 走 capture 阶段并 stopPropagation：否则按下 Esc 会把下面的审核弹窗一起关掉，
 * 运营刚放大的那张图连「关掉大图」这一步都没有就消失了。
 */
function ScreenshotZoom({ image, onClose }: { image: ShotPreview | null; onClose: () => void }) {
  const [scale, setScale] = useState<ZoomStep>(1);

  // 换图重置缩放：上一张调到 2x，换一张仍放大着就看不到新图的整体。
  useEffect(() => {
    if (image) setScale(1);
  }, [image?.src]);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [image, onClose]);

  if (!image) return null;

  const cycleZoom = () =>
    setScale((prev) => ZOOM_STEPS[(ZOOM_STEPS.indexOf(prev) + 1) % ZOOM_STEPS.length]);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col bg-void/92 backdrop-blur-sm [[data-mode=light]_&]:bg-ink/80">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-panel/95 px-3 py-2">
        <span className="min-w-0 truncate font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
          {image.title}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            className="h-8 gap-1 px-2.5"
            onClick={cycleZoom}
            title="切换缩放 1x / 1.5x / 2x"
          >
            <ZoomIn className="h-3.5 w-3.5" />
            {scale}x
          </Button>
          <a
            href={image.src}
            target="_blank"
            rel="noreferrer"
            className="flex h-8 items-center border border-line px-2.5 font-display text-[12px] font-semibold uppercase tracking-[0.16em] text-ink transition-colors hover:border-ember/60 hover:text-ember"
          >
            打开原图
          </a>
          <Button variant="ghost" size="sm" className="h-8 px-2.5" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
            关闭
          </Button>
        </div>
      </div>

      {/* 点空白处关闭；点图片本身不关，放大后还要能对着图看 */}
      <div
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
        className="min-h-0 flex-1 overflow-auto p-3"
      >
        {/* 用宽度而不是 transform 放大：变换不会撑开布局，滚动条就不会出现，放大后看不到边角 */}
        <img
          src={image.src}
          alt={image.title}
          style={{ width: `${scale * 100}%` }}
          className="block h-auto max-w-none border border-line/60 bg-void/60"
        />
      </div>
    </div>,
    document.body,
  );
}

/**
 * 两张截图并排对比：上赛季排位 vs 历史段位，一屏就能看出段位是否对得上。
 *
 * 小屏（<sm）改成上下堆叠：并排时每张只剩半屏宽，手机截图里的段位字直接糊成一片。
 * 缺图的那一格给「未上传」占位，而不是留一块空白让人以为是加载失败。
 */
function ScreenshotCompare({
  row,
  name,
  onZoom,
}: {
  row: PlayerVerificationRow;
  name: string;
  onZoom: (image: ShotPreview) => void;
}) {
  const shots: { src: string; title: string; label: string }[] = [
    {
      src: (row.rankScreenshotUrl ?? "").trim(),
      title: `${name} · 上赛季排位截图`,
      label: "上赛季排位",
    },
    {
      src: (row.historyRankScreenshotUrl ?? "").trim(),
      title: `${name} · 历史段位截图`,
      label: "历史段位",
    },
  ];

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {shots.map((shot) => (
        <figure key={shot.label} className="border border-line bg-void/40">
          <div className="flex items-center justify-between gap-2 border-b border-line/60 px-2.5 py-1.5">
            <figcaption className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
              {shot.label}
            </figcaption>
            {shot.src ? (
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted/60">
                点击放大
              </span>
            ) : null}
          </div>
          {shot.src ? (
            <button
              type="button"
              onClick={() => onZoom({ src: shot.src, title: shot.title })}
              aria-label={`放大${shot.label}截图`}
              className="group block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
            >
              <img
                src={shot.src}
                alt={shot.title}
                loading="lazy"
                className="h-44 w-full bg-void/60 object-contain transition-opacity group-hover:opacity-90 sm:h-52"
              />
            </button>
          ) : (
            <div className="flex h-44 w-full flex-col items-center justify-center gap-1 text-[11px] text-muted/70 sm:h-52">
              <ImageOff className="h-4 w-4" />
              未上传
            </div>
          )}
        </figure>
      ))}
    </div>
  );
}

/**
 * 用户名点开的快捷 dossier：头像 + 行内全字段 + 最高段位 + 两张上传截图。
 *
 * 截图按 userId 现拉审核队列（view 的 id 就是 userId），复核的人不用
 * 再去审核面板翻页找人；点图放大走现成的 ScreenshotZoom。
 */
function UserQuickDialog({
  user,
  open,
  onOpenChange,
  onEdit,
}: {
  user: AdminUserRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: (user: AdminUserRow) => void;
}) {
  const [zoom, setZoom] = useState<ShotPreview | null>(null);
  const verifyQuery = useQuery({
    queryKey: qk.admin("player-verifications", `quick|${user?.id ?? ""}`),
    queryFn: () =>
      api.get<{ items: PlayerVerificationRow[] }>(
        `/admin/player-verifications?userId=${encodeURIComponent(user?.id ?? "")}&limit=1`,
      ),
    enabled: open && Boolean(user?.id),
  });
  const verify = verifyQuery.data?.items?.[0] ?? null;

  const shots: { src: string; title: string; label: string }[] = [
    {
      src: (verify?.rankScreenshotUrl ?? "").trim(),
      title: `${user?.username ?? ""} · 上赛季排位截图`,
      label: "上赛季排位",
    },
    {
      src: (verify?.historyRankScreenshotUrl ?? "").trim(),
      title: `${user?.username ?? ""} · 历史段位截图`,
      label: "历史段位",
    },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="用户档案"
      description={user ? `${user.username} · ${user.id.slice(0, 8)}` : undefined}
      className="max-w-2xl"
      footer={
        <Button type="button" variant="ghost" size="sm" disabled={!user} onClick={() => user && onEdit(user)}>
          编辑资料
        </Button>
      }
    >
      {user ? (
        <div className="space-y-4">
          <div className="flex items-start gap-4 border border-line/70 bg-void/30 p-3">
            <TeamLogo src={user.avatarUrl} name={user.username} size="lg" />
            <dl className="grid min-w-0 flex-1 gap-x-4 gap-y-1 text-[12px]">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">邮箱</dt>
                <dd className="min-w-0 truncate text-ink">{user.email || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">EA ID</dt>
                <dd className="min-w-0 truncate text-ink">{user.eaId || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">战队</dt>
                <dd className="min-w-0 truncate text-ink">
                  {user.teamName ? `${user.teamName}${user.teamTag ? ` · ${user.teamTag}` : ""}` : "自由人"}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">当前段位</dt>
                <dd className="min-w-0 truncate text-ink">{user.rankTierLabel || user.rankTier || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">最高段位</dt>
                <dd className="min-w-0 truncate text-ink">{user.bestRankTierLabel || user.bestRankTier || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">注册</dt>
                <dd className="min-w-0 truncate text-ink">{user.createdAt?.slice(0, 10) || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">最近登录</dt>
                <dd className="min-w-0 truncate text-ink">
                  {user.lastLoginAt ? String(user.lastLoginAt).slice(0, 10) : "——"}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">状态</dt>
                <dd className="min-w-0 truncate text-ink">{user.status === "suspended" ? "停用" : "正常"}</dd>
              </div>
            </dl>
          </div>
          {user.bio ? (
            <p className="border border-line/60 bg-void/20 p-3 text-[12px] leading-relaxed text-muted">{user.bio}</p>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            {shots.map((shot) => (
              <figure key={shot.label} className="border border-line bg-void/40">
                <div className="flex items-center justify-between gap-2 border-b border-line/60 px-2.5 py-1.5">
                  <figcaption className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    {shot.label}
                  </figcaption>
                  {shot.src ? (
                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted/60">点击放大</span>
                  ) : null}
                </div>
                {shot.src ? (
                  <button
                    type="button"
                    onClick={() => setZoom({ src: shot.src, title: shot.title })}
                    aria-label={`放大${shot.label}截图`}
                    className="group block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
                  >
                    <img
                      src={shot.src}
                      alt={shot.title}
                      loading="lazy"
                      className="h-44 w-full bg-void/60 object-contain transition-opacity group-hover:opacity-90 sm:h-52"
                    />
                  </button>
                ) : (
                  <div className="flex h-44 w-full flex-col items-center justify-center gap-1 text-[11px] text-muted/70 sm:h-52">
                    <ImageOff className="h-4 w-4" />
                    未上传
                  </div>
                )}
              </figure>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
            <span className="font-mono uppercase tracking-[0.16em]">资料审核</span>
            {verify ? (
              <span className="border border-line px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-ink">
                {verify.verifyStatus || "——"}
              </span>
            ) : (
              <span className="text-muted/70">未提交 / 无记录</span>
            )}
            {verify?.verifyNote ? <span className="min-w-0 truncate">· {verify.verifyNote}</span> : null}
          </div>
        </div>
      ) : null}
      <ScreenshotZoom image={zoom} onClose={() => setZoom(null)} />
    </Dialog>
  );
}

/** 通过 / 驳回一名选手的资料：驳回必须写理由（会原样进站内通知）。 */
function ReviewPlayerDialog({
  row,
  decision,
  onOpenChange,
}: {
  row: PlayerVerificationRow | null;
  decision: "approved" | "rejected" | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  // 点开大图的那一张；与备注一起在每次打开时清空，免得把上一个人的截图带到下一个人身上。
  const [shot, setShot] = useState<ShotPreview | null>(null);

  const approve = decision === "approved";
  const open = Boolean(row && decision);

  useEffect(() => {
    if (!open) return;
    setNote("");
    setShot(null);
  }, [open, row?.id, decision]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; status: "approved" | "rejected"; note: string }) =>
      api.patch<PlayerVerificationRow>(`/admin/player-verifications/${vars.id}`, {
        status: vars.status,
        note: vars.note,
      }),
    onSuccess: (saved, vars) => {
      if (vars.status === "approved" && claims.length > 0) refreshElo(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["admin", "overstat-claims"] });
      if (saved.overstatProblems?.length) {
        toast.error(`Overstat 账号没绑上：${saved.overstatProblems.join("；")}`);
      }
      toast.success(
        vars.status === "approved"
          ? `${row ? displayNameOf(row) : "该选手"} 的资料已通过`
          : `${row ? displayNameOf(row) : "该选手"} 的资料已驳回，理由已发出`,
      );
      // 前缀失效：列表按「状态 + offset」分键，这里一次刷掉全部页；顺手刷用户表与待审计数。
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "审核失败");
    },
  });

  const pending = mutation.isPending;
  const noteOk = approve || note.trim().length > 0;
  const missing = row?.missingFields ?? [];
  const claims = useOverstatClaims().filter((claim) => claim.userId === row?.id);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={approve ? "通过选手资料" : "驳回选手资料"}
      description={row ? `${displayNameOf(row)} · ${row.username}` : undefined}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant={approve ? "primary" : "danger"}
            type="button"
            disabled={pending || !row || !decision || !noteOk}
            onClick={() => {
              if (!row || !decision) return;
              mutation.mutate({ id: row.id, status: decision, note: note.trim() });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : approve ? (
              <ShieldCheck className="h-4 w-4" />
            ) : (
              <ShieldX className="h-4 w-4" />
            )}
            {pending ? "提交中" : approve ? "确认通过" : "确认驳回"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={row?.avatarUrl} name={row ? displayNameOf(row) : "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {row ? displayNameOf(row) : "——"}
              <span className="ml-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                {row?.username ?? ""}
              </span>
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              EA {row?.eaId || "——"} · QQ {row?.qq || "——"}
            </div>
          </div>
        </div>

        {/* 两张截图并排：上赛季排位和历史段位放一起，一眼看清选手水平 */}
        {row ? (
          <ScreenshotCompare row={row} name={displayNameOf(row)} onZoom={setShot} />
        ) : null}

        {claims.length > 0 ? (
          <div className="border border-line/70 bg-panel-2/40 px-4 py-3">
            <div className="text-[13px] font-semibold text-ink">
              Overstat 账号{approve ? "（通过资料时一起绑定）" : ""}
            </div>
            <ul className="mt-2 space-y-2">
              {claims.map((claim) => (
                <li key={claim.id}>
                  <OverstatClaimInfo claim={claim} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {approve ? (
          <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            通过后这名选手可以建队并报名社区赛，他会收到一条通过通知。
          </p>
        ) : (
          <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            驳回后选手仍可改资料重新提交，但看不到驳回理由就只会反复提交同一份不合格资料。
          </p>
        )}

        {!approve && missing.length > 0 ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>这条资料目前还缺：{missing.join("、")}。要让他补齐，请把缺项写进下面的理由。</span>
          </p>
        ) : null}

        <Field>
          <Label htmlFor="pv-note">审核备注{approve ? "（可选）" : "（必填）"}</Label>
          <Textarea
            id="pv-note"
            value={note}
            maxLength={VERIFY_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder={
              approve ? "例如：EA ID 与截图一致，段位已核对。" : "例如：段位截图模糊、看不清段位，请重传原图。"
            }
            className="min-h-20 text-[13px]"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>会随站内通知一并发给选手</span>
            <span className="tabular-nums">
              {note.trim().length}/{VERIFY_NOTE_MAX}
            </span>
          </div>
        </Field>
      </div>

      {/* 大图挂在审核弹窗之上（portal + z-60）：先看细节，关掉再回到这条资料 */}
      <ScreenshotZoom image={shot} onClose={() => setShot(null)} />
    </Dialog>
  );
}

/**
 * 要求补充资料：只写一条备注并提交 action:"request_info"。
 *
 * 为什么不复用通过 / 驳回弹窗：那个弹窗的按钮语义是「改状态」，
 * 而「要求补充」通常不改状态，只是给选手发一条站内通知，让他补截图 / 补缺项；
 * 混在同一个弹窗里，运营很容易顺手点成驳回 —— 选手看到的是「被驳回」而不是「请补材料」。
 */
function RequestInfoDialog({
  row,
  onOpenChange,
}: {
  row: PlayerVerificationRow | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const open = Boolean(row);

  useEffect(() => {
    if (!open) return;
    // 换一个人必须清空：上一条的补充要求不能发给下一条。
    setNote("");
  }, [open, row?.id]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; note: string }) =>
      api.patch<PlayerVerificationRow>(`/admin/player-verifications/${vars.id}`, {
        action: "request_info",
        note: vars.note,
      }),
    onSuccess: () => {
      toast.success(`${row ? displayNameOf(row) : "该选手"} 已被要求补充资料`, {
        description: "备注会作为站内通知发给选手，列表里会显示最近一条备注。",
      });
      // 队列按「状态 + offset」分键，这里整前缀失效；顺手刷用户表与待审计数。
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "要求补充失败");
    },
  });

  const pending = mutation.isPending;
  const trimmed = note.trim();
  const noteOk = trimmed.length > 0;
  const missing = row?.missingFields ?? [];
  const name = row ? displayNameOf(row) : "该选手";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="要求补充资料"
      description={row ? `${name} · ${row.username}` : undefined}
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="ion"
            type="button"
            disabled={pending || !row || !noteOk}
            onClick={() => {
              if (!row || !noteOk) return;
              mutation.mutate({ id: row.id, note: trimmed });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <MessageSquarePlus className="h-4 w-4" />
            )}
            {pending ? "发送中" : "发送补充要求"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={row?.avatarUrl} name={row ? displayNameOf(row) : "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {name}
              <span className="ml-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                {row?.username ?? ""}
              </span>
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              EA {row?.eaId || "——"} · QQ {row?.qq || "——"}
            </div>
          </div>
        </div>

        {missing.length > 0 ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              目前还缺：{missing.join("、")}。建议在备注里点名要补哪一项，选手才知道要重传什么。
            </span>
          </p>
        ) : (
          <p className="border border-line/70 bg-panel-2/40 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
            资料已齐全，但截图 / EA ID 仍需人工核对时也可以发这条要求：
            选手会收到站内通知，可改完再提交。
          </p>
        )}

        <Field>
          <Label htmlFor="pv-request-note">
            补充说明 <span className="text-ember">*</span>
          </Label>
          <Textarea
            id="pv-request-note"
            value={note}
            maxLength={VERIFY_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例如：段位截图看不清段位数字，请重传原图；另补一张历史段位截图。"
            className="min-h-20 text-[13px]"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>必填 · 会随站内通知发给选手</span>
            <span className="tabular-nums">
              {trimmed.length}/{VERIFY_NOTE_MAX}
            </span>
          </div>
        </Field>

        <p className="break-all font-mono text-[11px] leading-relaxed text-muted">
          PATCH /api/admin/player-verifications/{row?.id ?? ":id"} · body{" "}
          {`{ action: "request_info", note }`}
        </p>
      </div>
    </Dialog>
  );
}

/**
 * 选手审核队列：一排就是一个人、两张截图、一句「还缺什么」。
 *
 * 为什么单独做成组件而不是塞进 Users()：它有自己的分页与筛选状态，
 * 与用户表的 keyword / 角色筛选完全无关；混在一个组件里会让两套筛选互相重置。
 */
function PlayerVerificationPanel({ pendingCount }: { pendingCount: number }) {
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [reviewing, setReviewing] = useState<{
    row: PlayerVerificationRow;
    decision: "approved" | "rejected";
  } | null>(null);
  // 「要求补充」单独一个弹窗：它与通过 / 驳回不是同一件事，混在一个状态里容易点错。
  const [requesting, setRequesting] = useState<PlayerVerificationRow | null>(null);
  const [preview, setPreview] = useState<ShotPreview | null>(null);

  // 关键词只在本页过滤：队列接口没有 q 参数，硬塞关键词会被忽略 —— 那比不筛更糟。
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // 换状态必须回到第一页：offset 留着的话会拿到「新状态下的第 N 页」，
  // 而那个状态可能根本不到 N 页，运营看到的是空表。
  useEffect(() => {
    setOffset(0);
  }, [statusFilter]);

  const listQuery = useQuery({
    queryKey: qk.admin("player-verifications", `${statusFilter}|${offset}`),
    queryFn: () =>
      api.get<{ items: PlayerVerificationRow[]; total: number }>(
        `/admin/player-verifications?status=${encodeURIComponent(statusFilter)}&limit=${VERIFY_PAGE_SIZE}&offset=${offset}`,
      ),
    placeholderData: keepPreviousData,
  });

  const rows = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  const filtered = useMemo(() => {
    if (!keyword) return rows;
    return rows.filter((row) =>
      [displayNameOf(row), row.username, row.eaId, row.qq]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(keyword),
    );
  }, [rows, keyword]);

  const page = Math.floor(offset / VERIFY_PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / VERIFY_PAGE_SIZE));
  const hasPrev = offset > 0;
  const hasNext = offset + VERIFY_PAGE_SIZE < total;

  return (
    <>
      <Panel>
        <Toolbar>
          <ToolbarField label="审核状态" htmlFor="pv-status" className="w-32">
            <Select
              id="pv-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              {VERIFY_FILTERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <ToolbarField label="搜索本页" htmlFor="pv-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="pv-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="昵称 / 用户名 / EA ID / QQ"
                aria-label="搜索审核队列"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void listQuery.refetch()}
            disabled={listQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", listQuery.isFetching && "animate-spin")} />
            刷新队列
          </Button>

          <Meta className="ml-auto">
            待审 <span className="text-ink">{pendingCount}</span> · 本页{" "}
            <span className="text-ink">{filtered.length}</span>
            {keyword ? ` · q=${keyword}` : ""}
          </Meta>
        </Toolbar>

        {listQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="审核队列加载失败"
              message={(listQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void listQuery.refetch()}
            />
          </div>
        ) : null}

        {listQuery.isLoading ? (
          <SkeletonRows rows={8} />
        ) : filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={ClipboardCheck}
              title={
                keyword
                  ? "本页没有匹配的选手"
                  : statusFilter === "pending"
                    ? "待审核队列是空的"
                    : "这个状态下没有记录"
              }
              hint={
                keyword
                  ? "关键词只在当前页里找；换页或清掉关键词再试。"
                  : statusFilter === "pending"
                    ? "玩家在「个人资料」里提交审核后，条目会出现在这里。"
                    : "换个审核状态看看，或切到「全部」。"
              }
              action={
                keyword ? (
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                    清掉关键词
                  </Button>
                ) : statusFilter !== "all" ? (
                  <Button size="sm" variant="outline" onClick={() => setStatusFilter("all")}>
                    看全部
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1240px]">
            <THead>
              <TH className="w-[16%]">选手</TH>
              <TH className="w-[8rem]">EA ID</TH>
              <TH className="w-[7rem]">QQ</TH>
              <TH className="w-[9rem]">截图</TH>
              <TH className="w-[11rem]">缺失项</TH>
              <TH className="w-[12rem]">状态</TH>
              <TH className="w-[8.5rem] max-[1365px]:hidden">提交时间</TH>
              <TH className="w-[11rem] text-right">操作</TH>
            </THead>
            <tbody>
              {filtered.map((row) => {
                const status = verifyStatusOf(row);
                const missing = row.missingFields ?? [];
                const name = displayNameOf(row);
                return (
                  <TR key={row.id}>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={row.avatarUrl} name={name} size="xs" />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{name}</div>
                          <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                            {row.username}
                          </div>
                        </div>
                      </div>
                    </TD>
                    <TD className="max-w-[9rem] truncate font-mono text-[12px] text-muted">
                      {row.eaId || "——"}
                    </TD>
                    <TD className="max-w-[8rem] truncate font-mono text-[12px] text-muted">
                      {row.qq || "——"}
                    </TD>
                    <TD>
                      <div className="flex items-center gap-1.5">
                        <ScreenshotThumb
                          src={row.rankScreenshotUrl}
                          label="上赛季排位截图"
                          onOpen={() =>
                            setPreview({
                              src: (row.rankScreenshotUrl ?? "").trim(),
                              title: `${name} · 上赛季排位截图`,
                            })
                          }
                        />
                        <ScreenshotThumb
                          src={row.historyRankScreenshotUrl}
                          label="历史段位截图"
                          onOpen={() =>
                            setPreview({
                              src: (row.historyRankScreenshotUrl ?? "").trim(),
                              title: `${name} · 历史段位截图`,
                            })
                          }
                        />
                      </div>
                    </TD>
                    <TD>
                      {missing.length === 0 ? (
                        <Badge tone="success">齐全</Badge>
                      ) : (
                        <div
                          className="max-w-[10rem] truncate text-[12px] text-ember"
                          title={`还缺：${missing.join("、")}`}
                        >
                          还缺 {missing.length} 项：{missing.join("、")}
                        </div>
                      )}
                    </TD>
                    <TD>
                      <VerifyBadge status={status} />
                      {row.verifyNote?.trim() ? (
                        <div
                          className="mt-1 max-w-[11rem] truncate text-[11px] text-muted"
                          title={`最近备注：${row.verifyNote.trim()}`}
                        >
                          最近备注：{row.verifyNote.trim()}
                        </div>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            "h-8 gap-1 px-2 text-[12px]",
                            status === "pending" ? "text-ion hover:bg-ion/10" : "text-muted/50",
                          )}
                          title={
                            status === "pending"
                              ? `要求 ${name} 补充资料（备注必填）`
                              : status === "approved"
                                ? "已通过审核，不能再要求补充"
                                : status === "rejected"
                                  ? "已驳回，等本人重新提交后再要求补充"
                                  : "还没提交资料审核"
                          }
                          aria-label={`要求 ${name} 补充资料`}
                          disabled={status !== "pending"}
                          onClick={() => setRequesting(row)}
                        >
                          <MessageSquarePlus className="h-3.5 w-3.5" />
                          要求补充
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "approved" ? "text-muted/50" : "text-success hover:bg-success/10",
                          )}
                          title={status === "approved" ? "已经是已通过状态" : `通过 ${name} 的资料`}
                          aria-label={`通过 ${name} 的资料`}
                          disabled={status === "approved"}
                          onClick={() => setReviewing({ row, decision: "approved" })}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "rejected" ? "text-muted/50" : "text-ember hover:bg-ember/10",
                          )}
                          title={status === "rejected" ? "已经是已驳回状态" : `驳回 ${name} 的资料`}
                          aria-label={`驳回 ${name} 的资料`}
                          disabled={status === "rejected"}
                          onClick={() => setReviewing({ row, decision: "rejected" })}
                        >
                          <ShieldX className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            PATCH /api/admin/player-verifications/:id · action=request_info 要求补充 · 两张截图都可点开看原图
          </Meta>
          <div className="flex items-center gap-1.5">
            <Meta className="tabular-nums">
              第 {page} / {pageCount} 页 · 共 {total} 条
              {filtered.length !== rows.length ? ` · 本页筛出 ${filtered.length}` : ""}
            </Meta>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              disabled={!hasPrev || listQuery.isFetching}
              onClick={() => setOffset((current) => Math.max(0, current - VERIFY_PAGE_SIZE))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              上一页
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              disabled={!hasNext || listQuery.isFetching}
              onClick={() => setOffset((current) => current + VERIFY_PAGE_SIZE)}
            >
              下一页
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Panel>

      <ReviewPlayerDialog
        row={reviewing?.row ?? null}
        decision={reviewing?.decision ?? null}
        onOpenChange={(open) => {
          if (!open) setReviewing(null);
        }}
      />

      <RequestInfoDialog
        row={requesting}
        onOpenChange={(open) => {
          if (!open) setRequesting(null);
        }}
      />

      {/* 列表缩略图与审核弹窗共用同一个放大层：两处看到的都是同一套 1x / 1.5x / 2x */}
      <ScreenshotZoom image={preview} onClose={() => setPreview(null)} />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* 列表页                                                                      */
/* -------------------------------------------------------------------------- */

/** 顶部页签：直角、下边线用主题色，和 AdminKit 的 hairline 风格一致。 */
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

  const usersQuery = useQuery({
    queryKey: qk.admin("users", keyword),
    queryFn: () =>
      api.get<{ items: AdminUserRow[] }>(
        `/admin/users${keyword ? `?q=${encodeURIComponent(keyword)}` : ""}${keyword ? "&" : "?"}limit=500`,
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
  const filtered = useMemo(
    () =>
      roleFilter === "all"
        ? users
        : users.filter(
            (user) => String(user.role ?? "").trim().toLowerCase() === roleFilter,
          ),
    [users, roleFilter],
  );

  // 客户端分页：列表一次拉全（后端上限 200），分页只切渲染窗口；
  // 搜索词 / 角色筛选 / 每页条数任一变化都回到第一页。
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [keyword, roleFilter, pageSize]);
  const paged = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  // 只数内置角色：自建角色的人数不混进「超管 / 维护」两个数字里，免得越看越对不上。
  const admins = users.filter((user) => String(user.role ?? "").trim().toLowerCase() === "admin").length;
  const staff = users.filter(
    (user) => String(user.role ?? "").trim().toLowerCase() === "maintainer",
  ).length;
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

      {/* 两个页签共用一个页面：用户表与审核队列各有独立筛选，别把状态糊在一起 */}
      <div className="flex flex-wrap items-center border-b border-line">
        <AdminTab active={tab === "users"} onClick={() => setTab("users")}>
          用户列表
          <span className="font-mono text-[11px] tracking-[0.14em] text-muted">{users.length}</span>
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
              total={filtered.length}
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

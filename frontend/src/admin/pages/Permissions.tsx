import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  KeyRound,
  LayoutTemplate,
  ListChecks,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { ApiError, api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";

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
import { ADMIN_ROLES, roleLabel } from "../components/roles";

/* -------------------------------------------------------------------------- */
/* 接口形状                                                                    */
/*   GET    /api/admin/roles        → { items:[RoleView] }                     */
/*   POST   /api/admin/roles        { key,label,base,description }             */
/*   GET    /api/admin/roles/:key   → RoleDetailView（角色 + 默认 + 生效矩阵）  */
/*   PATCH  /api/admin/roles/:key   { label,base,description }                 */
/*   PUT    /api/admin/roles/:key/permissions  { permissions }（整矩阵差集保存） */
/*   DELETE /api/admin/roles/:key/permissions  （重置回默认）                    */
/*   DELETE /api/admin/roles/:key   （自建物理删 / 内置墓碑）                     */
/*   GET    /api/admin/permissions  → { roles, permissions, matrix }           */
/*   PATCH  /api/admin/permissions  { role, permission, allowed }              */
/* -------------------------------------------------------------------------- */

interface PermissionItem {
  key: string;
  label: string;
  group: string;
}

/**
 * 角色定义（与后端 service.RoleView 同形状）。
 *
 * base 是「默认能力从哪个内置角色继承」：自建角色按它生成默认列；
 * v33 · C6 起内置五个角色也落库可编辑（删内置是墓碑归档）；
 * userCount 是仍挂着这个角色的用户数（>0 时后端会拒绝删除，前端先禁用）；
 * rank 是身份等级分（v33 · C5，与后端等级闸门同一张表）；
 * overrideCount 是 role_permissions 里的覆盖行数（>0 表示默认矩阵被改过）。
 */
interface RoleDefinition {
  key: string;
  label: string;
  base: string;
  /** 后端给的基础角色中文名；缺省时用 roleLabelOf(base) 兜底。 */
  baseLabel: string;
  builtin: boolean;
  description: string;
  userCount: number;
  rank: number;
  overrideCount: number;
}

/** 角色抽屉回包（与后端 service.RoleDetailView 同形状）。 */
interface RoleDetailView {
  role: RoleDefinition;
  /** base 的默认矩阵：抽屉里画「改没改过」的基准线。 */
  basePermissions: Record<string, boolean>;
  /** 默认 + 覆盖之后的当前生效矩阵。 */
  permissions: Record<string, boolean>;
}

/** 角色抽屉的详情缓存键：与 qk.admin("permissions") 平级、按角色分开。 */
function roleDetailKey(key: string) {
  return qk.admin(`role:${key}`);
}

interface PermissionsPayload {
  /** 后端有时回纯字符串、有时回 {value,label}：这里保留原样，主组件再归一。 */
  roles: unknown[];
  permissions: PermissionItem[];
  /** matrix[role][permission] = 是否开启；缺格子按「未开启」处理。 */
  matrix: Record<string, Record<string, boolean>>;
}

const PERMISSIONS_KEY = qk.admin("permissions");
const ROLES_KEY = qk.admin("roles");

/** 空表常量：避免每次渲染都新建对象 / 数组，useMemo 的依赖才不会一直变。 */
const EMPTY_MATRIX: Record<string, Record<string, boolean>> = {};
const EMPTY_PERMISSIONS: PermissionItem[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBuiltinRoleKey(key: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(key);
}

/**
 * 角色中文名。
 *
 * 自建角色没给 label 时退回 key 本身 —— 不能落到本地五角色字典的「玩家」，
 * 否则运营会看到一个叫「玩家」的自建角色，勾权限时根本不知道在改谁。
 */
function roleLabelOf(key: string, label?: string): string {
  const text = (label ?? "").trim();
  if (text) return text;
  return isBuiltinRoleKey(key) ? roleLabel(key) : key;
}

/**
 * 角色表归一：兼容数组、{items}、纯字符串与 {value,label} 四种形状。
 *
 * 为什么在 queryFn 里做：缓存里只放归一后的形状，页面各处不用再判 unknown，
 * 也避免「权限接口换了形状」时整页先白屏。
 */
function normalizeRoleDefinitions(raw: unknown): RoleDefinition[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.items)
      ? raw.items
      : [];
  const out: RoleDefinition[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const record = isRecord(entry) ? entry : null;
    const key = String(record?.key ?? record?.value ?? (typeof entry === "string" ? entry : ""))
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const base = String(record?.base ?? "").trim().toLowerCase() || key;
    const builtin = typeof record?.builtin === "boolean" ? record.builtin : isBuiltinRoleKey(key);
    const userCount = typeof record?.userCount === "number" && Number.isFinite(record.userCount)
      ? record.userCount
      : 0;
    const rank = typeof record?.rank === "number" && Number.isFinite(record.rank) ? record.rank : 0;
    const overrideCount =
      typeof record?.overrideCount === "number" && Number.isFinite(record.overrideCount)
        ? record.overrideCount
        : 0;
    out.push({
      key,
      label: roleLabelOf(key, typeof record?.label === "string" ? record.label : ""),
      base,
      baseLabel:
        (typeof record?.baseLabel === "string" ? record.baseLabel.trim() : "") ||
        roleLabelOf(base),
      builtin,
      description: typeof record?.description === "string" ? record.description.trim() : "",
      userCount,
      rank,
      overrideCount,
    });
  }
  return out;
}

/**
 * 角色详情归一（v33 · C7）：{role, basePermissions, permissions} 三块，
 * 两份矩阵统一折成 Record<string, boolean>（非 true 一律当 false）。
 */
function normalizeRoleDetail(raw: unknown): RoleDetailView | null {
  if (!isRecord(raw) || !isRecord(raw.role)) return null;
  // detail 回的 role 是「单个对象」，而 normalizeRoleDefinitions 只认数组 / {items}：
  // 直接塞进去会折成空列表 → role 取不到 → 整份详情被判「回包形状不对」。
  // 包一层数组再归一，两种回包形状（单对象 / 数组）就都走同一条路。
  const [role] = normalizeRoleDefinitions([raw.role]);
  if (!role) return null;
  const toMap = (value: unknown): Record<string, boolean> => {
    const out: Record<string, boolean> = {};
    if (isRecord(value)) {
      for (const [key, allowed] of Object.entries(value)) out[key] = allowed === true;
    }
    return out;
  };
  return {
    role,
    basePermissions: toMap(raw.basePermissions),
    permissions: toMap(raw.permissions),
  };
}

/** matrix 归一：只收 role → key → bool 的三层形状，坏条目一律丢。 */
function normalizeMatrix(raw: unknown): Record<string, Record<string, boolean>> {
  const matrix: Record<string, Record<string, boolean>> = {};
  if (!isRecord(raw)) return matrix;
  for (const [role, column] of Object.entries(raw)) {
    if (!isRecord(column)) continue;
    const normalizedRole = role.trim().toLowerCase();
    if (!normalizedRole) continue;
    const values: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(column)) values[key] = value === true;
    matrix[normalizedRole] = values;
  }
  return matrix;
}

/** 权限矩阵回包归一：只收形状正确的条目，坏字段直接丢，避免把它渲染成一列空名字。 */
function normalizePermissions(raw: unknown): PermissionsPayload {
  const record = isRecord(raw) ? raw : {};
  const roles = Array.isArray(record.roles) ? record.roles : [];

  const permissions: PermissionItem[] = [];
  for (const entry of Array.isArray(record.permissions) ? record.permissions : []) {
    if (!isRecord(entry)) continue;
    const key = String(entry.key ?? "").trim();
    if (!key) continue;
    permissions.push({
      key,
      label: String(entry.label ?? "").trim(),
      group: String(entry.group ?? "").trim(),
    });
  }

  return { roles, permissions, matrix: normalizeMatrix(record.matrix) };
}

/**
 * 超管列只读：它永远拥有一切能力。
 * 让这一列可点等于给自己留一个「把超管也锁在后台外面」的按钮，
 * 所以前端直接禁用，服务端也不接受对 admin 的改写。
 */
function isLockedRole(value: string): boolean {
  return value.trim().toLowerCase() === "admin";
}

/* -------------------------------------------------------------------------- */
/* 角色模板                                                                    */
/*   GET /api/admin/role-templates → { items:[{key,label,description,permissions}] } */
/*                                                                             */
/* 模板只负责「新建角色时默认勾哪几格」：勾选在弹窗里本地完成，               */
/* 保存时把勾好的整张表交给 PUT /admin/roles/:key/permissions 一次差集写入，  */
/* 与角色抽屉的保存同一条路径 —— 覆盖行存法与审计文案不变。                    */
/* -------------------------------------------------------------------------- */

interface RoleTemplate {
  key: string;
  label: string;
  description: string;
  /** 模板建议继承的内置角色（v33 · E-3）：选中时填进 base 下拉，可改。 */
  base: string;
  /** 模板默认开启的权限键；不在权限目录里的键渲染时直接丢（见 applyTemplate）。 */
  permissions: string[];
}

/**
 * 保存结果：新建时带上「差集写入了几格覆盖 / 是否失败」，用来决定提示语。
 * patched = 差集回包 role.overrideCount（覆盖行数；拿不到为 0）；
 * failed  = PUT 差集端点抛错记 1；firstError = 错误原文。
 */
interface RoleSaveResult {
  patched: number;
  failed: number;
  firstError: string;
}

const TEMPLATES_KEY = qk.admin("role-templates");

/**
 * 模板接口没上线时的本地兜底：合作方 / 主播 / 裁判。
 *
 * 为什么要兜底：/admin/role-templates 是新挂的接口，旧后端（或还没发版的环境）
 * 会 404；没有兜底时新建角色就少掉模板这一栏，运营只能从零手勾十几格。
 * 三套预设与后端 service.RoleTemplates 一一对齐（连描述里的分工也一致）：
 * 兜底与线上模板给出同一组勾选，运营不该因为接口挂了就套出另一个角色。
 * 勾选后仍按目录过滤一次，模板里写错 / 已下线的键不会发出一条注定 400 的 PATCH。
 */
const FALLBACK_ROLE_TEMPLATES: RoleTemplate[] = [
  {
    key: "partner",
    label: "合作方",
    description: "外部合作方：可改站点域名与主题、审核社区办赛申请，并查看站点分析。",
    base: "maintainer",
    permissions: ["theme.manage", "applications.review", "analytics.read"],
  },
  {
    key: "caster",
    label: "主播",
    description: "赛事主播：可创建与编辑自己提交的赛事，并查看站点分析。",
    base: "organizer",
    permissions: ["tournaments.create", "tournaments.update", "analytics.read"],
  },
  {
    key: "referee",
    label: "裁判",
    description: "赛事裁判：可创建与编辑赛事，并处置反馈（举报与建议的分诊）。",
    base: "organizer",
    permissions: [
      "tournaments.create",
      "tournaments.update",
      "feedback.manage",
      // manage 天然包含 read（后端 permissionAliases 会展开）：兜底也带上，
      // 与 /admin/role-templates 回的整张矩阵保持一致。
      "feedback.read",
    ],
  },
];

/**
 * 模板权限归一：两种回包形状都认。
 *
 *   - 数组 ["tournaments.create", ...]：接口契约里写的形状；
 *   - 对象 {"tournaments.create": true, ...}：后端 RoleTemplates 现在回的是一整张
 *     「key → 是否开启」矩阵（默认关闭的键也在），只收 true 的。
 *
 * 只认数组会让「选中模板」后一格都勾不上，运营会以为模板坏了。
 */
function templatePermissionKeys(raw: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (key: string) => {
    const value = key.trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === "string") push(item);
    return out;
  }
  if (isRecord(raw)) {
    for (const [key, allowed] of Object.entries(raw)) if (allowed === true) push(key);
  }
  return out;
}

/** 模板归一：只收 key / label 齐全的条目，权限键去空白去重，坏条目一律丢。 */
function normalizeRoleTemplates(raw: unknown): RoleTemplate[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.items)
      ? raw.items
      : [];
  const out: RoleTemplate[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const key = String(entry.key ?? "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: String(entry.label ?? "").trim() || key,
      description: String(entry.description ?? "").trim(),
      base: String(entry.base ?? "").trim().toLowerCase(),
      permissions: templatePermissionKeys(entry.permissions),
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 单格权限                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 单格 checkbox：乐观更新 + 失败只回滚这一格。
 *
 * 为什么不刷整张矩阵：同一屏里运营常常连着勾好几格，整表回滚会把
 * 「前一次已经保存成功」的改动一起抹掉；每格各持一份快照，谁的请求失败就退谁。
 *
 * 后端 /admin/permissions 对每个角色（含自建）都回整列，所以这里只改一格就够了。
 */
function PermCell({
  role,
  roleName,
  permission,
  permissionLabel,
  checked,
  locked,
}: {
  role: string;
  roleName: string;
  permission: string;
  permissionLabel: string;
  checked: boolean;
  locked: boolean;
}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (allowed: boolean) =>
      api.patch<unknown>("/admin/permissions", { role, permission, allowed }),
    onMutate: async (allowed) => {
      // 先点亮 / 熄灭：PATCH 要等一个来回，等回来再变会让人以为没点到。
      await queryClient.cancelQueries({ queryKey: PERMISSIONS_KEY });
      const snapshot = queryClient.getQueryData<PermissionsPayload>(PERMISSIONS_KEY);
      const previous = snapshot?.matrix?.[role]?.[permission];

      queryClient.setQueryData<PermissionsPayload>(PERMISSIONS_KEY, (old) =>
        old
          ? {
              ...old,
              matrix: {
                ...old.matrix,
                [role]: { ...(old.matrix?.[role] ?? {}), [permission]: allowed },
              },
            }
          : old,
      );

      return { previous };
    },
    onSuccess: (raw, allowed) => {
      if (!isRecord(raw) || !isRecord(raw.matrix)) return;
      const matrix = normalizeMatrix(raw.matrix);
      // 旧键是「整族别名」：打开 tournaments.manage 会把细分键一起打开，
      // 所以用服务端回的整张矩阵重绘，再按本次确认值把这一格落一次
      // （避免并发勾格时较慢的旧响应盖掉刚点的新值）。
      matrix[role] = { ...(matrix[role] ?? {}), [permission]: allowed };
      queryClient.setQueryData<PermissionsPayload>(PERMISSIONS_KEY, (old) =>
        old ? { ...old, matrix } : old,
      );
    },
    onError: (error, allowed, context) => {
      queryClient.setQueryData<PermissionsPayload>(PERMISSIONS_KEY, (old) =>
        old
          ? {
              ...old,
              matrix: {
                ...old.matrix,
                [role]: {
                  ...(old.matrix?.[role] ?? {}),
                  // 之前的格子可能压根不存在（= 未开启），这时回滚成 false 才是原样。
                  [permission]: context?.previous ?? !allowed,
                },
              },
            }
          : old,
      );

      if (error instanceof ApiError && error.status === 403) {
        toast.error("没有 permissions.manage 权限，无法修改这一格");
        return;
      }
      toast.error(
        `${permissionLabel} · ${roleName}：${(error as Error).message || "保存失败"}`,
      );
    },
  });

  const pending = mutation.isPending;

  return (
    <span className="inline-flex items-center justify-center gap-1">
      <input
        type="checkbox"
        checked={checked}
        disabled={locked || pending}
        onChange={(event) => mutation.mutate(event.target.checked)}
        aria-label={`${roleName} · ${permissionLabel}`}
        title={
          locked
            ? "超级管理员固定拥有全部权限，不可在这里取消"
            : `${checked ? "关闭" : "开启"}「${roleName}」的「${permissionLabel}」`
        }
        className={cn(
          "h-3.5 w-3.5 accent-[color:var(--accent)]",
          locked ? "cursor-not-allowed opacity-40" : "cursor-pointer",
        )}
      />
      {pending ? <Loader2 className="h-3 w-3 animate-spin text-ember" /> : null}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 角色新建 / 编辑                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 角色键的格式在本地先挡一道。
 *
 * 必须与后端 roleKeyPattern（^[a-z0-9_]{2,32}$）完全一致：
 * 它同时会出现在 URL（/admin/roles/:key）、矩阵缓存键与用户表里，
 * 大写 / 空格 / 中划线 / 中文会让后端的按 key 查询永远查不到。
 */
const roleSchema = z.object({
  // 编辑时 key 输入框是 disabled：RHF 会把 disabled 字段从提交值里摘掉，
  // 所以这里必须是可选；新建时 key 由输入框兜底（空串过不了正则）。
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{2,32}$/, "2-32 位小写字母 / 数字 / 下划线")
    .optional(),
  label: z.string().trim().min(2, "中文名至少 2 个字符").max(32, "中文名最多 32 个字符"),
  // 内置角色的「基础角色」选择框是 disabled：RHF 会把 disabled 字段从提交值里摘掉，
  // 所以这里必须是可选，否则改内置角色的说明时会先被「请选择基础角色」拦住。
  base: z.string().trim().max(32, "基础角色标识过长").optional(),
  description: z.string().trim().max(160, "说明最多 160 个字符"),
});

type RoleValues = z.infer<typeof roleSchema>;

/** 新建默认从「玩家」继承：默认能力最小，越权风险也最小。 */
function buildRoleDefaults(role: RoleDefinition | null): RoleValues {
  return {
    key: role?.key ?? "",
    label: role?.label ?? "",
    base: role?.base ?? "player",
    description: role?.description ?? "",
  };
}

function RoleDialog({
  open,
  role,
  bases,
  permissions,
  onOpenChange,
}: {
  open: boolean;
  /** null = 新建；有值 = 编辑这个角色。 */
  role: RoleDefinition | null;
  /** 可选的基础角色（内置角色）：自建角色继承它们的默认能力。 */
  bases: RoleDefinition[];
  /** 权限目录：给模板勾选用的那张清单（与矩阵同一份，按目录过滤掉旧键）。 */
  permissions: PermissionItem[];
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const editing = role !== null;

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<RoleValues>({
    resolver: zodResolver(roleSchema),
    defaultValues: buildRoleDefaults(role),
    mode: "onSubmit",
  });

  /*
   * 模板只在本地勾格：templateKey 记选中的模板，
   * checkedPermissions 记「这一格要不要开」。保存时把这张表拼成整矩阵交给
   * 差集端点一次写入 —— 与角色抽屉的保存走同一条路径。
   */
  const [templateKey, setTemplateKey] = useState("");
  const [checkedPermissions, setCheckedPermissions] = useState<Record<string, boolean>>({});

  // 依赖只取原始值：角色接口每次重取都会换掉 role 对象引用，
  // 直接依赖 role 会在后台刷新时把正在输入的 key / 中文名冲掉。
  const defaults = useMemo(
    () => buildRoleDefaults(role),
    [role?.key, role?.label, role?.base, role?.description, role?.builtin],
  );

  useEffect(() => {
    if (open) reset(defaults);
    // 只在打开 / 换角色时重置：后台刷新不该冲掉正在输入的 key / 中文名
  }, [open, defaults, reset]);

  /**
   * 模板清单：只在新建时拉（编辑角色不套模板）。
   * retry:false —— 接口没上线（旧后端 404）时不该让弹窗卡三圈，本地兜底已经能用。
   */
  const templatesQuery = useQuery({
    queryKey: TEMPLATES_KEY,
    queryFn: async () => normalizeRoleTemplates(await api.get<unknown>("/admin/role-templates")),
    retry: false,
    staleTime: 5 * 60_000,
    enabled: open && !editing,
  });

  // 后端把模板删空 / 接口没上线时都退到本地兜底：模板栏不能凭空消失。
  const templates = templatesQuery.data?.length ? templatesQuery.data : FALLBACK_ROLE_TEMPLATES;

  // 换一条角色 / 关掉再打开：模板与本地勾选都清掉，别把上一个角色的勾带过去。
  useEffect(() => {
    if (!open) return;
    setTemplateKey("");
    setCheckedPermissions({});
  }, [open, role?.key]);

  /** 选模板：按模板给出的权限键整表重置本地勾选；选「不使用模板」清空（= 全部继承默认）。 */
  const applyTemplate = (nextKey: string) => {
    setTemplateKey(nextKey);
    const template = templates.find((item) => item.key === nextKey);
    if (!template) {
      setCheckedPermissions({});
      return;
    }
    // v33 · E-3：模板自带建议继承的内置角色——填进 base 下拉（可改），
    // 省掉「套完模板再去想选谁当基础」这一步；base 为空（旧回包）不动表单。
    const suggested = template.base.trim().toLowerCase();
    if (suggested) setValue("base", suggested);
    const granted = new Set(template.permissions);
    const next: Record<string, boolean> = {};
    // 只给目录里真实存在的键落勾：模板里写错的旧键在矩阵里没有格子，
    // 留着只会在保存差集里多出一格没来由的显式覆盖。
    for (const item of permissions) next[item.key] = granted.has(item.key);
    setCheckedPermissions(next);
  };

  const togglePermission = (key: string) => {
    setCheckedPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const checkedCount = permissions.filter((item) => checkedPermissions[item.key] === true).length;

  /** 按后端给的分组归组（与矩阵同一个口径），模板清单不另排顺序。 */
  const templateGroups = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const item of permissions) {
      const group = (item.group ?? "").trim() || "其它";
      const items = map.get(group);
      if (items) items.push(item);
      else map.set(group, [item]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [permissions]);

  const mutation = useMutation({
    mutationFn: async (values: RoleValues): Promise<RoleSaveResult> => {
      const label = values.label.trim();
      const description = values.description.trim();
      // 内置角色的基础选择框是 disabled，RHF 会把它从提交值里摘掉：退回角色自身的 base。
      const base = (values.base ?? "").trim() || role?.base || "player";
      if (role) {
        const body: Record<string, unknown> = { label, description };
        // v33 · C6：内置角色的定义行也落库了，改了基础角色就提交 ——
        // 默认矩阵跟着 base 走，逐格覆盖继续生效。
        if (base !== role.base) body.base = base;
        await api.patch<unknown>(`/admin/roles/${encodeURIComponent(role.key)}`, body);
        return { patched: 0, failed: 0, firstError: "" };
      }

      const key = (values.key ?? "").trim().toLowerCase();
      await api.post<unknown>("/admin/roles", { key, label, base, description });

      /*
       * 模板只决定「一开始勾哪几格」：POST 建完角色后，把勾好的整张表交给
       * PUT /admin/roles/:key/permissions 一次差集写入 —— 与角色抽屉的保存同一条路径。
       * 后端 rolePermissionDiff 语义：与 base 默认相同的格回收覆盖行，
       * true 对默认 false 写 true，false 对默认 true 写显式 false，相同则删。
       *
       * 为什么不再逐格 PATCH：模板权限大多 base 默认就有，按「与 base 列不同的格」
       * diff 后几乎全被跳过，新角色的生效矩阵退回 base 全量默认，运营只能逐格取消；
       * 整矩阵差集把「勾成什么样」一次写死，与默认相同的格自动回收。
       *
       * 不选模板（templateKey 为空）= 纯继承 base，一格都不用发。
       */
      let patched = 0;
      let failed = 0;
      let firstError = "";
      if (templateKey) {
        // 权限目录里每一格都给显式目标值：勾上 = true，取消（含没勾过）= false。
        const target: Record<string, boolean> = {};
        for (const item of permissions) target[item.key] = checkedPermissions[item.key] === true;
        try {
          const raw = await api.put<unknown>(
            `/admin/roles/${encodeURIComponent(key)}/permissions`,
            { permissions: target },
          );
          // 回包与详情同形状 {role, basePermissions, permissions}：
          // 防御性取 role.overrideCount（差集后 role_permissions 的覆盖行数）；
          // 拿不到就当 0，不为提示语里的数字再报一次错。
          if (
            isRecord(raw) &&
            isRecord(raw.role) &&
            typeof raw.role.overrideCount === "number" &&
            Number.isFinite(raw.role.overrideCount)
          ) {
            patched = raw.role.overrideCount;
          }
        } catch (error) {
          // PUT 失败时角色本体已经建好（POST 成功）：矩阵没写进去，
          // 记 1 格失败 + 错误原文，onSuccess 里提示去矩阵或角色抽屉补勾。
          failed = 1;
          firstError = (error as Error)?.message || "保存失败";
        }
      }
      return { patched, failed, firstError };
    },
    onSuccess: (result, values) => {
      const label = values.label.trim();
      if (role) {
        toast.success(`角色「${label}」已更新`, {
          description: "矩阵列会按新配置重新渲染。",
        });
      } else if (result.failed > 0) {
        toast.warning(`角色「${label}」已创建，但权限矩阵没写进去`, {
          description: `${result.firstError}；去权限矩阵或角色抽屉补勾即可，角色本身已经建好。`,
          duration: 12_000,
        });
      } else if (result.patched > 0) {
        toast.success(`角色「${label}」已创建`, {
          description: `模板的 ${result.patched} 格权限已按差集写入矩阵。`,
        });
      } else {
        toast.success(`角色「${label}」已创建`, {
          description: "权限与基础角色默认一致；新角色会出现在权限矩阵最右列。",
        });
      }
      // 角色表与矩阵分属两把键：角色改名 / 新建 / 整矩阵差集写入都会改变列，两个都要失效。
      void queryClient.invalidateQueries({ queryKey: ROLES_KEY });
      void queryClient.invalidateQueries({ queryKey: PERMISSIONS_KEY });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || (role ? "保存角色失败" : "创建角色失败"));
    },
  });

  const onSubmit = handleSubmit((values) => mutation.mutate(values));
  const pending = mutation.isPending;
  // 编辑时排除自己：内置角色 v33 · C6 起也能换基础（改了默认矩阵跟着走）。
  const baseOptions = bases.filter((item) => item.key !== role?.key);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={role ? "编辑角色" : "新建角色"}
      description={
        role
          ? "中文名、继承的基础角色与说明都可以改；内置角色自 v33 起也落库可编辑，改动写入审计。"
          : "自建角色会继承一个基础角色的默认能力；选「合作方 / 主播 / 裁判」模板可先套一组权限，保存时整矩阵按差集一次写入。"
      }
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="role-form" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {pending ? "保存中" : role ? "保存角色" : "创建角色"}
          </Button>
        </>
      }
    >
      <form id="role-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="role-key">
              角色 key <span className="text-ember">*</span>
            </Label>
            <Input
              id="role-key"
              maxLength={32}
              autoComplete="off"
              placeholder="例：caster / partner"
              disabled={editing}
              className="font-mono lowercase"
              {...register("key")}
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              {editing ? "key 建好后不可改：URL 与用户表都按它索引" : "2-32 位小写字母 / 数字 / 下划线"}
            </p>
            <FieldError>{errors.key?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="role-label">
              中文名 <span className="text-ember">*</span>
            </Label>
            <Input
              id="role-label"
              maxLength={32}
              autoComplete="off"
              placeholder="例：赛事解说"
              {...register("label")}
            />
            <FieldError>{errors.label?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="role-base">基础角色</Label>
          <Select id="role-base" {...register("base")}>
            {baseOptions.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label} · {item.key}
              </option>
            ))}
          </Select>
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            继承基础角色的默认能力；逐格覆盖仍按 role_permissions 生效（内置角色也可换）
          </p>
          <FieldError>{errors.base?.message}</FieldError>
        </Field>

        {/* 模板只在新建时给：编辑角色已经有一整套覆盖，套模板会把它整列冲掉 */}
        {!editing ? (
          <Field>
            <Label htmlFor="role-template" className="inline-flex items-center gap-1.5">
              <LayoutTemplate className="h-3 w-3" />
              模板
            </Label>
            <Select
              id="role-template"
              value={templateKey}
              onChange={(event) => applyTemplate(event.target.value)}
              disabled={pending}
            >
              <option value="">不使用模板（继承基础角色）</option>
              {templates.map((template) => (
                <option key={template.key} value={template.key}>
                  {template.label}
                  {template.description ? ` · ${template.description}` : ""}
                </option>
              ))}
            </Select>
            <p className="mt-1 font-mono text-[11px] leading-relaxed tracking-[0.14em] text-muted/70">
              {templateKey
                ? "选中模板会自动勾选下面的格子；保存时按差集写入矩阵，之后仍可在矩阵或角色抽屉里改"
                : "合作方 / 主播 / 裁判：选中后自动勾选对应权限，可再单独调"}
            </p>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted/50">
              {templatesQuery.isError
                ? "模板接口没上线：使用本地兜底（合作方 / 主播 / 裁判）"
                : templatesQuery.isLoading
                  ? "模板读取中 · 先按本地兜底渲染"
                  : `GET /api/admin/role-templates · ${templates.length} 个模板`}
            </p>
          </Field>
        ) : null}

        {/* 选中模板后把整张权限清单摊开：默认已按模板勾好，运营可以逐格取消 */}
        {!editing && templateKey ? (
          <div className="border border-line bg-void/30">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                <ListChecks className="h-3 w-3" />
                模板权限（可再调整）
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted">
                已勾 {checkedCount} 项
              </span>
            </div>

            <div className="max-h-56 space-y-2 overflow-y-auto px-3 py-2.5">
              {templateGroups.map((group) => (
                <div key={group.name}>
                  <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ember/80">
                    {group.name}
                  </div>
                  <div className="mt-1 grid gap-1 sm:grid-cols-2">
                    {group.items.map((item) => {
                      const checked = checkedPermissions[item.key] === true;
                      return (
                        <label
                          key={item.key}
                          className={cn(
                            "flex cursor-pointer items-start gap-1.5 border px-2 py-1 transition-colors",
                            checked
                              ? "border-ember/40 bg-ember/[0.06]"
                              : "border-line bg-panel-2/30",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePermission(item.key)}
                            disabled={pending}
                            className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-[12px] text-ink">
                              {item.label || item.key}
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

            <p className="border-t border-line/70 px-3 py-2 text-[11px] leading-relaxed text-muted">
              勾上 = 打开，取消 = 关掉；保存时整矩阵按差集写入 ——
              与基础角色默认相同的格自动回收覆盖行，保存后仍可在矩阵 / 角色抽屉里改。
            </p>
          </div>
        ) : null}

        <Field>
          <Label htmlFor="role-description">说明</Label>
          <Textarea
            id="role-description"
            rows={2}
            maxLength={160}
            placeholder="这个角色在后台负责什么，可留空"
            className="min-h-16"
            {...register("description")}
          />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <div className="flex items-start gap-2 border border-line bg-void/40 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ion" />
          <span>
            新建与删除都会写入审计流水；角色的进出人群由「用户管理」页改，本页只管能力。
          </span>
        </div>
      </form>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 删除角色                                                                    */
/* -------------------------------------------------------------------------- */

function DeleteRoleDialog({
  role,
  open,
  onOpenChange,
}: {
  role: RoleDefinition | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (key: string) => api.del<unknown>(`/admin/roles/${encodeURIComponent(key)}`),
    onSuccess: () => {
      toast.success(`角色「${role?.label ?? ""}」已${role?.builtin ? "归档" : "删除"}`, {
        description: role?.builtin
          ? "内置角色写入墓碑：从列表与矩阵消失，重启补种不会复活。"
          : "已是该角色的用户需要尽快调回内置角色。",
      });
      void queryClient.invalidateQueries({ queryKey: ROLES_KEY });
      void queryClient.invalidateQueries({ queryKey: PERMISSIONS_KEY });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "删除角色失败");
    },
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="删除角色"
      description={role ? `${role.label} · ${role.key}` : undefined}
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !role}
            onClick={() => {
              if (role) mutation.mutate(role.key);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : role?.builtin ? "归档角色" : "删除角色"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px] leading-relaxed text-muted">
        {role?.builtin ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              这是内置角色：删除写墓碑（deleted_at），权限覆盖一起清掉；
              下次启动补种不会把它填回来。要恢复，直接删库里的墓碑行再重启。
            </span>
          </p>
        ) : (
          <p className="flex items-start gap-2 border border-ember/40 bg-ember/5 px-3.5 py-2.5 text-ember">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              删除后这一列权限与它的覆盖记录一起消失，不可撤销；
              仍有用户挂着这个角色时后端会直接拒绝（409），要先把他们调回内置角色。
            </span>
          </p>
        )}
        {role && role.userCount > 0 ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              还有 <span className="font-mono tabular-nums">{role.userCount}</span> 个用户挂着这个角色：
              点删除会由后端拒绝（409），错误原文会直接显示，不做改写。
            </span>
          </p>
        ) : null}
        <p>
          只删角色，不删用户：账号本身、战队与报名记录都不受影响。变更会写入审计流水。
        </p>
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 角色抽屉（v33 · C7/C8）                                                       */
/*                                                                           */
/* 矩阵重设计的落点：矩阵回答「谁和谁差在哪」，抽屉回答「这一个角色到底有什么」。 */
/* 点矩阵列头 / 角色行进抽屉，一份「默认基准 + 当前生效」双矩阵摆在一起勾，     */
/* 保存走 PUT 整矩阵差集（与默认相同的格回收覆盖行），重置走 DELETE 一键回默认。 */
/* -------------------------------------------------------------------------- */

/** 页面开放登记（与后端 pageAccessDefs 同一张表）：角色抽屉与管理员名单
 *  都按它认 page.* 键——新页面要按人/按角色开关，在这里加一行。 */
const PAGE_ACCESS: { key: string; label: string; path: string }[] = [
  { key: "page.admins", label: "管理员页", path: "/admin/admins" },
];

function RoleDrawer({
  roleKey,
  permissions,
  open,
  onOpenChange,
}: {
  roleKey: string;
  /** 权限目录（与矩阵同一份）：抽屉按它渲染每一格与分组。 */
  permissions: PermissionItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();

  const detailQuery = useQuery({
    queryKey: roleDetailKey(roleKey),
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
  // 关闭抽屉清回 null，下次打开重新初始化。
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

  // 重置是两段确认：第一个点把按钮换成「确认重置」，第二个点才发 DELETE。
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    if (!open) setConfirmReset(false);
  }, [open]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ROLES_KEY });
    void queryClient.invalidateQueries({ queryKey: PERMISSIONS_KEY });
    void queryClient.invalidateQueries({ queryKey: roleDetailKey(roleKey) });
  };

  const saveMutation = useMutation({
    mutationFn: (next: Record<string, boolean>) =>
      api.put<unknown>(`/admin/roles/${encodeURIComponent(roleKey)}/permissions`, {
        permissions: next,
      }),
    onSuccess: () => {
      toast.success("角色权限已保存", {
        description: "按默认矩阵差集落库：与默认相同的格已回收覆盖行。",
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

  /** 与默认基准不同的格子数（草稿 vs 默认）。 */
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
  /** 页面开放的改动数：保存按钮也要认页面开关（它不在权限目录里）。 */
  const pageDirtyCells =
    detail && draft
      ? PAGE_ACCESS.filter(
          (page) => (draft[page.key] ?? true) !== (detail.permissions[page.key] ?? true),
        ).length
      : 0;
  const dirtyTotal = dirtyCells + pageDirtyCells;
  const dirty = dirtyTotal > 0;
  const busy = saveMutation.isPending || resetMutation.isPending;

  /** 分组：与矩阵同一口径（后端目录顺序，不重排）。 */
  const groups = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const item of permissions) {
      const group = (item.group ?? "").trim() || "其它";
      const items = map.get(group);
      if (items) items.push(item);
      else map.set(group, [item]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [permissions]);

  /** 已勾格子数：旧模板卡右上角那颗计数。 */
  const checkedCount = draft ? permissions.filter((item) => draft[item.key] === true).length : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`编辑角色 · ${detail?.role.label ?? roleKey}`}
      description="勾的是最终生效值；保存只落「与默认不同」的差集，重置一键回收全部覆盖。"
      className="max-w-xl"
      footer={
        <>
          <Button
            variant="ghost"
            type="button"
            disabled={!dirty || busy}
            onClick={() => {
              if (detail) setDraft({ ...detail.permissions });
            }}
          >
            放弃改动
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy || !detail}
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
            disabled={!dirty || busy}
            onClick={() => {
              if (draft) saveMutation.mutate(draft);
            }}
          >
            {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {saveMutation.isPending ? "保存中" : dirty ? `保存（${dirtyTotal} 格改动）` : "保存"}
          </Button>
        </>
      }
    >
      {detailQuery.isLoading ? (
        <SkeletonRows rows={8} />
      ) : detailQuery.isError || !detail || !draft ? (
        <ErrorBlock
          title="角色详情加载失败"
          message={(detailQuery.error as Error)?.message ?? "回包形状不对"}
          onRetry={() => void detailQuery.refetch()}
        />
      ) : (
        <div className="space-y-4">
          {/* 角色身份行：旧表单提示的排法——一行 mono 小字，不再画盒子 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-mono text-[13px] normal-case text-ink">{detail.role.key}</span>
              <Badge tone={detail.role.builtin ? "muted" : "flare"}>
                {detail.role.builtin ? "内置" : "自建"}
              </Badge>
            </span>
            <span>
              等级 <span className="text-ink">{detail.role.rank || "——"}</span>
            </span>
            <span>
              继承 <span className="text-ink">{detail.role.base || "——"}</span>
            </span>
            <span>
              用户 <span className="text-ink">{detail.role.userCount}</span>
            </span>
            <span>
              覆盖 <span className="text-ink">{detail.role.overrideCount}</span> 格
            </span>
            <span className="ml-auto">
              与默认不同 <span className="text-ember">{changedVsDefault}</span> / {permissions.length} 格
            </span>
          </div>

          {detail.role.description ? (
            <p className="text-[12px] leading-relaxed text-muted">{detail.role.description}</p>
          ) : null}

          {/* 页面开放：旧模板卡同款壳。page.* 的角色级开关——这里关掉，
              该角色全族人都进不去对应页面；个人可在「管理员」名单的权限
              抽屉里单独开回（个人层压角色层）。 */}
          <div className="border border-line bg-void/30">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                <ListChecks className="h-3 w-3" />
                页面开放
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted">默认开放 · 个人覆盖优先</span>
            </div>

            <div className="space-y-2 px-3 py-2.5">
              {PAGE_ACCESS.map((page) => {
                const checked = draft[page.key] ?? true;
                return (
                  <label
                    key={page.key}
                    className={cn(
                      "flex cursor-pointer items-start gap-1.5 border px-2 py-1 transition-colors",
                      checked ? "border-ember/40 bg-ember/[0.06]" : "border-line bg-panel-2/30",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setDraft((prev) => (prev ? { ...prev, [page.key]: !prev[page.key] } : prev))
                      }
                      disabled={busy}
                      className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1">
                        <span className="block truncate text-[12px] text-ink">{page.label}</span>
                        {!checked ? (
                          <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.12em] text-warning">
                            关闭
                          </span>
                        ) : null}
                      </span>
                      <span className="block truncate font-mono text-[10px] tracking-[0.08em] text-muted/80">
                        {page.path} · {page.key}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>

            <p className="border-t border-line/70 px-3 py-2 text-[11px] leading-relaxed text-muted">
              角色级开关：关掉后该角色全族进不去对应页面；个人可在「管理员」名单的抽屉里单独开回。
            </p>
          </div>

          {/* 权限清单：旧模板卡同款壳——逐格勾选 + 「≠ 默认」标记 */}
          <div className="border border-line bg-void/30">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                <ListChecks className="h-3 w-3" />
                角色权限（可再调整）
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted">已勾 {checkedCount} 项</span>
            </div>

            <div className="max-h-[46vh] space-y-2 overflow-y-auto px-3 py-2.5">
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
                            checked ? "border-ember/40 bg-ember/[0.06]" : "border-line bg-panel-2/30",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setDraft((prev) => (prev ? { ...prev, [item.key]: !prev[item.key] } : prev))
                            }
                            disabled={busy}
                            className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--accent)]"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1">
                              <span className="block truncate text-[12px] text-ink">
                                {item.label || item.key}
                              </span>
                              {offDefault ? (
                                <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.12em] text-warning" title="与基础角色默认矩阵不同">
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

            <p className="border-t border-line/70 px-3 py-2 text-[11px] leading-relaxed text-muted">
              只保存「与默认不同」的格：勾上 = 打开，取消 = 关掉；重置一键回收该角色全部覆盖行。
            </p>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Permissions() {
  const [query, setQuery] = useState("");
  const [roleDialog, setRoleDialog] = useState<
    { mode: "create" } | { mode: "edit"; role: RoleDefinition } | null
  >(null);
  const [deletingRole, setDeletingRole] = useState<RoleDefinition | null>(null);
  // 角色抽屉（v33 · C7）：矩阵列头与角色行点进来，编辑这一个角色的全部格子。
  const [drawerRole, setDrawerRole] = useState<RoleDefinition | null>(null);

  const rolesQuery = useQuery({
    queryKey: ROLES_KEY,
    queryFn: async () => normalizeRoleDefinitions(await api.get<unknown>("/admin/roles")),
    // 旧后端没有 /admin/roles：404 / 403 重试也没用，直接退到矩阵里的角色列。
    retry: false,
    staleTime: 30_000,
  });

  const permissionsQuery = useQuery({
    queryKey: PERMISSIONS_KEY,
    queryFn: async () => normalizePermissions(await api.get<unknown>("/admin/permissions")),
    // 403 重试也没用，只会让「仅超级管理员」的提示晚出现几秒。
    retry: false,
    staleTime: 30_000,
  });

  const payload = permissionsQuery.data;
  const permissions = payload?.permissions ?? EMPTY_PERMISSIONS;
  const matrix = payload?.matrix ?? EMPTY_MATRIX;

  /**
   * 角色列：角色表（/admin/roles）优先，读不到才退到权限回包。
   *
   * 为什么还要看矩阵的键：后端可能「先给矩阵、后补角色表」，
   * 只认角色表会让自建角色在矩阵里没有列，权限根本勾不到；
   * 反过来只认矩阵也会丢掉「还没有任何权限覆盖」的新角色。
   */
  const roles = useMemo<RoleDefinition[]>(() => {
    const out: RoleDefinition[] = [];
    const seen = new Set<string>();
    const push = (role: RoleDefinition) => {
      if (!role.key || seen.has(role.key)) return;
      seen.add(role.key);
      out.push(role);
    };

    for (const role of rolesQuery.data ?? []) push(role);

    if (out.length === 0) {
      // 角色表读不到时，权限回包的 roles 也是同一形状（RoleView）：
      // 直接归一它，自建角色的 base / builtin 才不会丢。
      for (const role of normalizeRoleDefinitions(payload?.roles)) push(role);
    }

    for (const key of Object.keys(matrix)) {
      push({
        key,
        label: roleLabelOf(key),
        base: key,
        baseLabel: roleLabelOf(key),
        builtin: isBuiltinRoleKey(key),
        description: "",
        userCount: 0,
        rank: 0,
        overrideCount: 0,
      });
    }

    // 顺序按后端：内置在前、自建在后；矩阵兜底补进来的自建角色排在最后一段。
    return out;
  }, [rolesQuery.data, payload, matrix]);

  const columnOf = (roleKey: string) => matrix[roleKey] ?? {};

  /** 按后端给的分组顺序归组：顺序由后端定，前端不重排，避免和文档对不上。 */
  const groups = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const list = keyword
      ? permissions.filter(
          (item) =>
            item.key.toLowerCase().includes(keyword) ||
            item.label.toLowerCase().includes(keyword) ||
            (item.group ?? "").toLowerCase().includes(keyword),
        )
      : permissions;
    const map = new Map<string, PermissionItem[]>();
    for (const item of list) {
      const group = (item.group ?? "").trim() || "其它";
      const items = map.get(group);
      if (items) items.push(item);
      else map.set(group, [item]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [permissions, query]);

  const filteredCount = groups.reduce((sum, group) => sum + group.items.length, 0);
  const builtinCount = roles.filter((role) => role.builtin).length;
  const customCount = roles.length - builtinCount;

  const editableRoles = roles.filter((role) => !isLockedRole(role.key)).length;

  const enabledCount = useMemo(() => {
    let total = 0;
    for (const role of roles) {
      const column = matrix[role.key] ?? {};
      for (const item of permissions) {
        if (column[item.key] === true) total += 1;
      }
    }
    return total;
  }, [roles, matrix, permissions]);

  const totalCells = roles.length * permissions.length;

  const forbidden =
    permissionsQuery.error instanceof ApiError && permissionsQuery.error.status === 403;

  /** 基础角色候选：内置角色表；连角色表都读不到时用本地五角色兜底。 */
  const roleBases = useMemo<RoleDefinition[]>(() => {
    const builtin = roles.filter((role) => role.builtin);
    if (builtin.length > 0) return builtin;
    return ADMIN_ROLES.map((key) => ({
      key,
      label: roleLabel(key),
      base: key,
      baseLabel: roleLabel(key),
      builtin: true,
      description: "",
      userCount: 0,
      rank: 0,
      overrideCount: 0,
    }));
  }, [roles]);

  /** 角色接口不可用（旧后端 / 权限不足）：角色管理按钮全部禁用，矩阵仍然可勾。 */
  const roleApiMissing = rolesQuery.isError;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / permissions"
        title="权限矩阵"
        description="角色列从「角色」接口动态读取：内置五个之外，还可以自建主播 / 合作方等角色，再逐格勾选后台能力。"
        actions={
          <>
            <Badge tone="ember" title="改动会立刻影响所有后台角色">
              <TriangleAlert className="h-3 w-3" />
              危险
            </Badge>
            <Button
              variant="primary"
              size="sm"
              disabled={roleApiMissing}
              title={roleApiMissing ? "角色接口读不到：请确认后端已挂载 /admin/roles" : undefined}
              onClick={() => setRoleDialog({ mode: "create" })}
            >
              <Plus className="h-3.5 w-3.5" />
              新建角色
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void rolesQuery.refetch();
                void permissionsQuery.refetch();
              }}
              disabled={permissionsQuery.isFetching}
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (permissionsQuery.isFetching || rolesQuery.isFetching) && "animate-spin",
                )}
              />
              刷新矩阵
            </Button>
          </>
        }
        meta={
          <>
            <span>权限 {permissions.length} 项</span>
            <span>角色 {roles.length} 个</span>
            <span>
              已开启 {enabledCount}/{totalCells || 0}
            </span>
          </>
        }
      />

      {/* 这句话要一直摆在最上面：运营最怕的就是「改后台权限会不会把选手侧弄坏」 */}
      <div className="flex items-start gap-2.5 border border-ember/40 bg-ember/5 px-3.5 py-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
        <div className="min-w-0 text-[13px] leading-relaxed text-muted">
          <p className="text-ink">只影响后台可见与可操作，不改变选手侧。</p>
          <p>
            勾选决定某个角色能不能在后台看到并操作对应模块；前台报名、组队、跳点板等选手动作不受这里影响。
          </p>
          <p className="mt-1">
            超级管理员列固定开启且只读，避免在这里把自己锁死；其余角色逐格即时生效。
            自建角色先按「基础角色」的默认能力显示，第一次勾格会落成这个角色的显式值。
          </p>
        </div>
      </div>

      {/* 角色管理独立成一块：矩阵只展示列，改名 / 删除 / 新建都在这里，别混进表头 */}
      <Panel>
        <PanelHead
          title="角色"
          hint={`${roles.length} 个 · 自建 ${customCount}`}
          icon={KeyRound}
          actions={
            <Meta>
              内置 {builtinCount} 个 · 内置角色只读、不可删
            </Meta>
          }
        />

        {roleApiMissing ? (
          <p className="flex items-start gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              角色接口读不到（/admin/roles 未挂载或当前账号无权读取）：新建 / 编辑 / 删除已禁用，
              下面的矩阵列改用权限回包里的角色，格子仍然可以勾。
            </span>
          </p>
        ) : null}

        <TableWrap minWidth="min-w-[1000px]">
          <THead>
            <TH className="w-[19%]">角色</TH>
            <TH className="w-[15%]">基础角色</TH>
            <TH className="w-[5.5rem]">用户</TH>
            <TH className="w-[6.5rem]">类型</TH>
            <TH>说明</TH>
            <TH className="w-[10rem] text-right">操作</TH>
          </THead>
          <tbody>
            {roles.map((role) => {
              const baseText =
                role.base && role.base !== role.key
                  ? `${role.baseLabel || roleLabelOf(role.base)} · ${role.base}`
                  : role.builtin
                    ? "内置基础"
                    : "未设置";
              // v33 · C6：内置角色也允许删（墓碑归档）；自建角色即使还有用户
              // 也允许点：让后端 409 的原话直接呈现（本地数字可能已过期）。
              const deleteTitle = role.builtin
                ? `归档内置角色（写墓碑，重启补种不会复活）`
                : role.userCount > 0
                  ? `还有 ${role.userCount} 个用户使用该角色：删除会由后端 409 拒绝，提示原样展示`
                  : `删除 ${role.label}`;
              return (
                <TR key={role.key}>
                  <TD>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="truncate text-left text-[13px] font-medium text-ink transition-colors hover:text-ember"
                        title={`打开 ${role.label} 的权限抽屉`}
                        onClick={() => setDrawerRole(role)}
                      >
                        {role.label}
                      </button>
                      {role.rank > 0 ? (
                        <span
                          className="shrink-0 font-mono text-[10px] tabular-nums text-muted/70"
                          title="身份等级分（与后端等级闸门同一张表）"
                        >
                          L{role.rank}
                        </span>
                      ) : null}
                      {isLockedRole(role.key) ? (
                        <Lock className="h-3 w-3 shrink-0 text-muted/70" />
                      ) : null}
                    </div>
                    <span className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted/80">
                      {role.key}
                    </span>
                  </TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] text-muted">{baseText}</TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {role.userCount > 0 ? role.userCount : "——"}
                  </TD>
                  <TD>
                    <div className="flex items-center gap-1.5">
                      {role.builtin ? (
                        <Badge tone="muted">内置</Badge>
                      ) : (
                        <Badge tone="flare">自建</Badge>
                      )}
                      {role.overrideCount > 0 ? (
                        <span
                          className="font-mono text-[10px] tabular-nums text-warning/90"
                          title={`role_permissions 里有 ${role.overrideCount} 行覆盖`}
                        >
                          {role.overrideCount} 覆盖
                        </span>
                      ) : null}
                    </div>
                  </TD>
                  <TD className="max-w-[20rem] truncate text-[12px] text-muted">
                    {role.description || "——"}
                  </TD>
                  <TD>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 gap-1 px-2 text-[12px]"
                        title="打开权限抽屉（逐格编辑 + 批量保存 / 重置）"
                        aria-label={`打开角色 ${role.label} 的权限抽屉`}
                        disabled={roleApiMissing}
                        onClick={() => setDrawerRole(role)}
                      >
                        <ListChecks className="h-3.5 w-3.5" />
                        权限
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 gap-1 px-2 text-[12px]"
                        title={
                          role.builtin
                            ? "编辑中文名 / 基础角色 / 说明（v33 起内置角色也落库可编辑）"
                            : "编辑中文名 / 基础角色 / 说明"
                        }
                        aria-label={`编辑角色 ${role.label}`}
                        disabled={roleApiMissing}
                        onClick={() => setRoleDialog({ mode: "edit", role })}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        编辑
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                          "h-8 gap-1 px-2 text-[12px]",
                          "text-ember hover:bg-ember/10",
                        )}
                        title={deleteTitle}
                        aria-label={`删除角色 ${role.label}`}
                        disabled={roleApiMissing}
                        onClick={() => setDeletingRole(role)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {role.builtin ? "归档" : "删除"}
                      </Button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </TableWrap>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-4 py-2">
          <Meta>
            自建角色按基础角色的默认能力起步 · 仍有用户使用（409）时后端拒绝删除
          </Meta>
          <Meta>角色变更写入审计流水，可在「审计日志」复查</Meta>
        </div>
      </Panel>

      {permissionsQuery.isLoading ? (
        <Panel>
          <PanelHead title="权限矩阵" hint="loading" icon={ShieldCheck} />
          <SkeletonRows rows={10} />
        </Panel>
      ) : forbidden ? (
        <Panel>
          <div className="p-3">
            <EmptyBlock
              icon={ShieldAlert}
              title="需要有 permissions.manage 权限"
              hint="当前账号没有权限矩阵的读写权限。这条限制只作用于本页，其余后台页面仍按既有权限可用。"
              action={
                <Button size="sm" variant="outline" onClick={() => void permissionsQuery.refetch()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  重试
                </Button>
              }
            />
          </div>
        </Panel>
      ) : permissionsQuery.isError ? (
        <Panel>
          <div className="p-2">
            <ErrorBlock
              title="权限矩阵加载失败"
              message={(permissionsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void permissionsQuery.refetch()}
            />
          </div>
        </Panel>
      ) : permissions.length === 0 ? (
        <Panel>
          <div className="p-3">
            <EmptyBlock
              icon={ShieldCheck}
              title="还没有可配置的权限"
              hint="服务端没有返回权限清单：先确认后端已落权限目录，或稍后刷新。"
              action={
                <Button size="sm" variant="outline" onClick={() => void permissionsQuery.refetch()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  再拉一次
                </Button>
              }
            />
          </div>
        </Panel>
      ) : (
        <Panel>
          <PanelHead
            title="权限矩阵"
            hint={`${groups.length} 组 / ${permissions.length} 项`}
            icon={ShieldCheck}
            actions={<Meta>勾选即保存</Meta>}
          />

          {/* 细分键越来越多（报名 / 赛事 / 应用审核各一组），给一个过滤框比让人滚表找 key 快 */}
          <Toolbar>
            <ToolbarField label="筛选权限" htmlFor="perm-search" className="min-w-[14rem] flex-1 sm:max-w-sm">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <Input
                  id="perm-search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="按权限名 / key 过滤，例：applications.review"
                  aria-label="筛选权限"
                  className="h-9 pl-8 text-[13px]"
                />
              </div>
            </ToolbarField>

            {query ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setQuery("")}>
                清除筛选
              </Button>
            ) : null}

            <Meta className="ml-auto">
              显示 <span className="text-ink">{filteredCount}</span> / {permissions.length} 项
            </Meta>
          </Toolbar>

          {filteredCount === 0 ? (
            <div className="p-3">
              <EmptyBlock
                icon={Search}
                title="没有匹配的权限键"
                hint={`没有 key / 中文名命中「${query.trim()}」。换个关键词，或清掉筛选。`}
                action={
                  <Button size="sm" variant="outline" onClick={() => setQuery("")}>
                    清除筛选
                  </Button>
                }
              />
            </div>
          ) : (
            <TableWrap minWidth="min-w-[900px]">
              <THead>
                <TH className="w-[38%]">权限</TH>
                {roles.map((role) => {
                  const locked = isLockedRole(role.key);
                  return (
                    <TH key={role.key} className="w-[10rem] text-center">
                      {/* 列头即抽屉入口（v33 · C8）：矩阵看差异，抽屉改这一个角色 */}
                      <button
                        type="button"
                        className="mx-auto flex max-w-full flex-col items-center gap-0 px-1 py-0.5 text-center transition-colors hover:text-ember"
                        title={`打开 ${role.label} 的权限抽屉（批量保存 / 重置）`}
                        onClick={() => setDrawerRole(role)}
                      >
                        <span className="inline-flex items-center gap-1">
                          {locked ? <Lock className="h-3 w-3 text-muted/70" /> : null}
                          <span className={locked ? "text-muted" : undefined}>{role.label}</span>
                          {!role.builtin ? (
                            <Badge tone="flare" className="px-1 py-0 text-[10px] tracking-[0.08em]">
                              自建
                            </Badge>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block font-mono text-[10px] tracking-[0.12em] text-muted/60">
                          {role.key}
                        </span>
                        {!role.builtin ? (
                          <span
                            className="mt-0.5 block font-mono text-[10px] tracking-[0.08em] text-flare/70"
                            title={`默认能力继承「${role.baseLabel || roleLabelOf(role.base)}」，勾过的格子会覆盖默认`}
                          >
                            继承 {role.baseLabel || roleLabelOf(role.base)}
                          </span>
                        ) : null}
                      </button>
                    </TH>
                  );
                })}
              </THead>
              <tbody>
                {groups.map((group) => (
                  <Fragment key={group.name}>
                    {/* 分组行横跨整表：不拆面板，一眼能数完一组还剩几格没开 */}
                    <tr className="border-b border-line/60 bg-panel-2/40">
                      <td colSpan={1 + roles.length} className="px-3 py-1.5">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-ember/80">
                          <span className="h-2.5 w-[2px] bg-ember/70" />
                          {group.name}
                        </span>
                        <span className="ml-2 font-mono text-[11px] tracking-[0.12em] text-muted/70">
                          {group.items.length} 项
                        </span>
                      </td>
                    </tr>
                    {group.items.map((item) => (
                      <TR key={`${group.name}-${item.key}`}>
                        <TD>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium text-ink">
                              {item.label || item.key}
                            </div>
                            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted/80">
                              {item.key}
                            </div>
                          </div>
                        </TD>
                        {roles.map((role) => {
                          const locked = isLockedRole(role.key);
                          const column = columnOf(role.key);
                          return (
                            <TD key={role.key} className="text-center">
                              <PermCell
                                role={role.key}
                                roleName={role.label}
                                permission={item.key}
                                permissionLabel={item.label || item.key}
                                checked={locked || column[item.key] === true}
                                locked={locked}
                              />
                            </TD>
                          );
                        })}
                      </TR>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </TableWrap>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-4 py-2">
            <Meta>
              超管列只读 · 其余 <span className="text-ink">{editableRoles}</span> 个角色可改 ·
              点列头 / 角色名开权限抽屉
            </Meta>
            <Meta>改动写入审计流水，可在「审计日志」复查</Meta>
          </div>
        </Panel>
      )}

      <RoleDialog
        open={roleDialog !== null}
        role={roleDialog?.mode === "edit" ? roleDialog.role : null}
        bases={roleBases}
        permissions={permissions}
        onOpenChange={(open) => {
          if (!open) setRoleDialog(null);
        }}
      />

      <DeleteRoleDialog
        open={deletingRole !== null}
        role={deletingRole}
        onOpenChange={(open) => {
          if (!open) setDeletingRole(null);
        }}
      />

      {/* 角色抽屉（v33 · C7）：整矩阵编辑 + 差集保存 + 一键重置 */}
      <RoleDrawer
        roleKey={drawerRole?.key ?? ""}
        permissions={permissions}
        open={drawerRole !== null}
        onOpenChange={(open) => {
          if (!open) setDrawerRole(null);
        }}
      />
    </div>
  );
}

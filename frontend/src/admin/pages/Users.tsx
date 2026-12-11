import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TeamView } from "@/lib/types";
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
  roleLabel,
  type AdminRole,
} from "../components/roles";

/**
 * 后台用户行：后端 v11 的 /admin/users 回包字段。
 * teamName / teamTag 是可选增强字段，缺省时用 /admin/teams 现算的战队列兜底。
 */
interface AdminUserRow {
  id: string;
  username: string;
  email: string;
  role: string;
  eaId: string;
  rankTier: string;
  rankRp: number;
  preferredRoles?: string[] | null;
  avatarUrl?: string;
  bio?: string;
  createdAt: string;
  teamName?: string;
  teamTag?: string;
}

function RoleBadge({ role }: { role: unknown }) {
  const value = normalizeRole(role);
  return (
    <Badge tone={ROLE_TONES[value]} title={ROLE_HINTS[value]}>
      {ROLE_LABELS[value]}
    </Badge>
  );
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
  rankTier: z.string().trim().max(32, "段位最多 32 个字符"),
  rankRp: z
    .number({ invalid_type_error: "请填写 RP" })
    .int("RP 必须是整数")
    .min(0, "RP 不能为负数")
    .max(100000, "RP 最多 100000"),
  role: z.enum(["admin", "maintainer", "organizer", "captain", "player"]),
});

type EditUserValues = z.infer<typeof editUserSchema>;

function buildUserDefaults(user: AdminUserRow | null): EditUserValues {
  return {
    username: user?.username ?? "",
    email: user?.email ?? "",
    eaId: user?.eaId ?? "",
    rankTier: user?.rankTier ?? "",
    rankRp: user?.rankRp ?? 0,
    role: normalizeRole(user?.role),
  };
}

function EditUserDialog({
  user,
  open,
  onOpenChange,
  canEditRole,
  isSelf,
}: {
  user: AdminUserRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEditRole: boolean;
  isSelf: boolean;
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
      rankTier: values.rankTier.trim(),
      rankRp: values.rankRp,
    };
    // maintainer 传 role 会 403，所以只有超级管理员才带这一项
    if (canEditRole && !isSelf) payload.role = values.role;
    mutation.mutate({ id: user.id, payload });
  });

  const pending = mutation.isPending;
  const role = watch("role");

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑用户"
      description={user ? `${user.username} · ${user.id.slice(0, 8)}` : undefined}
      className="max-w-xl"
      footer={
        <>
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

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="eu-tier">段位</Label>
            <Input id="eu-tier" maxLength={32} placeholder="例如 钻石 II" {...register("rankTier")} />
            <FieldError>{errors.rankTier?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="eu-rp">段位 RP</Label>
            <Input
              id="eu-rp"
              type="number"
              min={0}
              max={100000}
              className="font-mono tabular-nums"
              {...register("rankRp", { valueAsNumber: true })}
            />
            <FieldError>{errors.rankRp?.message}</FieldError>
          </Field>
        </div>

        <Field>
          <Label htmlFor="eu-role">角色</Label>
          <Select id="eu-role" disabled={lockRole} {...register("role")}>
            {ADMIN_ROLES.map((value) => (
              <option key={value} value={value}>
                {ROLE_LABELS[value]} · {value}
              </option>
            ))}
          </Select>
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {isSelf
              ? "不能修改自己的角色"
              : canEditRole
                ? ROLE_HINTS[role as AdminRole]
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
              {user?.email || "无邮箱"} · {user ? roleLabel(user.role) : "——"}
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
/* 列表页                                                                      */
/* -------------------------------------------------------------------------- */

export default function Users() {
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const myRole = normalizeRole(me?.role);
  const superAdmin = isSuperAdmin(myRole);

  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleting, setDeleting] = useState<AdminUserRow | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const usersQuery = useQuery({
    queryKey: qk.admin("users", keyword),
    queryFn: () =>
      api.get<{ items: AdminUserRow[] }>(
        `/admin/users${keyword ? `?q=${encodeURIComponent(keyword)}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  // 战队归属：老接口不带 teamName，这里用战队名册现算一张 userId → 战队 的表兜底
  const teamsQuery = useQuery({
    queryKey: qk.admin("teams", "user-map"),
    queryFn: () => api.get<{ items: TeamView[] }>("/admin/teams?limit=200"),
    staleTime: 60_000,
  });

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
    () => (roleFilter === "all" ? users : users.filter((user) => normalizeRole(user.role) === roleFilter)),
    [users, roleFilter],
  );

  const admins = users.filter((user) => normalizeRole(user.role) === "admin").length;
  const staff = users.filter((user) => normalizeRole(user.role) === "maintainer").length;
  const filtersActive = keyword !== "" || roleFilter !== "all";

  const resetFilters = () => {
    setSearch("");
    setRoleFilter("all");
  };

  const openEdit = (user: AdminUserRow) => {
    setEditing(user);
    setEditOpen(true);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / users"
        title="用户管理"
        description="按用户名 / 邮箱 / EA ID 检索，编辑资料与角色；角色共 5 档，改角色与删用户仅超级管理员可做。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{users.length}</span> 人 · 超管{" "}
              <span className="text-ink">{admins}</span> · 维护{" "}
              <span className="text-ink">{staff}</span>
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void usersQuery.refetch()}
              disabled={usersQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", usersQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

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

          <ToolbarField label="角色" htmlFor="user-role" className="w-32">
            <Select
              id="user-role"
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="all">全部</option>
              {ADMIN_ROLES.map((value) => (
                <option key={value} value={value}>
                  {ROLE_LABELS[value]}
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
                  ? "换个关键词，或把角色筛选清掉试试。"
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
              <TH className="w-[18%]">用户名</TH>
              <TH className="w-[16%]">邮箱</TH>
              <TH className="w-[8rem]">角色</TH>
              <TH className="w-[8rem]">段位</TH>
              <TH className="w-[10rem]">战队</TH>
              <TH className="w-[8rem]">EA ID</TH>
              <TH className="w-[8.5rem] max-[1365px]:hidden">创建时间</TH>
              <TH className="w-[6.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {filtered.map((user) => {
                const isSelf = me?.id === user.id;
                const role = normalizeRole(user.role);
                const team = teamByUser.get(user.id);
                const teamName = user.teamName || team?.name || "";
                const teamTag = user.teamTag || team?.tag || "";
                return (
                  <TR key={user.id}>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={user.avatarUrl} name={user.username} size="xs" />
                        <span className="truncate font-medium text-ink">{user.username}</span>
                        {isSelf ? <Badge tone="ion">你</Badge> : null}
                      </div>
                    </TD>
                    <TD className="max-w-[13rem] truncate text-muted">{user.email || "——"}</TD>
                    <TD>
                      <RoleBadge role={role} />
                    </TD>
                    <TD className="whitespace-nowrap">
                      <span className="text-ink">{user.rankTier || "未定级"}</span>
                      {user.rankRp > 0 ? (
                        <span className="ml-1.5 font-mono text-[11px] tabular-nums text-muted">
                          {user.rankRp.toLocaleString("en-US")} RP
                        </span>
                      ) : null}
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
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(user.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-0.5">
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

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            PATCH /api/admin/users/:id · 超级管理员 {admins} 人
            {superAdmin ? " · 删除仅超管可见" : " · 维护员只读角色"}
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
        onOpenChange={(open) => {
          setEditOpen(open);
          if (!open) setEditing(null);
        }}
      />

      <DeleteUserDialog
        open={deleting !== null}
        user={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      />
    </div>
  );
}

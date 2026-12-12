import { Fragment, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
} from "../components/AdminKit";
import { roleLabel } from "../components/roles";

/* -------------------------------------------------------------------------- */
/* 接口形状                                                                    */
/*   GET  /api/admin/permissions → { roles, permissions, matrix }              */
/*   PATCH /api/admin/permissions { role, permission, allowed }                */
/* -------------------------------------------------------------------------- */

interface PermissionRole {
  value: string;
  label: string;
}

/**
 * 角色列表同时接受两种形状：
 *   - 后端现在回的是 ["admin", ...] 纯字符串（见 httpapi/permission_handlers.go）；
 *   - 契约里写的是 [{ value, label }]。
 * 两种都收，接线换形状时这一页不会先白屏。
 */
type RawPermissionRole = string | { value?: string; label?: string };

interface PermissionItem {
  key: string;
  label: string;
  group: string;
}

interface PermissionsPayload {
  roles: RawPermissionRole[];
  permissions: PermissionItem[];
  /** matrix[role][permission] = 是否开启；缺格子按「未开启」处理。 */
  matrix: Record<string, Record<string, boolean>>;
}

const PERMISSIONS_KEY = qk.admin("permissions");

/**
 * 超管列只读：它永远拥有一切能力。
 * 让这一列可点等于给自己留一个「把超管也锁在后台外面」的按钮，
 * 所以前端直接禁用，服务端也不接受对 admin 的改写。
 */
function isLockedRole(value: string): boolean {
  return value.trim().toLowerCase() === "admin";
}

/**
 * 单格 checkbox：乐观更新 + 失败只回滚这一格。
 *
 * 为什么不用一个整表的 mutation：同一屏里运营常常连着勾好几格，
 * 整表快照回滚会把「前一次已经保存成功」的改动一起抹掉；
 * 每个格子各持一份快照，谁的请求失败就退谁那一格。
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
        toast.error("仅超级管理员可修改权限");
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

export default function Permissions() {
  const permissionsQuery = useQuery({
    queryKey: PERMISSIONS_KEY,
    queryFn: () => api.get<PermissionsPayload>("/admin/permissions"),
    // 403 重试也没用，只会让「仅超级管理员」的提示晚出现几秒。
    retry: false,
    staleTime: 30_000,
  });

  const payload = permissionsQuery.data;
  const permissions = payload?.permissions ?? [];
  const matrix = payload?.matrix ?? {};

  /**
   * 角色列：按后端顺序渲染，中文名优先后端给的 label，缺了用本地角色字典兜底。
   * roles 为空时退而从 matrix 的键取 —— 只回矩阵不回表头的老形状也能用。
   */
  const roles = useMemo<PermissionRole[]>(() => {
    const raw: RawPermissionRole[] = payload?.roles?.length
      ? payload.roles
      : Object.keys(payload?.matrix ?? {});
    const seen = new Set<string>();
    const out: PermissionRole[] = [];
    for (const entry of raw) {
      const value = (typeof entry === "string" ? entry : (entry?.value ?? "")).trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const label =
        typeof entry === "string"
          ? roleLabel(value)
          : entry?.label?.trim() || roleLabel(value);
      out.push({ value, label });
    }
    return out;
  }, [payload]);

  /** 按后端给的分组顺序归组：顺序由后端定，前端不重排，避免和文档对不上。 */
  const groups = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const item of permissions) {
      const group = (item.group ?? "").trim() || "其它";
      const list = map.get(group);
      if (list) list.push(item);
      else map.set(group, [item]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [permissions]);

  const editableRoles = roles.filter((role) => !isLockedRole(role.value)).length;

  const enabledCount = useMemo(() => {
    let total = 0;
    for (const role of roles) {
      for (const item of permissions) {
        if (isLockedRole(role.value) || matrix[role.value]?.[item.key] === true) total += 1;
      }
    }
    return total;
  }, [roles, permissions, matrix]);

  const totalCells = roles.length * permissions.length;

  const forbidden =
    permissionsQuery.error instanceof ApiError && permissionsQuery.error.status === 403;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / permissions"
        title="权限矩阵"
        description="按角色勾选后台能力，点一下即写入服务端。改错会把对应角色挡在后台外面。"
        actions={
          <>
            <Badge tone="ember" title="改动会立刻影响所有后台角色">
              <TriangleAlert className="h-3 w-3" />
              危险
            </Badge>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void permissionsQuery.refetch()}
              disabled={permissionsQuery.isFetching}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", permissionsQuery.isFetching && "animate-spin")}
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
            超级管理员列固定开启且只读，避免在这里把自己锁死；其余角色逐格即时生效，刷新后按服务端矩阵显示。
          </p>
        </div>
      </div>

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
              title="仅超级管理员可修改权限"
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
          <TableWrap minWidth="min-w-[900px]">
            <THead>
              <TH className="w-[38%]">权限</TH>
              {roles.map((role) => {
                const locked = isLockedRole(role.value);
                return (
                  <TH key={role.value} className="w-[10rem] text-center">
                    <span className="inline-flex items-center gap-1">
                      {locked ? <Lock className="h-3 w-3 text-muted/70" /> : null}
                      <span className={locked ? "text-muted" : undefined}>
                        {role.label || roleLabel(role.value)}
                      </span>
                    </span>
                    <span className="mt-0.5 block font-mono text-[10px] tracking-[0.12em] text-muted/60">
                      {role.value}
                    </span>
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
                        const locked = isLockedRole(role.value);
                        return (
                          <TD key={role.value} className="text-center">
                            <PermCell
                              role={role.value}
                              roleName={role.label || roleLabel(role.value)}
                              permission={item.key}
                              permissionLabel={item.label || item.key}
                              checked={
                                locked || matrix[role.value]?.[item.key] === true
                              }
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
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-4 py-2">
            <Meta>
              超管列只读 · 其余 <span className="text-ink">{editableRoles}</span> 个角色可改
            </Meta>
            <Meta>改动写入审计流水，可在「审计日志」复查</Meta>
          </div>
        </Panel>
      )}
    </div>
  );
}

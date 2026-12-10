import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { RefreshCw, Search, ShieldCheck, ShieldOff, UsersRound } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { User, UserRole } from "@/lib/types";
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

function RoleBadge({ role }: { role: UserRole }) {
  return role === "admin" ? <Badge tone="ember">管理员</Badge> : <Badge tone="muted">玩家</Badge>;
}

export default function Users() {
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user);

  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const usersQuery = useQuery({
    queryKey: qk.admin("users", keyword),
    queryFn: () =>
      api.get<{ items: User[] }>(
        `/admin/users${keyword ? `?q=${encodeURIComponent(keyword)}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: UserRole }) =>
      api.patch<User>(`/admin/users/${id}`, { role }),
    onSuccess: (user) => {
      toast.success(
        `${user.username} 已设为${user.role === "admin" ? "管理员" : "普通玩家"}`,
      );
      void queryClient.invalidateQueries({ queryKey: qk.admin("users") });
      void queryClient.invalidateQueries({ queryKey: qk.admin("users", keyword) });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const users = usersQuery.data?.items ?? [];
  const pendingId = roleMutation.isPending ? roleMutation.variables?.id : undefined;
  const admins = users.filter((user) => user.role === "admin").length;

  const toggleRole = (user: User) => {
    if (me?.id === user.id) {
      toast.error("不能修改自己的角色");
      return;
    }
    roleMutation.mutate({ id: user.id, role: user.role === "admin" ? "player" : "admin" });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / users"
        title="用户管理"
        description="按用户名 / 邮箱 / EA ID 检索，可授予或回收管理员权限；角色变更写入审计流水。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{users.length}</span> 人 · 管理员{" "}
              <span className="text-ink">{admins}</span>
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
          {keyword ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setSearch("")}>
              清除筛选
            </Button>
          ) : null}
          <Meta className="ml-auto">
            命中 <span className="text-ink">{users.length}</span>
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
        ) : users.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={UsersRound}
              title={keyword ? "没有匹配的用户" : "还没有注册用户"}
              hint={
                keyword
                  ? `换个关键词试试，「${keyword}」没有命中任何账号。`
                  : "等第一个玩家注册后再回来。"
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[900px]">
            <THead>
              <TH className="w-[22%]">用户名</TH>
              <TH className="w-[20%]">邮箱</TH>
              <TH className="w-[6.5rem]">角色</TH>
              <TH className="w-[9rem]">EA ID</TH>
              <TH className="w-[8.5rem]">段位</TH>
              <TH className="w-[8.5rem] max-[1365px]:hidden">创建时间</TH>
              <TH className="w-[7.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {users.map((user) => {
                const isSelf = me?.id === user.id;
                const busy = pendingId === user.id;
                return (
                  <TR key={user.id}>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={user.avatarUrl} name={user.username} size="xs" />
                        <span className="truncate font-medium text-ink">{user.username}</span>
                        {isSelf ? <Badge tone="ion">你</Badge> : null}
                      </div>
                    </TD>
                    <TD className="max-w-[14rem] truncate text-muted">{user.email || "——"}</TD>
                    <TD>
                      <RoleBadge role={user.role} />
                    </TD>
                    <TD className="max-w-[10rem] truncate font-mono text-[12px] text-muted">
                      {user.eaId || "——"}
                    </TD>
                    <TD className="whitespace-nowrap">
                      <span className="text-ink">{user.rankTier || "未定级"}</span>
                      {user.rankRp > 0 ? (
                        <span className="ml-1.5 font-mono text-[11px] tabular-nums text-muted">
                          {user.rankRp.toLocaleString("en-US")} RP
                        </span>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(user.createdAt)}
                    </TD>
                    <TD className="text-right">
                      <Button
                        variant={user.role === "admin" ? "outline" : "secondary"}
                        size="sm"
                        onClick={() => toggleRole(user)}
                        disabled={isSelf || busy}
                        title={
                          isSelf ? "不能修改自己的角色" : user.role === "admin" ? "降为普通玩家" : "设为管理员"
                        }
                      >
                        {user.role === "admin" ? (
                          <ShieldOff className="h-3.5 w-3.5" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5" />
                        )}
                        {busy ? "处理中" : user.role === "admin" ? "降为玩家" : "设为管理员"}
                      </Button>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>PATCH /api/admin/users/:id · 不能把自己降级为普通玩家</Meta>
          <Meta className="tabular-nums">
            显示 {users.length} 人 · 管理员 {admins} 人
          </Meta>
        </div>
      </Panel>
    </div>
  );
}

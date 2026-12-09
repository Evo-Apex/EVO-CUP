import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw, Search, ShieldCheck, ShieldOff, UsersRound } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { User, UserRole } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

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

  const toggleRole = (user: User) => {
    if (me?.id === user.id) {
      toast.error("不能修改自己的角色");
      return;
    }
    roleMutation.mutate({ id: user.id, role: user.role === "admin" ? "player" : "admin" });
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / USERS
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">
            用户管理
          </h1>
          <p className="mt-1 text-xs text-muted">
            按用户名 / 邮箱 / EA ID 检索，可授予或回收管理员权限。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            共 <span className="text-ink">{users.length}</span> 人
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void usersQuery.refetch()}
            disabled={usersQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", usersQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索用户名 / 邮箱 / EA ID"
            aria-label="搜索用户"
            className="h-9 pl-9 text-xs"
          />
        </div>
        {keyword ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted underline-offset-4 transition-colors hover:text-ember hover:underline"
          >
            清除筛选
          </button>
        ) : null}
      </div>

      {usersQuery.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                用户列表加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted">
                {(usersQuery.error as Error)?.message ?? "未知错误"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void usersQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        {usersQuery.isLoading ? (
          <div className="space-y-1.5 p-3">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        ) : users.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <UsersRound className="mx-auto h-6 w-6 text-muted/70" />
            <p className="mt-2 font-display text-sm tracking-wide text-ink">
              {keyword ? "没有匹配的用户" : "还没有注册用户"}
            </p>
            <p className="mt-1 text-xs text-muted">
              {keyword ? `换个关键词试试，「${keyword}」没有命中任何账号。` : "等第一个玩家注册后再回来。"}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-line/70 bg-panel-2/60 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                  <th className="px-3 py-2 font-medium">用户名</th>
                  <th className="px-3 py-2 font-medium">邮箱</th>
                  <th className="px-3 py-2 font-medium">角色</th>
                  <th className="px-3 py-2 font-medium">EA ID</th>
                  <th className="px-3 py-2 font-medium">段位</th>
                  <th className="px-3 py-2 font-medium">创建时间</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const isSelf = me?.id === user.id;
                  const busy = pendingId === user.id;
                  return (
                    <tr
                      key={user.id}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                    >
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          <TeamLogo src={user.avatarUrl} name={user.username} size="xs" />
                          <span className="truncate font-medium text-ink">{user.username}</span>
                          {isSelf ? <Badge tone="ion">你</Badge> : null}
                        </div>
                      </td>
                      <td className="max-w-[16rem] truncate px-3 py-1.5 text-muted">
                        {user.email || "——"}
                      </td>
                      <td className="px-3 py-1.5">
                        <RoleBadge role={user.role} />
                      </td>
                      <td className="max-w-[10rem] truncate px-3 py-1.5 font-mono text-[11px] text-muted">
                        {user.eaId || "——"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        <span className="text-ink">{user.rankTier || "未定级"}</span>
                        {user.rankRp > 0 ? (
                          <span className="ml-1.5 font-mono text-[10px] tabular-nums text-muted">
                            {user.rankRp.toLocaleString("en-US")} RP
                          </span>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[10px] tabular-nums text-muted">
                        {formatDateTime(user.createdAt)}
                      </td>
                      <td className="px-3 py-1.5 text-right">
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
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        PATCH /api/admin/users/:id · 不能把自己降级为普通玩家
      </p>
    </div>
  );
}

import { useEffect, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, RefreshCw, Search, ShieldHalf, UsersRound } from "lucide-react";

import { TeamLogo } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TeamView } from "@/lib/types";

/** 队名点击后在新标签打开前台战队主页。 */
function teamHref(teamId: string) {
  return `/teams/${teamId}`;
}

function captainOf(team: TeamView) {
  return (
    team.members.find((member) => member.role === "captain") ??
    team.members.find((member) => member.userId === team.captainId) ??
    null
  );
}

export default function Teams() {
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const teamsQuery = useQuery({
    queryKey: qk.admin("teams", keyword),
    queryFn: () =>
      api.get<{ items: TeamView[] }>(
        `/admin/teams${keyword ? `?q=${encodeURIComponent(keyword)}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  const teams = teamsQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / TEAMS
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">
            战队管理
          </h1>
          <p className="mt-1 text-xs text-muted">
            按队名 / 缩写检索，点队名在新标签打开前台战队主页。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            共 <span className="text-ink">{teams.length}</span> 支
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void teamsQuery.refetch()}
            disabled={teamsQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", teamsQuery.isFetching && "animate-spin")} />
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
            placeholder="搜索队名 / 缩写"
            aria-label="搜索战队"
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

      {teamsQuery.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                战队列表加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted">
                {(teamsQuery.error as Error)?.message ?? "未知错误"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void teamsQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        {teamsQuery.isLoading ? (
          <div className="space-y-1.5 p-3">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        ) : teams.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <UsersRound className="mx-auto h-6 w-6 text-muted/70" />
            <p className="mt-2 font-display text-sm tracking-wide text-ink">
              {keyword ? "没有匹配的战队" : "还没有战队"}
            </p>
            <p className="mt-1 text-xs text-muted">
              {keyword ? `换个关键词试试，「${keyword}」没有命中任何队伍。` : "玩家组队后这里会出现记录。"}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-line/70 bg-panel-2/60 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                  <th className="px-3 py-2 font-medium">战队</th>
                  <th className="px-3 py-2 font-medium">Tag</th>
                  <th className="px-3 py-2 font-medium">人数</th>
                  <th className="px-3 py-2 font-medium">队长</th>
                  <th className="px-3 py-2 font-medium">创建时间</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((team) => {
                  const captain = captainOf(team);
                  return (
                    <tr
                      key={team.id}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                    >
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2.5">
                          <TeamLogo src={team.logoUrl} name={team.name} size="sm" />
                          <div className="min-w-0">
                            <a
                              href={teamHref(team.id)}
                              target="_blank"
                              rel="noreferrer"
                              className="group inline-flex items-center gap-1 font-medium text-ink transition-colors hover:text-ember"
                              title={`在新标签打开 /teams/${team.id}`}
                            >
                              <span className="truncate">{team.name}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 text-muted transition-colors group-hover:text-ember" />
                            </a>
                            {team.description ? (
                              <div className="max-w-[18rem] truncate text-[10px] text-muted">
                                {team.description}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <span className="border border-line/70 bg-void/50 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                          {team.tag || "——"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] tabular-nums text-ink">
                        {team.memberCount}
                        <span className="ml-1 text-[10px] text-muted">人</span>
                      </td>
                      <td className="px-3 py-2">
                        {captain ? (
                          <div className="flex items-center gap-1.5">
                            <ShieldHalf className="h-3 w-3 shrink-0 text-flare" />
                            <span className="truncate text-ink">{captain.username}</span>
                            {captain.eaId ? (
                              <span className="truncate font-mono text-[10px] text-muted">
                                {captain.eaId}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted">未指派</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[10px] tabular-nums text-muted">
                        {formatDateTime(team.createdAt)}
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
        GET /api/admin/teams?q= · 队名链接到前台 /teams/:id
      </p>
    </div>
  );
}

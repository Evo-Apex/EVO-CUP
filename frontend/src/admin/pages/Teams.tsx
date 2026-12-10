import { useEffect, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { ExternalLink, RefreshCw, Search, ShieldHalf, UsersRound } from "lucide-react";

import { TeamLogo } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TeamView } from "@/lib/types";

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
  const memberTotal = teams.reduce((sum, team) => sum + (team.memberCount ?? 0), 0);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / teams"
        title="战队管理"
        description="按队名 / 缩写检索，点队名在新标签打开前台战队主页；名单与队长信息来自 /api/admin/teams。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{teams.length}</span> 支 · 成员{" "}
              <span className="text-ink">{memberTotal}</span> 人
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void teamsQuery.refetch()}
              disabled={teamsQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", teamsQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="搜索" htmlFor="team-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="team-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索队名 / 缩写"
                aria-label="搜索战队"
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
            命中 <span className="text-ink">{teams.length}</span>
            {keyword ? ` · q=${keyword}` : ""}
          </Meta>
        </Toolbar>

        {teamsQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="战队列表加载失败"
              message={(teamsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void teamsQuery.refetch()}
            />
          </div>
        ) : null}

        {teamsQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : teams.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={UsersRound}
              title={keyword ? "没有匹配的战队" : "还没有战队"}
              hint={
                keyword
                  ? `换个关键词试试，「${keyword}」没有命中任何队伍。`
                  : "玩家组队后这里会出现记录。"
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[900px]">
            <THead>
              <TH className="w-[34%]">战队</TH>
              <TH className="w-24">Tag</TH>
              <TH className="w-20">人数</TH>
              <TH className="w-[22%]">队长</TH>
              <TH className="w-36">创建时间</TH>
            </THead>
            <tbody>
              {teams.map((team) => {
                const captain = captainOf(team);
                return (
                  <TR key={team.id}>
                    <TD>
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
                            <div className="max-w-[16rem] truncate text-[12px] text-muted">
                              {team.description}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </TD>
                    <TD>
                      <span className="border border-line bg-void/50 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                        {team.tag || "——"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-ink">
                      {team.memberCount}
                      <span className="ml-1 text-[11px] text-muted">人</span>
                    </TD>
                    <TD>
                      {captain ? (
                        <div className="flex items-center gap-1.5">
                          <ShieldHalf className="h-3 w-3 shrink-0 text-flare" />
                          <span className="truncate text-ink">{captain.username}</span>
                          {captain.eaId ? (
                            <span className="truncate font-mono text-[11px] text-muted">
                              {captain.eaId}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-muted">未指派</span>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(team.createdAt)}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/teams?q= · 队名链接到前台 /teams/:id</Meta>
          <Meta className="tabular-nums">
            显示 {teams.length} 支 · 成员合计 {memberTotal} 人
          </Meta>
        </div>
      </Panel>
    </div>
  );
}

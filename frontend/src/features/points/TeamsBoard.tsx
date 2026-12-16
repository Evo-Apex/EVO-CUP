import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { EmptyState, TeamLogo } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { api, qk } from "@/lib/api";
import type { PointsBoard, PointsTeamRow, TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

import { Board, BoardSkeleton, Leaders, Podium, perGame, type BoardColumn, type LeaderStyle } from "./shared";

const COLUMNS: BoardColumn<PointsTeamRow>[] = [
  { key: "elo", label: "平均 ELO", value: (row) => row.elo, render: (row) => (row.rank > 0 ? Math.round(row.elo) : "—") },
  {
    key: "top",
    label: "队内最高",
    value: (row) => row.topPlayer?.elo ?? null,
    render: (row) => (row.topPlayer ? `${row.topPlayer.username} ${Math.round(row.topPlayer.elo)}` : "—"),
  },
  { key: "events", label: "参赛", value: (row) => row.events, render: (row) => row.events, mobile: true },
  {
    key: "championships",
    label: "冠军",
    value: (row) => row.championships,
    render: (row) => row.championships,
    mobile: true,
  },
  { key: "wins", label: "吃鸡", value: (row) => row.wins, render: (row) => row.wins },
  {
    key: "kills",
    label: "局均击杀",
    value: (row) => (row.games > 0 ? row.kills / row.games : null),
    render: (row) => perGame(row.kills, row.games),
    mobile: true,
  },
];

const LEADERS: LeaderStyle[] = [
  { key: "championships", label: "冠军最多", format: String, unit: "次" },
  { key: "wins", label: "吃鸡最多", format: String, unit: "次" },
  { key: "killsPerGame", label: "局均击杀最高", format: (value) => value.toFixed(2) },
  { key: "events", label: "参赛最多", format: String, unit: "场" },
];

function teamLink(id: string, className: string, children: ReactNode) {
  return (
    <Link to={`/teams/${id}`} className={className}>
      {children}
    </Link>
  );
}

/** 战队榜：按全部队员的平均 ELO 排，和战队页的社区排名一致。 */
export function TeamsBoard() {
  const user = useAuthStore((state) => state.user);
  const query = useQuery({
    queryKey: ["points", "teams"],
    queryFn: () => api.get<PointsBoard<PointsTeamRow>>("/points/teams?limit=200"),
  });
  const myTeams = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(user),
  });
  const myIds = new Set((myTeams.data?.items ?? []).map((team) => team.id));

  if (query.isLoading) return <BoardSkeleton />;
  if (query.isError) {
    return (
      <EmptyState
        title="战队榜加载失败"
        description={query.error.message}
        action={
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            重试
          </Button>
        }
      />
    );
  }
  const rows = query.data?.rows ?? [];
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Trophy className="h-8 w-8" />}
        title="还没有战队上榜"
        description="满 3 名队员，有人打过计入 ELO 的比赛就会上榜。"
      />
    );
  }

  return (
    <div className="space-y-10">
      <Podium
        items={rows
          .filter((row) => row.rank > 0)
          .slice(0, 3)
          .map((row) => ({
            key: row.teamId,
            rank: row.rank,
            name: row.name,
            note: `${row.members} 名队员`,
            image: <TeamLogo src={row.logoUrl} name={row.name} className="h-12 w-12 sm:h-20 sm:w-20 sm:text-xl" />,
            elo: row.elo,
            link: (className, children) => teamLink(row.teamId, className, children),
          }))}
      />
      <Board
        title="战队排名"
        rows={rows}
        columns={COLUMNS}
        rowKey={(row) => row.teamId}
        rank={(row) => row.rank}
        searchText={(row) => `${row.name} ${row.tag}`}
        searchLabel="搜索战队"
        mine={(row) => myIds.has(row.teamId)}
        footnote="按全部队员的平均 ELO 排名。满 3 名队员，有人打过计入 ELO 的比赛才有排名。"
        identity={(row) => (
          <div className="flex min-w-0 items-center gap-3">
            <TeamLogo src={row.logoUrl} name={row.name} />
            <div className="min-w-0">
              {teamLink(
                row.teamId,
                "block truncate font-display text-base font-semibold text-ink transition-colors hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                row.name,
              )}
              <div className="truncate text-[12px] text-muted">
                {myIds.has(row.teamId) ? <span className="mr-1.5 font-semibold text-ember">我的战队</span> : null}
                {row.members} 名队员
              </div>
            </div>
          </div>
        )}
      />
      <Leaders
        groups={query.data?.leaders ?? []}
        styles={LEADERS}
        columns="sm:grid-cols-2 lg:grid-cols-4"
        image={(item, className) => <TeamLogo src={item.imageUrl} name={item.name} className={className} />}
        link={(item, className) => teamLink(item.id, className, item.name)}
      />
    </div>
  );
}

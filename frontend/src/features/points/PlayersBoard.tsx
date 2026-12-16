import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import type { ReactNode } from "react";

import { EmptyState } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { formatEloDelta } from "@/features/player/elo";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { MemberAvatar } from "@/features/team/shared";
import { api } from "@/lib/api";
import type { PointsBoard, PointsPlayerRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import { Board, BoardSkeleton, Leaders, Podium, perGame, type BoardColumn, type LeaderStyle } from "./shared";

const ratio = (total: number, games: number) => (games > 0 ? total / games : null);

const COLUMNS: BoardColumn<PointsPlayerRow>[] = [
  { key: "elo", label: "ELO", value: (row) => row.elo, render: (row) => (row.rank > 0 ? Math.round(row.elo) : "—") },
  {
    key: "lastDelta",
    label: "最近一场",
    value: (row) => row.lastDelta,
    render: (row) =>
      row.lastDelta === null ? (
        "—"
      ) : (
        <span
          className={cn(
            row.lastDelta > 0 && "text-success",
            row.lastDelta < 0 && "text-red-400 [[data-mode=light]_&]:text-red-700",
          )}
        >
          {formatEloDelta(row.lastDelta)}
        </span>
      ),
  },
  { key: "events", label: "参赛", value: (row) => row.events, render: (row) => row.events || "—" },
  {
    key: "kills",
    label: "局均击杀",
    value: (row) => ratio(row.kills, row.games),
    render: (row) => perGame(row.kills, row.games),
    mobile: true,
  },
  {
    key: "assists",
    label: "局均助攻",
    value: (row) => ratio(row.assists, row.games),
    render: (row) => perGame(row.assists, row.games),
    mobile: true,
  },
  {
    key: "damage",
    label: "局均伤害",
    value: (row) => ratio(row.damage, row.games),
    render: (row) => perGame(row.damage, row.games, 0),
    mobile: true,
  },
];

const LEADERS: LeaderStyle[] = [
  { key: "killsPerGame", label: "局均击杀最高", format: (value) => value.toFixed(2) },
  { key: "assistsPerGame", label: "局均助攻最高", format: (value) => value.toFixed(2) },
  { key: "damagePerGame", label: "局均伤害最高", format: (value) => String(Math.round(value)) },
  { key: "bestKills", label: "单局最高击杀", format: String, unit: "杀" },
  { key: "events", label: "参赛最多", format: String, unit: "场" },
  { key: "bestDelta", label: "单场涨分最多", format: formatEloDelta },
];

/** 选手榜：按个人 ELO 排；击杀、助攻、伤害是个人数据。点名字打开选手卡片。 */
export function PlayersBoard() {
  const user = useAuthStore((state) => state.user);
  const card = usePlayerCardDialog();
  const query = useQuery({
    queryKey: ["points", "players"],
    queryFn: () => api.get<PointsBoard<PointsPlayerRow>>("/points/players?limit=200"),
  });

  const playerLink = (
    player: { id: string; name: string; image: string; team?: string },
    className: string,
    children: ReactNode,
  ) => (
    <button
      type="button"
      onClick={() =>
        card.openPlayer(player.id, { username: player.name, avatarUrl: player.image, teamName: player.team })
      }
      aria-label={`查看 ${player.name} 的选手卡片`}
      className={className}
    >
      {children}
    </button>
  );

  if (query.isLoading) return <BoardSkeleton />;
  if (query.isError) {
    return (
      <EmptyState
        title="选手榜加载失败"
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
        title="还没有选手上榜"
        description="打过计入 ELO 的比赛就会上榜。"
      />
    );
  }
  const person = (row: PointsPlayerRow) => ({
    id: row.userId,
    name: row.username,
    image: row.avatarUrl,
    team: row.team?.name,
  });

  return (
    <div className="space-y-10">
      <Podium
        items={rows
          .filter((row) => row.rank > 0)
          .slice(0, 3)
          .map((row) => ({
            key: row.userId,
            rank: row.rank,
            name: row.username,
            note: row.team?.name ?? "自由身",
            image: (
              <MemberAvatar
                name={row.username}
                avatarUrl={row.avatarUrl}
                className="h-12 w-12 sm:h-20 sm:w-20 sm:text-xl"
              />
            ),
            elo: row.elo,
            link: (className, children) => playerLink(person(row), className, children),
          }))}
      />
      <Board
        title="选手排名"
        rows={rows}
        columns={COLUMNS}
        rowKey={(row) => row.userId}
        rank={(row) => row.rank}
        searchText={(row) => `${row.username} ${row.team?.name ?? ""}`}
        searchLabel="搜索选手或战队"
        mine={(row) => row.userId === user?.id}
        identity={(row) => (
          <div className="flex min-w-0 items-center gap-3">
            <MemberAvatar name={row.username} avatarUrl={row.avatarUrl} />
            <div className="min-w-0">
              {playerLink(
                person(row),
                "block max-w-full truncate text-left font-display text-base font-semibold text-ink transition-colors hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                row.username,
              )}
              <div className="truncate text-[12px] text-muted">
                {row.userId === user?.id ? <span className="mr-1.5 font-semibold text-ember">我</span> : null}
                {row.team?.name ?? "自由身"}
              </div>
            </div>
          </div>
        )}
      />
      <Leaders
        groups={query.data?.leaders ?? []}
        styles={LEADERS}
        columns="sm:grid-cols-2 lg:grid-cols-3"
        image={(item, className) => <MemberAvatar name={item.name} avatarUrl={item.imageUrl} className={className} />}
        link={(item, className) =>
          playerLink({ id: item.id, name: item.name, image: item.imageUrl, team: item.note }, className, item.name)
        }
      />
      <PlayerCardDialog {...card.dialogProps} />
    </div>
  );
}

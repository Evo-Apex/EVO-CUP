import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { EmptyState, TeamLogo } from "@/components/hud";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { StandingRow, StandingsView } from "@/lib/types";

const RANK_ACCENT: Record<number, string> = {
  1: "text-[#ffd166]",
  2: "text-ion",
  3: "text-flare",
};

function rankAccent(rank: number): string {
  return RANK_ACCENT[rank] ?? "text-muted";
}

/** 单局单元格：名次 / 击杀，例如 "1 / 9k"。 */
function MatchCell({ row, matchNumber }: { row: StandingRow; matchNumber: number }) {
  const line = (row.matches ?? []).find((item) => item.matchNumber === matchNumber);

  if (!line) {
    return <span className="text-muted/35">—</span>;
  }

  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 whitespace-nowrap",
        line.placement === 1 ? "text-[#ffd166]" : "text-ink",
      )}
      title={line.mapName ? `M${matchNumber} · ${line.mapName}` : `M${matchNumber}`}
    >
      <span className="font-semibold">{line.placement}</span>
      <span className="text-muted">/</span>
      <span className="text-muted">{line.kills}k</span>
    </span>
  );
}

export function StandingsTable({
  standings,
  className,
}: {
  standings?: StandingsView | null;
  className?: string;
}) {
  if (!standings || standings.rows.length === 0) {
    return (
      <EmptyState
        title="暂无积分数据"
        description="裁判录入第一局成绩后，这里会实时刷新每支队伍的名次、击杀与总分。"
      />
    );
  }

  const { rows, roundsPlayed, totalMatches, format, matchPointThreshold, champion, frozen, updatedAt } =
    standings;

  const rowMatchCount = rows.reduce((max, row) => Math.max(max, (row.matches ?? []).length), 0);
  const matchCount = Math.max(roundsPlayed, rowMatchCount);
  const matchIndexes = Array.from({ length: matchCount }, (_, index) => index + 1);
  const championId = champion?.id ?? null;

  return (
    <div className={cn("min-w-0", className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">
            已打 {roundsPlayed} / {totalMatches} 局
          </span>
          {format === "match_point" ? (
            <Badge tone="flare">赛点门槛 {matchPointThreshold} 分</Badge>
          ) : (
            <Badge tone="ion">常规积分制</Badge>
          )}
          {frozen ? <Badge tone="muted">积分榜已冻结</Badge> : null}
        </div>
        <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
          更新于 {formatTime(updatedAt)}
        </span>
      </div>

      <div className="-mx-1 overflow-x-auto px-1">
        <table className="w-full min-w-[660px] border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line/80">
              <th className="w-11 px-1.5 py-1.5 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                名次
              </th>
              <th className="px-1.5 py-1.5 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                队伍
              </th>
              {matchIndexes.map((number) => (
                <th
                  key={number}
                  className="w-11 px-0.5 py-1.5 text-center font-mono text-[12px] font-medium uppercase tracking-[0.12em] text-muted"
                >
                  M{number}
                </th>
              ))}
              <th className="w-14 px-1.5 py-1.5 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                击杀
              </th>
              <th className="w-16 px-1.5 py-1.5 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                总分
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const isChampion = row.champion || (championId !== null && championId === row.teamId);
              return (
                <tr
                  key={row.teamId}
                  className={cn(
                    "border-b border-line/40 transition-colors last:border-b-0 hover:bg-white/[0.03]",
                    isChampion &&
                      "border-l-2 border-l-ember/60 bg-gradient-to-r from-ember/[0.10] via-ember/[0.04] to-transparent",
                  )}
                >
                  <td className="px-1.5 py-2">
                    <span
                      className={cn(
                        "font-display text-base font-bold tabular-nums leading-none",
                        rankAccent(row.rank),
                      )}
                    >
                      {row.rank}
                    </span>
                  </td>
                  <td className="px-1.5 py-2">
                    <div className="flex items-center gap-2">
                      <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            to={`/teams/${row.teamId}`}
                            className="truncate font-display text-[13px] font-semibold tracking-wide text-ink transition-colors hover:text-ember"
                          >
                            {row.name}
                          </Link>
                          {isChampion ? (
                            <Badge tone="ember" className="animate-hud-pulse">
                              CHAMPION
                            </Badge>
                          ) : null}
                          {row.matchPointEligible && !isChampion ? (
                            <Badge tone="ember" className="animate-hud-pulse">
                              MATCH POINT
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                          {row.tag || "—"}
                        </div>
                      </div>
                    </div>
                  </td>
                  {matchIndexes.map((number) => (
                    <td
                      key={number}
                      className="px-0.5 py-2 text-center font-mono text-[12px] tabular-nums"
                    >
                      <MatchCell row={row} matchNumber={number} />
                    </td>
                  ))}
                  <td className="px-1.5 py-2 text-right font-mono text-[12px] tabular-nums text-flare">
                    {row.totalKills}
                  </td>
                  <td className="px-1.5 py-2 text-right font-display text-[15px] font-bold tabular-nums text-ember">
                    {row.totalPoints}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="mt-3 border-t border-line/60 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.12em] text-muted">
        同分顺位：总分 → 单局最高分 → 单局最高击杀 → 最近一局排名 → 队名
      </p>
    </div>
  );
}

export default StandingsTable;

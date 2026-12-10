import { useMemo } from "react";
import { ListOrdered, Radar } from "lucide-react";

import { EmptyState, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { ApexMap } from "@/lib/maps";
import type { DropTeam } from "@/lib/types";
import { cn } from "@/lib/utils";
import { poiLabel, sortTeams } from "@/features/drop/model";

/**
 * 顺位列表：按 order 升序排出全部队伍（满编 20 队），
 * 当前顺位脉冲高亮、我的队伍常亮高亮，已选点直接显示点位名。
 */
export function DropOrderList({
  teams,
  map,
  currentTeamId,
  myTeamId,
  currentOrder,
  className,
}: {
  teams: DropTeam[];
  map: ApexMap;
  currentTeamId: string | null;
  myTeamId: string | null;
  currentOrder: number;
  className?: string;
}) {
  const rows = useMemo(() => sortTeams(teams), [teams]);
  const pickedCount = rows.filter((team) => Boolean(team.poi)).length;
  const mine = rows.find((team) => team.teamId === myTeamId) ?? null;

  return (
    <Card className={cn("flex min-h-0 flex-col p-0", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <ListOrdered className="h-3.5 w-3.5 text-ember" />
          <h2 className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
            顺位
          </h2>
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            ORDER
          </span>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          已选 {pickedCount}/{rows.length || 20}
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="p-3.5">
          <EmptyState
            icon={<Radar className="h-7 w-7" />}
            title="顺位名单尚未生成"
            description="裁判开启跳点环节后，这里会按顺位列出全部参赛队伍。"
          />
        </div>
      ) : (
        <>
          <div className="max-h-[19rem] min-h-0 flex-1 overflow-y-auto overscroll-contain sm:max-h-[24rem] lg:max-h-[30rem]">
            <ul className="divide-y divide-line/40">
              {rows.map((team) => {
                const isMine = Boolean(myTeamId) && team.teamId === myTeamId;
                const isCurrent = Boolean(currentTeamId) && team.teamId === currentTeamId;
                const poi = poiLabel(map, team.poi);

                return (
                  <li
                    key={team.teamId}
                    className={cn(
                      "relative flex items-center gap-2.5 border-l-2 px-2.5 py-2 transition-colors",
                      isMine && isCurrent
                        ? "border-l-ember bg-gradient-to-r from-ember/[0.14] via-ember/[0.05] to-transparent"
                        : isMine
                          ? "border-l-ember bg-ember/[0.07]"
                          : isCurrent
                            ? "border-l-ion bg-ion/[0.07]"
                            : "border-l-transparent",
                    )}
                  >
                    <span
                      className={cn(
                        "w-6 shrink-0 font-mono text-[11px] tabular-nums",
                        isCurrent ? "text-ion" : "text-muted",
                      )}
                    >
                      {String(team.order).padStart(2, "0")}
                    </span>

                    <TeamLogo src={team.logoUrl} name={team.name} size="xs" />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-display text-xs font-semibold tracking-wide text-ink">
                          {team.name}
                        </span>
                        <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.16em] text-muted">
                          {team.tag}
                        </span>
                      </div>
                      <div
                        className={cn(
                          "mt-0.5 truncate font-mono text-[10px] tracking-[0.06em]",
                          poi ? "text-ember" : "text-muted/70",
                        )}
                      >
                        {poi || "未选点"}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isMine ? <Badge tone="ember">我的队伍</Badge> : null}
                      {isCurrent ? (
                        <span className="inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.14em] text-ion">
                          <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ion" />
                          进行中
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 px-3.5 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            <span>当前顺位 #{currentOrder || "—"}</span>
            <span className="truncate">
              {mine ? `我的队伍 · ${mine.name}（${mine.tag}）` : "观战视角 · 未参赛"}
            </span>
          </div>
        </>
      )}
    </Card>
  );
}

export default DropOrderList;

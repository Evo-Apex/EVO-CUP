import { ChevronRight, Flag, ListOrdered, MapPin } from "lucide-react";
import { useMemo } from "react";

import { EmptyState, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { DropTeam } from "@/lib/types";

import type { DropRankMap } from "./modes";

/**
 * 左栏：队伍顺位列表。
 *
 * 只负责「展示顺位」，不决定谁能选：
 * - 当前顺位（currentTeamId）永远来自后端，和模式无关；
 * - 已完成选点的队伍显示自己锁定的 POI；
 * - 还没轮到的队伍显示破折号，避免让人以为点一下就能替别人选。
 */
export function DropTeamList({
  teams,
  currentOrder,
  currentTeamId,
  myTeamId,
  ranks,
  showRank,
  className,
}: {
  teams: DropTeam[];
  currentOrder: number;
  currentTeamId: string;
  myTeamId: string;
  ranks: DropRankMap;
  /** 模式里带名次语义时才显示名次列（随机模式不显示，免得两套序号打架）。 */
  showRank: boolean;
  className?: string;
}) {
  const picked = useMemo(() => teams.filter((team) => team.poi.trim().length > 0).length, [teams]);

  if (teams.length === 0) {
    return (
      <EmptyState
        icon={<ListOrdered className="h-7 w-7" />}
        title="还没有队伍进入选点顺序"
        description="跳点板只统计 confirmed 队伍：赛事开放报名并确认满队伍后，这里会自动生成顺位。"
      />
    );
  }

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
          <ListOrdered className="h-3.5 w-3.5 text-ember" aria-hidden />
          顺位 · {teams.length} 队
        </span>
        <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
          已选 {picked}/{teams.length}
        </span>
      </div>

      <ol className="min-h-0 flex-1 divide-y divide-line/50 overflow-y-auto">
        {teams.map((team) => {
          const isCurrent = team.teamId === currentTeamId && currentTeamId.length > 0;
          const isMine = myTeamId.length > 0 && team.teamId === myTeamId;
          const hasPoi = team.poi.trim().length > 0;
          const rank = ranks[team.teamId];

          return (
            <li
              key={team.teamId}
              aria-current={isCurrent ? "step" : undefined}
              className={cn(
                "flex items-center gap-2.5 border-l-2 px-3 py-2.5 transition-colors",
                isCurrent
                  ? "border-l-ember bg-ember/[0.09]"
                  : hasPoi
                    ? "border-l-success/40"
                    : "border-l-transparent",
                !isCurrent && "hover:bg-white/[0.03]",
              )}
            >
              <span
                className={cn(
                  "w-6 shrink-0 text-center font-display text-sm font-bold tabular-nums",
                  isCurrent ? "text-ember" : "text-muted",
                )}
              >
                {String(team.order).padStart(2, "0")}
              </span>

              <TeamLogo src={team.logoUrl} name={team.name} size="sm" />

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-display text-[13px] font-semibold tracking-[0.04em] text-ink">
                    {team.name}
                  </span>
                  {team.tag ? (
                    <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      {team.tag}
                    </span>
                  ) : null}
                  {isMine ? <Badge tone="ion">我的队</Badge> : null}
                  {showRank && rank ? (
                    <span className="font-mono text-[11px] tracking-[0.12em] text-muted/80">
                      #{rank}
                    </span>
                  ) : null}
                </div>

                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[12px] tracking-[0.06em]">
                  {hasPoi ? (
                    <span className="inline-flex min-w-0 items-center gap-1 text-flare">
                      <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                      <span className="truncate">{team.poi}</span>
                    </span>
                  ) : isCurrent ? (
                    <span className="inline-flex items-center gap-1 text-ember">
                      <Flag className="h-3 w-3" aria-hidden />
                      正在选点…
                    </span>
                  ) : (
                    <span className="text-muted/50">未选</span>
                  )}
                </div>
              </div>

              {isCurrent ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ember" aria-hidden />
              ) : null}
            </li>
          );
        })}
      </ol>

      <div className="border-t border-line/60 px-3 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
        当前第 {currentOrder > 0 ? currentOrder : teams.length} / {teams.length} 顺位
      </div>
    </div>
  );
}

export default DropTeamList;

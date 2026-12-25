import { useState } from "react";
import { ArrowDownUp, Swords } from "lucide-react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, TeamLogo } from "@/components/hud";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MatchResultView, MatchView } from "@/lib/types";

import MatchLegendPicks from "./MatchLegendPicks";

const MATCH_STATUS: Record<MatchView["status"], { label: string; tone: BadgeProps["tone"] }> = {
  scheduled: { label: "待开赛", tone: "default" },
  live: { label: "进行中", tone: "ion" },
  completed: { label: "已结束", tone: "muted" },
};

function placementAccent(placement: number): string {
  if (placement === 1) return "text-[#ffd166]";
  if (placement === 2) return "text-ion";
  if (placement === 3) return "text-flare";
  return "text-muted";
}

function ResultRow({ result }: { result: MatchResultView }) {
  return (
    <li
      className={cn(
        "flex items-center gap-2.5 px-3 py-2 transition-colors hover:bg-white/[0.03]",
        result.placement === 1 && "bg-[#ffd166]/[0.06]",
      )}
    >
      <span
        className={cn(
          "w-7 shrink-0 font-mono text-xs font-semibold tabular-nums",
          placementAccent(result.placement),
        )}
      >
        #{result.placement}
      </span>
      <TeamLogo src={result.logoUrl} name={result.teamName} size="xs" />
      <span className="min-w-0 flex-1 truncate font-display text-sm font-semibold tracking-wide text-ink">
        {result.teamName}
      </span>
      <span className="hidden w-14 shrink-0 font-mono text-[12px] uppercase tracking-[0.18em] text-muted sm:block">
        {result.teamTag}
      </span>
      <span className="w-14 shrink-0 text-right font-mono text-[12px] tabular-nums text-flare">
        {result.kills} 杀
      </span>
      <span className="w-14 shrink-0 text-right font-display text-sm font-bold tabular-nums text-ember">
        {result.points} 分
      </span>
    </li>
  );
}

export function MatchFeed({
  matches,
  className,
  onPlayerClick,
}: {
  matches: MatchView[];
  className?: string;
  /** 波 P91：传奇 chip 点开选手卡片。 */
  onPlayerClick?: (userId: string) => void;
}) {
  const [descending, setDescending] = useState(true);

  const ordered = [...matches].sort((a, b) =>
    descending ? b.matchNumber - a.matchNumber : a.matchNumber - b.matchNumber,
  );

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-display text-sm font-semibold uppercase tracking-[0.18em] text-ink">
          对局战绩 <span className="font-mono text-xs text-muted">/ {matches.length} 局</span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDescending((prev) => !prev)}
          aria-label="切换局次排序"
        >
          <ArrowDownUp className="h-3.5 w-3.5" />
          {descending ? "最新在前" : "最早在前"}
        </Button>
      </div>

      {matches.length === 0 ? (
        <EmptyState
          icon={<Swords className="h-8 w-8" />}
          title="还没有对局记录"
          description="裁判录入成绩后，这里展示每局名次、击杀与得分。"
        />
      ) : (
        <div className="space-y-3">
          {ordered.map((match) => {
            const results = match.results ?? [];
            const orderedResults = [...results].sort((a, b) => a.placement - b.placement);
            const totalKills = orderedResults.reduce((sum, item) => sum + item.kills, 0);
            const status = MATCH_STATUS[match.status] ?? MATCH_STATUS.scheduled;
            // 波 P90：teamId → 队名（传奇图例用）。
            const teamNameById: Record<string, string> = {};
            for (const r of results) teamNameById[r.teamId] = r.teamName;

            return (
              <Card key={match.id} className="overflow-hidden p-0">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-4 py-3">
                  <div className="flex items-center gap-3">
                    <span className="font-display text-xl font-bold uppercase leading-none tracking-[0.06em] text-white">
                      M{match.matchNumber}
                    </span>
                    <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">
                      {match.mapName || "地图待定"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {match.finishedAt ? (
                      <span className="font-mono text-[12px] tracking-[0.14em] text-muted">
                        {formatTime(match.finishedAt)}
                      </span>
                    ) : null}
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </div>
                </div>

                {orderedResults.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs leading-relaxed text-muted">
                    本局尚未录入成绩，裁判提交结果后实时刷新。
                  </p>
                ) : (
                  <>
                    <div className="flex items-center justify-between border-b border-line/50 bg-black/20 px-4 py-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                      <span>名次 / 队伍</span>
                      <span className="tabular-nums">本局合计 {totalKills} 击杀</span>
                    </div>
                    <ul className="divide-y divide-line/40">
                      {orderedResults.map((result) => (
                        <ResultRow key={result.teamId} result={result} />
                      ))}
                    </ul>
                    {/* 波 P90：录过传奇的局在成绩下面带图例（没录不渲染）。 */}
                    <MatchLegendPicks match={match} teamNames={teamNameById} onPlayerClick={onPlayerClick} />
                  </>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default MatchFeed;

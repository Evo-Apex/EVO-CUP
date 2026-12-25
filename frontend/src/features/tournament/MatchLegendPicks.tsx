// 波 P89/P90：单局传奇图例——赛程卡展开面板与对局战绩流水共用。
// 查询在组件挂载时才发（调用方用条件渲染控制），没录传奇的局整行不渲染。
import { useQuery } from "@tanstack/react-query";

import { api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { MatchLegendsView, MatchView } from "@/lib/types";

export function MatchLegendPicks({
  match,
  teamNames,
  className,
}: {
  match: MatchView;
  teamNames: Record<string, string>;
  className?: string;
}) {
  const { data, isError } = useQuery({
    queryKey: qk.matchLegends(match.id),
    queryFn: () =>
      api.get<MatchLegendsView>(`/tournaments/${match.tournamentId}/matches/${match.id}/legends`),
    staleTime: 60_000,
  });
  if (isError || !data || data.picks.length === 0) return null;

  const byKey = new Map(data.legends.map((l) => [l.key, l]));
  const groups: { teamId: string; picks: MatchLegendsView["picks"] }[] = [];
  for (const pick of data.picks) {
    const g = groups.find((x) => x.teamId === pick.teamId);
    if (g) g.picks.push(pick);
    else groups.push({ teamId: pick.teamId, picks: [pick] });
  }

  return (
    <div className={cn("space-y-1.5 border-b border-line/50 bg-black/20 px-3.5 py-2", className)}>
      {groups.map((g) => (
        <div key={g.teamId} className="flex flex-wrap items-center gap-1.5">
          <span className="max-w-24 truncate font-mono text-[10px] tracking-[0.1em] text-muted">
            {teamNames[g.teamId] ?? "队伍"}
          </span>
          {g.picks.map((p) => {
            const legend = byKey.get(p.legend);
            return (
              <span
                key={p.userId}
                className="flex items-center gap-1 border border-line/60 bg-white/[0.03] px-1.5 py-0.5"
                title={legend?.name ?? p.legend}
              >
                {legend?.icon ? (
                  <img
                    src={`/assets/legends/${legend.icon}`}
                    alt=""
                    className="h-3.5 w-3.5 shrink-0"
                    loading="lazy"
                  />
                ) : null}
                <span className="font-mono text-[11px] text-ink">{legend?.name ?? p.legend}</span>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export default MatchLegendPicks;
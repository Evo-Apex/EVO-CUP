import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { TeamStatsView } from "@/lib/types";

/**
 * 赛事战队战绩面板（波 P16）：逐局整队成绩 + 每位队员的出场 / 传奇 / 个人累计。
 * 挂在战队档案与审核弹窗底部，打开才拉；个人击杀 / 助攻 / 伤害来自 Overstat 导入，
 * 只有裁判手填成绩的比赛没有个人数据，全 0 属于正常。
 */
export function TeamStatsPanel({
  tournamentId,
  teamId,
}: {
  tournamentId?: string | null;
  teamId?: string | null;
}) {
  const { data, isPending } = useQuery({
    queryKey: ["team-stats", tournamentId, teamId],
    queryFn: () =>
      api.get<TeamStatsView>(
        `/admin/tournaments/${tournamentId}/team-stats?teamId=${encodeURIComponent(teamId ?? "")}`,
      ),
    enabled: Boolean(tournamentId && teamId),
  });

  if (!tournamentId || !teamId) return null;
  if (isPending) {
    return <p className="mt-5 text-[12px] text-muted">读取战绩…</p>;
  }
  if (!data) return null;

  return (
    <div className="mt-5 space-y-4 border-t border-line/60 pt-4">
      <div>
        <h4 className="text-[13px] font-semibold text-ink">逐局成绩</h4>
        {data.matches.length === 0 ? (
          <p className="mt-1.5 text-[12px] text-muted">还没有已录分的对局。</p>
        ) : (
          <table className="mt-2 w-full text-[12px]">
            <thead>
              <tr className="border-b border-line/70 text-left text-muted">
                <th className="py-1 pr-2 font-medium">局</th>
                <th className="py-1 pr-2 font-medium">地图</th>
                <th className="py-1 pr-2 font-medium">名次</th>
                <th className="py-1 pr-2 font-medium">击杀</th>
                <th className="py-1 font-medium">积分</th>
              </tr>
            </thead>
            <tbody>
              {data.matches.map((m) => (
                <tr key={`${m.matchNumber}-${m.mapName}`} className="border-b border-line/40">
                  <td className="py-1 pr-2">第 {m.matchNumber} 局</td>
                  <td className="py-1 pr-2">{m.mapName || "——"}</td>
                  <td className="py-1 pr-2 tabular-nums">#{m.placement}</td>
                  <td className="py-1 pr-2 tabular-nums">{m.kills}</td>
                  <td className="py-1 tabular-nums">{m.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div>
        <h4 className="text-[13px] font-semibold text-ink">选手战绩</h4>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="border-b border-line/70 text-left text-muted">
                <th className="py-1 pr-2 font-medium">选手</th>
                <th className="py-1 pr-2 font-medium">Elo</th>
                <th className="py-1 pr-2 font-medium">出场</th>
                <th className="py-1 pr-2 font-medium">传奇</th>
                <th className="py-1 pr-2 font-medium">击杀</th>
                <th className="py-1 pr-2 font-medium">助攻</th>
                <th className="py-1 pr-2 font-medium">伤害</th>
                <th className="py-1 font-medium">单局最高</th>
              </tr>
            </thead>
            <tbody>
              {data.players.map((p) => (
                <tr key={p.userId} className="border-b border-line/40">
                  <td className="py-1 pr-2">{p.nickname || p.userId.slice(0, 8)}</td>
                  <td className="py-1 pr-2 tabular-nums">{Math.round(p.elo)}</td>
                  <td className="py-1 pr-2 tabular-nums">{p.games} 局</td>
                  <td className="py-1 pr-2">{p.legends.join(" / ") || "——"}</td>
                  <td className="py-1 pr-2 tabular-nums">{p.kills}</td>
                  <td className="py-1 pr-2 tabular-nums">{p.assists}</td>
                  <td className="py-1 pr-2 tabular-nums">{p.damage}</td>
                  <td className="py-1 tabular-nums">{p.bestKills}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
          击杀 / 助攻 / 伤害来自 Overstat 导入；只有裁判手填成绩的比赛没有个人数据。
        </p>
      </div>
    </div>
  );
}
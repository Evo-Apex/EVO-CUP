import { useQuery } from "@tanstack/react-query";
import { ListOrdered, Radar, RefreshCw, Trophy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { EmptyState, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import type { PointsStandingRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Panel, divisionMeta, type DivisionFilter } from "./DivisionTabs";

interface StandingsResponse {
  division: string;
  rows: PointsStandingRow[];
}

function rankTextClass(rank: number): string {
  if (rank === 1) return "text-ember";
  if (rank === 2) return "text-ion";
  if (rank === 3) return "text-flare";
  return "text-muted";
}

function rowAccentClass(rank: number): string {
  if (rank === 1) {
    return "border-l-2 border-l-ember/70 bg-gradient-to-r from-ember/[0.10] via-ember/[0.03] to-transparent";
  }
  if (rank === 2) return "border-l-2 border-l-ion/60 bg-ion/[0.05]";
  if (rank === 3) return "border-l-2 border-l-flare/60 bg-flare/[0.05]";
  return "border-l-2 border-l-transparent";
}

/** 战队赛季积分榜：前三高亮，整行可点进战队主页。 */
export function StandingsBoard({
  division,
  className,
}: {
  division: DivisionFilter;
  className?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const meta = divisionMeta(division);

  const query = useQuery({
    queryKey: qk.points(division, "standings"),
    queryFn: () =>
      api.get<StandingsResponse>(
        `/points/standings?division=${encodeURIComponent(division)}&limit=50`,
      ),
  });

  const rows = query.data?.rows ?? [];

  const openTeam = (teamId: string) => {
    navigate(`/teams/${teamId}`);
  };

  return (
    <Panel className={cn("overflow-hidden p-0", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <ListOrdered className="h-3.5 w-3.5 text-ember" />
          <h3 className="font-display text-sm font-semibold uppercase tracking-[0.14em] text-white">
            {t("points.standings", "排名榜")}
          </h3>
          <Badge tone={meta.tone}>{t(meta.labelKey, meta.labelFallback)}</Badge>
        </div>
        <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
          {rows.length} {t("points.teams", "战队")} · TOP 50
        </span>
      </div>

      {query.isLoading ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 10 }).map((_, index) => (
            <Skeleton key={index} className="h-11 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <div className="p-4">
          <EmptyState
            icon={<Radar className="h-8 w-8" />}
            title="排名榜加载失败"
            description={query.error?.message ?? "积分排名接口未就绪，稍后重试。"}
            action={
              <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t("common.retry", "重试")}
              </Button>
            }
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={<Trophy className="h-8 w-8" />}
            title={t("points.noData", "该组别暂无积分数据")}
            description="换个组别看看，或等裁判完成首场赛事结算后再回来。"
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line/80 bg-black/20">
                <th className="w-14 px-2 py-2 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.rank", "排名")}
                </th>
                <th className="px-2 py-2 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.team", "战队")}
                </th>
                <th className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.points", "积分")}
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.tournaments", "赛事")}
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.wins", "吃鸡")}
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.kills", "击杀")}
                </th>
                <th className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.best", "最佳名次")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.teamId}
                  tabIndex={0}
                  onClick={() => openTeam(row.teamId)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openTeam(row.teamId);
                    }
                  }}
                  className={cn(
                    "cursor-pointer border-b border-line/40 transition-colors last:border-b-0 hover:bg-white/[0.04] focus:outline-none focus-visible:bg-white/[0.06]",
                    rowAccentClass(row.rank),
                  )}
                >
                  <td className="px-2 py-2">
                    <span
                      className={cn(
                        "font-display text-base font-bold leading-none tabular-nums",
                        rankTextClass(row.rank),
                      )}
                    >
                      {String(row.rank).padStart(2, "0")}
                    </span>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                      <div className="min-w-0">
                        <Link
                          to={`/teams/${row.teamId}`}
                          onClick={(event) => event.stopPropagation()}
                          className="block truncate font-display text-[13px] font-semibold tracking-wide text-ink transition-colors hover:text-ember"
                        >
                          {row.name}
                        </Link>
                        <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                          {row.tag || "—"}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right font-display text-[15px] font-bold tabular-nums text-ember">
                    {row.points}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.tournaments}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-flare">
                    {row.wins}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.kills}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums">
                    {row.bestRank > 0 ? (
                      <span className={row.bestRank === 1 ? "text-ember" : "text-muted"}>
                        #{row.bestRank}
                      </span>
                    ) : (
                      <span className="text-muted/40">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
        <span>点击任意行进入战队主页</span>
        <span>同分顺位：积分 → 吃鸡数 → 击杀数 → 最佳名次</span>
      </div>
    </Panel>
  );
}

export default StandingsBoard;


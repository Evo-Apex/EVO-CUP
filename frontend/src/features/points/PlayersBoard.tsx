import { useQuery } from "@tanstack/react-query";
import { Crosshair, Radar, RefreshCw, UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { EmptyState, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { Skeleton } from "@/components/ui/misc";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { readElo, type EloSource } from "@/features/player/elo";
import { api } from "@/lib/api";
import type { PointsPlayerRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { pointsKey } from "./keys";
import { Panel } from "./panel";

/**
 * 选手总榜回包。
 *
 * 每行除了战队战绩，还带个人 eloRating / eloGames（EVO 计分模式）。
 * 后端的 division 字段已经无意义，这里不再声明。
 */
interface PlayersResponse {
  rows: (PointsPlayerRow & EloSource)[];
}

function rankTextClass(rank: number): string {
  if (rank === 1) return "text-ember";
  if (rank === 2) return "text-ion";
  if (rank === 3) return "text-flare";
  return "text-muted";
}

function rowAccentClass(rank: number): string {
  if (rank === 1) {
    return "border-l-2 border-l-ember/70 bg-gradient-to-r from-ember/[0.08] via-ember/[0.02] to-transparent";
  }
  if (rank === 2) return "border-l-2 border-l-ion/50 bg-ion/[0.04]";
  if (rank === 3) return "border-l-2 border-l-flare/50 bg-flare/[0.04]";
  return "border-l-2 border-l-transparent";
}

/** 场均击杀：对局为 0 时给破折号，避免除零。 */
function killAverage(kills: number, matches: number): string {
  if (matches <= 0) return "—";
  return (kills / matches).toFixed(2);
}

/**
 * ELO 单元格：个人读数（EVO 计分模式），与个人档案 / 选手卡片共用 readElo 口径。
 * 单独抽出来是为了把表格行保持成表达式，不再为一行多写一层 return。
 */
function EloCell({ row }: { row: PointsPlayerRow & EloSource }) {
  const elo = readElo(row);
  if (!elo.hasData) {
    return (
      <td className="px-2 py-2 text-right">
        <span className="font-mono text-[12px] text-muted/40" title="还没结算过 ELO 赛事">
          暂无
        </span>
      </td>
    );
  }
  return (
    <td className="px-2 py-2 text-right">
      <span
        className="font-display text-[13px] font-bold tabular-nums text-flare"
        title={`已结算 ${elo.games} 局 · ELO 归个人`}
      >
        {elo.rating}
      </span>
    </td>
  );
}

/** 选手总榜：数值随战队在该赛事的表现归属到个人，ELO 则归个人本身。 */
export function PlayersBoard({ className }: { className?: string }) {
  const { t } = useTranslation();
  // 选手卡片弹窗状态：表格行只有公开字段（昵称 / 战队），作为接口未上线时的兜底。
  const playerCard = usePlayerCardDialog();

  const query = useQuery({
    // 一份总榜一个缓存键：不再按组别分桶
    queryKey: pointsKey("players"),
    // 请求不再带 division：后端已经忽略这个参数
    queryFn: () => api.get<PlayersResponse>("/points/players?limit=50"),
  });

  const rows = query.data?.rows ?? [];

  return (
    <Panel className={cn("overflow-hidden p-0", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Crosshair className="h-3.5 w-3.5 text-ember" />
          <h3 className="font-display text-sm font-semibold uppercase tracking-[0.14em] text-white">
            {t("points.players", "选手数据")}
          </h3>
          <Badge tone="ember">赛季总榜</Badge>
        </div>
        <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
          {rows.length} {t("points.playersCount", "选手")} · TOP 50
        </span>
      </div>

      <div className="flex items-start gap-2 border-b border-line/50 bg-black/20 px-4 py-2 text-[12px] leading-relaxed text-muted">
        <UsersRound className="mt-0.5 h-3 w-3 shrink-0 text-muted/70" />
        <span>
          选手数据归属所在战队：击杀、对局与积分计入战队的赛事表现；ELO 归选手个人，与赛事无关。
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
            title="选手数据加载失败"
            description={query.error?.message ?? "选手数据接口未就绪，稍后重试。"}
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
            icon={<UsersRound className="h-8 w-8" />}
            title={t("points.noData", "暂无积分数据")}
            description="选手数据依赖战队战绩，结算后自动出现。"
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line/80 bg-black/20">
                <th className="w-14 px-2 py-2 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.rank", "排名")}
                </th>
                <th className="px-2 py-2 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.player", "选手")}
                </th>
                <th className="px-2 py-2 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.team", "战队")}
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.kills", "击杀")}
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.matches", "对局")}
                </th>
                <th className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.kd", "场均击杀")}
                </th>
                <th className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.points", "积分")}
                </th>
                {/* ELO 归个人：赛事详情里已经没有「ELO 榜」，这里才是它的入口 */}
                <th
                  className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted"
                  title="个人 ELO（EVO 计分模式）"
                >
                  ELO
                </th>
                <th className="w-16 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.wins", "吃鸡")}
                </th>
                <th className="w-20 px-2 py-2 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
                  {t("points.best", "最佳名次")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.userId}
                  className={cn(
                    "border-b border-line/40 transition-colors last:border-b-0 hover:bg-white/[0.04]",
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
                    {/* 用 button 而不是整行点击：表格行不能是交互元素，键盘 Enter 也要能打开卡片 */}
                    <button
                      type="button"
                      onClick={() =>
                        playerCard.openPlayer(row.userId, {
                          username: row.username,
                          teamName: row.teamName,
                        })
                      }
                      className="group flex max-w-full items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
                      aria-label={`查看 ${row.username} 的选手卡片`}
                      title="查看选手卡片"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center border border-line/70 bg-black/40 font-display text-[12px] font-bold uppercase text-muted transition-colors group-hover:border-ember/50 group-hover:text-ember">
                        {row.username.slice(0, 1) || "?"}
                      </span>
                      <span className="truncate font-display text-[13px] font-semibold tracking-wide text-ink transition-colors group-hover:text-ember">
                        {row.username}
                      </span>
                    </button>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <TeamLogo src={row.logoUrl} name={row.teamName} size="xs" />
                      <Link
                        to={`/teams/${row.teamId}`}
                        className="min-w-0 truncate font-mono text-[12px] tracking-[0.06em] text-muted transition-colors hover:text-ember"
                      >
                        {row.teamName || "—"}
                      </Link>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-flare">
                    {row.kills}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.matches}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-ion">
                    {killAverage(row.kills, row.matches)}
                  </td>
                  <td className="px-2 py-2 text-right font-display text-[15px] font-bold tabular-nums text-ember">
                    {row.points}
                  </td>
                  <EloCell row={row} />
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.wins}
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums">
                    {row.bestPlacement > 0 ? (
                      <span className={row.bestPlacement === 1 ? "text-ember" : "text-muted"}>
                        #{row.bestPlacement}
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
        <span>数据口径：选手归属战队 · 赛季总榜</span>
        <span>场均击杀 = 击杀 ÷ 对局</span>
      </div>

      <PlayerCardDialog {...playerCard.dialogProps} />
    </Panel>
  );
}

export default PlayersBoard;


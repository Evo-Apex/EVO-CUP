import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Crosshair,
  Gamepad2,
  Radar,
  RefreshCw,
  Skull,
  Trophy,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { CountUp } from "@/components/fx/CountUp";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { EmptyState, Stat, TeamLogo } from "@/components/hud";
import { Button } from "@/components/ui/button";

import { Progress, Skeleton } from "@/components/ui/misc";
import { api } from "@/lib/api";
import type { PointsOverview as PointsOverviewData } from "@/lib/types";
import { cn } from "@/lib/utils";
import { pointsKey } from "./keys";
import { Panel } from "./panel";

type MetricKey = "tournaments" | "teams" | "players" | "matches" | "kills";

const METRICS: {
  key: MetricKey;
  labelKey: string;
  labelFallback: string;
  hint: string;
  icon: LucideIcon;
  accent: "ember" | "ion" | "flare";
}[] = [
  { key: "tournaments", labelKey: "points.tournaments", labelFallback: "赛事", hint: "赛季收录", icon: Trophy, accent: "ember" },
  { key: "teams", labelKey: "points.teams", labelFallback: "战队", hint: "有效参赛", icon: UsersRound, accent: "flare" },
  { key: "players", labelKey: "points.playersCount", labelFallback: "选手", hint: "实名选手", icon: Crosshair, accent: "ion" },
  { key: "matches", labelKey: "points.matches", labelFallback: "对局", hint: "已结算局", icon: Gamepad2, accent: "ember" },
  { key: "kills", labelKey: "points.kills", labelFallback: "击杀", hint: "累计击杀", icon: Skull, accent: "flare" },
];

function topRankClass(index: number): string {
  if (index === 0) return "text-ember";
  if (index === 1) return "text-ion";
  if (index === 2) return "text-flare";
  return "text-muted";
}

function PanelHead({
  icon: Icon,
  title,
  meta,
}: {
  icon: LucideIcon;
  title: string;
  meta: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <Icon className="h-3.5 w-3.5 text-ember" />
        <h3 className="font-display text-sm font-semibold uppercase tracking-[0.14em] text-white">
          {title}
        </h3>
      </div>
      <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">{meta}</span>
    </div>
  );
}

/**
 * 总览：五项赛季统计 + 领跑战队 Top5 + 击杀榜 Top5 + 计分口径。
 * 宽屏按 12 栏铺满，窄屏逐块堆叠。
 */
export function PointsOverview({ className }: { className?: string }) {
  const { t } = useTranslation();

  const query = useQuery({
    // 一份总榜一个缓存键：组别已经合并，不再按 division 分桶
    queryKey: pointsKey("overview"),
    // 请求不再带 division：后端把它当无效参数忽略
    queryFn: () => api.get<PointsOverviewData>("/points/overview"),
  });

  const data = query.data;
  const topTeams = data?.topTeams ?? [];
  const topPlayers = data?.topPlayers ?? [];
  const maxTeamPoints = Math.max(1, ...topTeams.map((team) => team.points));

  if (query.isLoading) {
    return (
      <div className={cn("grid grid-cols-12 gap-4", className)}>
        <div className="col-span-12 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-[92px] w-full" />
          ))}
        </div>
        <Skeleton className="col-span-12 h-[332px] xl:col-span-7" />
        <Skeleton className="col-span-12 h-[332px] xl:col-span-5" />
        <Skeleton className="col-span-12 h-32" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className={className}>
        <EmptyState
          icon={<Radar className="h-8 w-8" />}
          title="总览数据加载失败"
          description={query.error?.message ?? "后端积分总览接口未就绪，稍后重试。"}
          action={
            <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t("common.retry", "重试")}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className={cn("grid grid-cols-12 gap-4", className)}>
      {/* 01 · 赛季五项统计 */}
      <div className="col-span-12 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {METRICS.map((metric) => {
          const Icon = metric.icon;
          const value = data?.[metric.key] ?? 0;
          return (
            <SpotlightCard
              key={metric.key}
              className="clip-notch-sm border-line/80 bg-panel/50 p-3.5 transition-colors hover:border-ember/40"
            >
              <div className="flex items-start justify-between gap-2">
                <Stat
                  label={t(metric.labelKey, metric.labelFallback)}
                  value={<CountUp to={value} duration={900} />}
                  accent={metric.accent}
                  className="border-l-0 pl-0"
                />
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted/70" />
              </div>
              <div className="mt-2.5 flex items-center gap-1.5 border-t border-line/50 pt-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                <span className="h-1 w-1 rounded-full bg-ember" />
                {metric.hint}
              </div>
            </SpotlightCard>
          );
        })}
      </div>

      {/* 02 · 领跑战队 Top5 */}
      <Panel className="col-span-12 flex flex-col overflow-hidden p-0 xl:col-span-7">
        <PanelHead
          icon={Trophy}
          title={t("points.topTeams", "领跑战队")}
          meta={`${t("points.points", "积分")} TOP 5 · 赛季总榜`}
        />
        {topTeams.length === 0 ? (
          <p className="px-4 py-10 text-center text-xs leading-relaxed text-muted">
            {t("points.noData", "暂无积分数据")}
          </p>
        ) : (
          <ul className="divide-y divide-line/40">
            {topTeams.slice(0, 5).map((team, index) => (
              <li key={team.teamId} className="px-4 py-2.5">
                <Link
                  to={`/teams/${team.teamId}`}
                  className="group flex items-center gap-3 transition-colors"
                >
                  <span
                    className={cn(
                      "w-6 shrink-0 font-display text-sm font-bold tabular-nums",
                      topRankClass(index),
                    )}
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <TeamLogo src={team.logoUrl} name={team.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-display text-[13px] font-semibold tracking-wide text-ink transition-colors group-hover:text-ember">
                      {team.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                      <span>{team.tag || "—"}</span>
                      <span className="text-line">/</span>
                      <span className="inline-flex items-center gap-1">
                        <Trophy className="h-2.5 w-2.5" />
                        {t("points.wins", "吃鸡")} {team.wins}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-display text-base font-bold leading-none tabular-nums text-ember">
                      <CountUp to={team.points} duration={800} />
                    </div>
                    <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                      {t("points.points", "积分")}
                    </div>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted/50 transition-colors group-hover:text-ember" />
                </Link>
                <Progress
                  value={(team.points / maxTeamPoints) * 100}
                  className="mt-2 h-[3px] bg-line/40"
                />
              </li>
            ))}
          </ul>
        )}
        <div className="mt-auto flex items-center justify-between border-t border-line/60 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
          <span>ALGS 名次分 + 击杀分累计</span>
          <Link to="/points?tab=standings" className="text-ember/80 transition-colors hover:text-ember">
            {t("points.standings", "排名榜")} →
          </Link>
        </div>
      </Panel>

      {/* 03 · 击杀榜 Top5 */}
      <Panel className="col-span-12 flex flex-col overflow-hidden p-0 xl:col-span-5">
        <PanelHead
          icon={Crosshair}
          title={t("points.topPlayers", "击杀榜")}
          meta={`${t("points.kills", "击杀")} TOP 5`}
        />
        {topPlayers.length === 0 ? (
          <p className="px-4 py-10 text-center text-xs leading-relaxed text-muted">
            {t("points.noData", "暂无积分数据")}
          </p>
        ) : (
          <ul className="divide-y divide-line/40">
            {topPlayers.slice(0, 5).map((player, index) => (
              <li
                key={player.userId}
                className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.03]"
              >
                <span
                  className={cn(
                    "w-6 shrink-0 font-display text-sm font-bold tabular-nums",
                    topRankClass(index),
                  )}
                >
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-[13px] font-semibold tracking-wide text-ink">
                    {player.username}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                    {player.teamName || "—"}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="font-display text-base font-bold leading-none tabular-nums text-flare">
                    <CountUp to={player.kills} duration={800} />
                  </div>
                  <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    {player.matches} {t("points.matches", "对局")} · {t("points.best", "最佳名次")} #
                    {player.bestPlacement}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-auto flex items-center justify-between border-t border-line/60 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
          <span>选手数据归属所在战队</span>
          <Link to="/points?tab=players" className="text-ember/80 transition-colors hover:text-ember">
            {t("points.players", "选手数据")} →
          </Link>
        </div>
      </Panel>

      {/* 04 · 计分口径：组别合并成一份总榜后，这里只讲「分怎么算」 */}
      <Panel className="col-span-12 grid gap-4 p-4 sm:p-5 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
            SCORING MODEL
          </div>
          <h3 className="mt-1 font-display text-xl font-bold uppercase tracking-[0.04em] text-white">
            计分口径
          </h3>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            整个赛季一份总榜：所有有效赛事的名次分与击杀分累计，不再按组别拆分统计。
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-3 lg:col-span-8">
          {[
            {
              title: "ALGS 积分",
              code: "PLACEMENT + KILLS",
              text: "名次分按 ALGS 名次分表结算，1 击杀 = 1 分，单局击杀上限以赛事设定为准。",
              tone: "text-ember",
            },
            {
              title: "ELO 评分",
              code: "PER PLAYER",
              text: "EVO 计分模式逐局结算个人 ELO，归选手本人，与赛事榜、战队积分互不影响。",
              tone: "text-flare",
            },
            {
              title: "数据归属",
              code: "TEAM → PLAYER",
              text: "战队的赛事成绩分摊到队内每位选手；选手卡片与个人档案展示自己那份。",
              tone: "text-ion",
            },
          ].map((item) => (
            <div key={item.title} className="border border-line/60 bg-black/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className={cn("font-display text-[13px] font-semibold tracking-[0.06em]", item.tone)}>
                  {item.title}
                </span>
                <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
                  {item.code}
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{item.text}</p>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line/60 pt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-muted lg:col-span-12">
          <span className="flex items-center gap-1.5">
            <span className="h-1 w-1 rounded-full bg-ember" />
            同分顺位：积分 → 吃鸡数 → 击杀数 → 最佳名次
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1 w-1 rounded-full bg-flare" />
            赛点制场次按门槛分单独标注
          </span>
        </div>
      </Panel>
    </div>
  );
}

export default PointsOverview;


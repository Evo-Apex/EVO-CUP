// 波 P77：赛程视图——进度总览 + 每局紧凑网格卡。
// 波 P84：进度卡滚出视口后出粘性迷你进度条（IntersectionObserver 驱动，
// 移动端长列表滚动时进度不丢）。
//
// 和对局战绩（MatchFeed）同一个数据源（GET /tournaments/:id/matches），
// 两种看法：战绩是「读每局细节」的流水账，赛程是「一眼看完整个赛事
// 推进到哪了」的总览——录了几局、哪局在打、哪局还没开。
import { CalendarClock, CalendarDays, ChevronDown, Swords } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState, TeamLogo } from "@/components/hud";
import { api, qk } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { tournamentMapLabel } from "@/lib/maps";
import { cn } from "@/lib/utils";
import type { MatchLegendsView, MatchView } from "@/lib/types";

const STATUS_META: Record<MatchView["status"], { label: string; tone: BadgeProps["tone"]; dot: string }> = {
  scheduled: { label: "待开赛", tone: "default", dot: "bg-muted/60" },
  live: { label: "进行中", tone: "ion", dot: "bg-ion animate-pulse" },
  completed: { label: "已完赛", tone: "success", dot: "bg-success" },
};

function placementAccent(placement: number): string {
  if (placement === 1) return "text-[#ffd166]";
  if (placement === 2) return "text-ion";
  if (placement === 3) return "text-flare";
  return "text-muted";
}

/**
 * 波 P89：展开面板里的传奇选择——展开才挂载（条件渲染即天然 enabled 门），
 * 按队分组出图标+中文名的 chips。没录传奇的局整行不显示，不占地方。
 */
function MatchLegendPicks({
  match,
  teamNames,
}: {
  match: MatchView;
  teamNames: Record<string, string>;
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
    <div className="space-y-1.5 border-b border-line/50 bg-black/20 px-3.5 py-2">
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

export function MatchSchedule({ matches, className }: { matches: MatchView[]; className?: string }) {
  const total = matches.length;
  const completed = matches.filter((m) => m.status === "completed").length;
  const live = matches.filter((m) => m.status === "live").length;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const ordered = [...matches].sort((a, b) => a.matchNumber - b.matchNumber);
  // 波 P88：点卡头展开细节（开赛→完赛时间线 + 用时）。手风琴语义——一次只开一张。
  const [expanded, setExpanded] = useState<string | null>(null);

  // 波 P84：进度卡滚出视口（向上滚过）才出迷你条——回滚到顶时大卡回来，迷你条让位。
  const progressRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = progressRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => setStuck(!entry.isIntersecting && entry.boundingClientRect.top < 0),
      { threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div className={cn("space-y-3", className)}>
      {/* 波 P84：粘性迷你进度条（进度卡滚出后接管） */}
      <div
        aria-hidden={!stuck}
        className={cn(
          "sticky top-0 z-20 transition-opacity duration-200",
          stuck ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <div className="flex items-center gap-3 border border-line/70 bg-black/85 px-3 py-1.5 backdrop-blur">
          <CalendarClock className="h-3.5 w-3.5 shrink-0 text-ion" />
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
            已录 <span className="text-ink">{completed}</span> / {total} 局
          </span>
          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-ion to-ember transition-[width] duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ember">{pct}%</span>
        </div>
      </div>

      {/* 进度总览 */}
      <Card className="p-4" ref={progressRef}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-display text-sm font-semibold uppercase tracking-[0.18em] text-ink">
            <CalendarClock className="h-4 w-4 text-ion" />
            赛程进度
          </span>
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs tabular-nums text-muted">
              已录 <span className="text-ink">{completed}</span> / {total} 局
            </span>
            {total > 0 ? (
              <a
                href={`/api/tournaments/${ordered[0].tournamentId}/schedule.ics`}
                download
                className="flex items-center gap-1.5 border border-line/70 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted transition-colors hover:border-ion/50 hover:text-ion"
                title="导入系统日历（报名截止 / 开赛 / 有时间的对局）"
              >
                <CalendarDays className="h-3.5 w-3.5" />
                日历 .ics
              </a>
            ) : null}
          </div>
        </div>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-ion to-ember transition-[width] duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[12px] tracking-[0.1em] text-muted">
          <span>待开赛 <span className="tabular-nums text-ink">{total - completed - live}</span></span>
          {live > 0 ? (
            <span>进行中 <span className="tabular-nums text-ion">{live}</span></span>
          ) : null}
          <span>已完赛 <span className="tabular-nums text-ink">{completed}</span></span>
          {total > 0 ? <span className="ml-auto tabular-nums">{pct}%</span> : null}
        </div>
      </Card>

      {/* 每局网格 */}
      {total === 0 ? (
        <EmptyState
          icon={<Swords className="h-8 w-8" />}
          title="还没有排入对局"
          description="组织者创建对局后，这里按局次展示整个赛事的推进情况。"
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {ordered.map((match) => {
            const meta = STATUS_META[match.status] ?? STATUS_META.scheduled;
            const results = match.results ?? [];
            const orderedResults = [...results].sort((a, b) => a.placement - b.placement);
            const mapName = tournamentMapLabel(match.mapName);
            const isOpen = expanded === match.id;
            // 波 P88：开赛→完赛用时（分钟）。
            const durationMin =
              match.startedAt && match.finishedAt
                ? Math.max(0, Math.round((Date.parse(match.finishedAt) - Date.parse(match.startedAt)) / 60000))
                : null;
            // 波 P89：teamId → 队名（传奇 chips 用）。
            const teamNameById: Record<string, string> = {};
            for (const r of results) teamNameById[r.teamId] = r.teamName;

            return (
              <Card key={match.id} className="overflow-hidden p-0">
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : match.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2.5 text-left"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", meta.dot)} />
                    <span className="font-display text-base font-bold leading-none tracking-[0.06em] text-white">
                      M{match.matchNumber}
                    </span>
                    <span className="truncate font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                      {mapName || "地图待定"}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    <ChevronDown
                      className={cn("h-3.5 w-3.5 text-muted transition-transform duration-200", isOpen && "rotate-180")}
                    />
                  </span>
                </button>

                {/* 波 P88：展开面板——开赛/完赛时间线 + 用时。 */}
                {isOpen && (match.startedAt || match.finishedAt) ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line/50 bg-black/20 px-3.5 py-2 font-mono text-[11px] tracking-[0.1em] text-muted">
                    {match.startedAt ? <span>开赛 {formatTime(match.startedAt)}</span> : null}
                    {match.finishedAt ? <span>完赛 {formatTime(match.finishedAt)}</span> : null}
                    {durationMin != null ? (
                      <span className="ml-auto tabular-nums text-ink">
                        用时 {durationMin >= 60 ? `${Math.floor(durationMin / 60)} 时 ${durationMin % 60} 分` : `${durationMin} 分`}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* 波 P89：展开面板里的传奇选择（没录就不渲染）。 */}
                {isOpen ? <MatchLegendPicks match={match} teamNames={teamNameById} /> : null}

                {orderedResults.length === 0 ? (
                  <p className="px-3.5 py-6 text-center text-xs leading-relaxed text-muted">
                    录入后显示队伍与成绩
                  </p>
                ) : (
                  <ul className="divide-y divide-line/40">
                    {orderedResults.map((result) => (
                      <li key={result.teamId} className="flex items-center gap-2 px-3.5 py-1.5">
                        <span
                          className={cn(
                            "w-6 shrink-0 font-mono text-[12px] font-semibold tabular-nums",
                            placementAccent(result.placement),
                          )}
                        >
                          #{result.placement}
                        </span>
                        <TeamLogo src={result.logoUrl} name={result.teamName} size="xs" />
                        <span className="min-w-0 flex-1 truncate font-display text-[13px] font-semibold tracking-wide text-ink">
                          {result.teamName}
                          {result.teamTag && result.teamTag !== result.teamName ? (
                            <span className="ml-1.5 font-mono text-[10px] font-normal tracking-[0.12em] text-muted">
                              [{result.teamTag}]
                            </span>
                          ) : null}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-flare">
                          {result.kills}杀
                        </span>
                        <span className="w-12 shrink-0 text-right font-display text-[13px] font-bold tabular-nums text-ember">
                          {result.points}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {match.finishedAt ? (
                  <div className="border-t border-line/50 bg-black/20 px-3.5 py-1.5 font-mono text-[11px] tracking-[0.14em] text-muted">
                    完赛 {formatTime(match.finishedAt)}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default MatchSchedule;
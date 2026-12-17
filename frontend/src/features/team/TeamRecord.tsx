import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import type { TeamRecordView } from "@/lib/types";
import { cn } from "@/lib/utils";

const GOLD = "text-[#ffd166] [[data-mode=light]_&]:text-[#8a6100]";

/** 前三名的颜色和积分榜（StandingsTable）一样；0 是没有名次。 */
const RANK_TONE: Record<number, string> = { 0: "text-muted", 1: GOLD, 2: "text-ion", 3: "text-flare" };

function Total({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="bg-panel px-4 py-3">
      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div className={cn("mt-1 font-display text-3xl font-bold leading-none tabular-nums", tone ?? "text-ink")}>
        {value}
      </div>
    </div>
  );
}

/** 一场比赛：左边总名次，中间赛事和每一局的名次，右边击杀和积分。 */
function EventRow({ item }: { item: TeamRecordView["items"][number] }) {
  return (
    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3 p-4 sm:grid-cols-[4.5rem_minmax(0,1fr)_auto]">
      <div>
        <div
          className={cn(
            "font-display text-3xl font-bold leading-none tabular-nums",
            RANK_TONE[item.rank] ?? "text-ink",
          )}
        >
          {item.rank > 0 ? `#${item.rank}` : "—"}
        </div>
        {item.rank > 0 ? <div className="mt-1.5 text-[12px] text-muted">共 {item.teams} 队</div> : null}
      </div>

      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            to={`/tournaments/${item.tournamentId}`}
            className="max-w-full truncate font-display text-base font-semibold tracking-[0.04em] text-ink transition-colors hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
            title={item.title}
          >
            {item.title}
          </Link>
          {item.champion ? (
            <span className={cn("inline-flex items-center gap-1 text-[12px] font-semibold", GOLD)}>
              <Trophy className="h-3.5 w-3.5" aria-hidden />
              冠军
            </span>
          ) : item.status !== "finished" ? (
            <Badge tone="flare">进行中</Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-[12px] text-muted">{formatFullDateTime(item.startsAt)}</div>
        {item.matches.length > 0 ? (
          <ol className="mt-2 flex flex-wrap gap-1.5" aria-label="每一局的名次">
            {item.matches.map((match) => (
              <li
                key={match.matchNumber}
                title={`第 ${match.matchNumber} 局${match.mapName ? ` · ${match.mapName}` : ""} · 第 ${match.placement} 名 · ${match.kills} 杀`}
                className={cn(
                  "min-w-9 border px-1.5 py-0.5 text-center font-mono text-[12px] tabular-nums",
                  match.placement === 1 ? cn("border-[#ffd166]/60 bg-[#ffd166]/10 font-semibold", GOLD) : "border-line/70 text-muted",
                )}
              >
                #{match.placement}
              </li>
            ))}
          </ol>
        ) : null}
      </div>

      <dl className="col-start-2 flex gap-5 sm:col-start-3 sm:text-right">
        <div className="flex items-baseline gap-1.5 sm:block">
          <dt className="text-[12px] text-muted">击杀</dt>
          <dd className="font-display text-lg font-bold tabular-nums text-ink">{item.kills}</dd>
        </div>
        <div className="flex items-baseline gap-1.5 sm:block">
          <dt className="text-[12px] text-muted">积分</dt>
          <dd className="font-display text-lg font-bold tabular-nums text-ember">{item.points}</dd>
        </div>
      </dl>
    </li>
  );
}

/** 战队页的「参赛记录」（2026-12-16 维护者要的）：总览 + 最近 10 场，谁都能看。 */
export function TeamRecord({ teamId }: { teamId: string }) {
  const query = useQuery({
    queryKey: ["team-record", teamId],
    queryFn: () => api.get<TeamRecordView>(`/teams/${teamId}/record`),
    enabled: Boolean(teamId),
  });
  const record = query.data;

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">02 / RECORD</span>
            <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent" />
          </div>
          <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">参赛记录</h2>
        </div>
        {record && record.events > record.items.length ? (
          <span className="text-[12px] text-muted">最近 {record.items.length} 场</span>
        ) : null}
      </div>

      {query.isLoading ? (
        <Card className="p-4 text-xs text-muted">正在加载参赛记录…</Card>
      ) : query.isError ? (
        <Card className="p-4 text-xs text-ember">{(query.error as Error).message}</Card>
      ) : !record || record.events === 0 ? (
        <Card className="p-4 text-[13px] text-muted">还没有打过比赛</Card>
      ) : (
        <Card className="p-0">
          <div className="grid grid-cols-2 gap-px border-b border-line/60 bg-line/60 sm:grid-cols-4">
            <Total label="参赛" value={record.events} />
            <Total label="冠军" value={record.championships} tone={record.championships > 0 ? GOLD : undefined} />
            <Total label="吃鸡" value={record.wins} />
            <Total label="局均击杀" value={record.games > 0 ? (record.kills / record.games).toFixed(2) : "—"} />
          </div>
          <ul className="divide-y divide-line/60">
            {record.items.map((item) => (
              <EventRow key={item.tournamentId} item={item} />
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

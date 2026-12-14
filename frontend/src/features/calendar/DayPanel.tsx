import { format } from "date-fns";
import { ArrowRight, CalendarOff, KeyRound, MapPin, Swords, Users } from "lucide-react";
import { Link } from "react-router-dom";

import { RegStatusBadge, TournamentStatusBadge } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { CountUp } from "@/components/fx/CountUp";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { formatLabel, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "@/lib/types";

import { eventStyle, weekdayLabel } from "@/features/calendar/useCalendar";

export interface DayPanelProps {
  date: Date;
  events: CalendarEvent[];
  isLoading?: boolean;
  className?: string;
}

function metaLine(event: CalendarEvent): string {
  const parts: string[] = [event.tournamentTitle];
  if (event.matchNumber) parts.push(`第 ${event.matchNumber} 局`);
  if (event.mapName) parts.push(event.mapName);
  return parts.join(" · ");
}

/**
 * 右侧当日面板：选中日期的事件时间线。
 * 每条节点可直达赛事详情，并展示报名状态、队伍与房间码解锁情况。
 */
export function DayPanel({ date, events, isLoading, className }: DayPanelProps) {
  const reminderCount = events.filter((event) => event.type === "my_checkin").length;

  return (
    <SpotlightCard
      className={cn(
        "h-full hud-frame border border-line/80 bg-panel/70 [&>div]:flex [&>div]:h-full [&>div]:min-h-[30rem] [&>div]:flex-col",
        className,
      )}
    >
      <div className="relative flex items-start justify-between gap-3 border-b border-line/70 px-4 py-3">
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative">
          <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
            SELECTED DAY / 当日计划
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="font-display text-3xl font-bold leading-none text-white tabular-nums">
              {format(date, "dd")}
            </span>
            <span className="text-xs text-muted">
              {format(date, "yyyy 年 MM 月")} · {weekdayLabel(date)}
            </span>
          </div>
        </div>
        <div className="relative text-right">
          <div className="font-display text-2xl font-bold leading-none text-ember tabular-nums">
            <CountUp to={events.length} duration={500} />
          </div>
          <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">个节点</div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-16 animate-pulse border border-line/60 bg-white/[0.03]" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <div className="flex h-full min-h-56 flex-col items-center justify-center gap-3 px-2 text-center">
            <CalendarOff className="h-9 w-9 text-muted/50" />
            <p className="font-display text-base tracking-wide text-ink">今天没有安排，去赛事矩阵看看</p>
            <p className="max-w-56 text-[13px] leading-relaxed text-muted">
              换个日期，或者直接报名下一场社区赛，把空白填满。
            </p>
            <Link to="/tournaments">
              <Button size="sm" variant="secondary">
                浏览赛事
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </div>
        ) : (
          <ol className="relative space-y-0">
            {events.map((event, index) => {
              const style = eventStyle(event.type);
              const last = index === events.length - 1;
              return (
                <li key={event.id} className={cn("relative pl-5", last ? "pb-1" : "pb-4")}>
                  <span aria-hidden className="absolute left-[3px] top-2 bottom-0 w-px bg-line/70" />
                  <span
                    aria-hidden
                    className={cn(
                      "absolute left-0 top-1.5 h-2 w-2 rotate-45 border border-void",
                      style.dot,
                      style.pulse && "animate-hud-pulse",
                    )}
                  />
                  <Link
                    to={`/tournaments/${event.tournamentSlug}`}
                    className="group block -mx-2 px-2 py-1 transition-colors hover:bg-white/[0.035]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12px] font-semibold tabular-nums text-ink">
                        {formatTime(event.startsAt)}
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center border px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em]",
                          style.badge,
                        )}
                      >
                        {style.label}
                      </span>
                      <TournamentStatusBadge status={event.status} />
                    </div>

                    <div className="mt-1 font-display text-sm font-semibold leading-snug text-white transition-colors group-hover:text-ember">
                      {event.title}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 truncate text-[12px] text-muted">
                      <Swords className="h-3 w-3 shrink-0 text-muted/70" />
                      <span className="truncate">{metaLine(event)}</span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {event.myStatus ? <RegStatusBadge status={event.myStatus} /> : null}
                      {event.teamName ? (
                        <span className="inline-flex items-center gap-1 border border-line/80 bg-black/30 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                          <Users className="h-2.5 w-2.5" />
                          {event.teamName}
                        </span>
                      ) : null}
                      <span className="inline-flex items-center gap-1 border border-line/80 bg-black/30 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                        {formatLabel(event.format)}
                      </span>
                      {event.roomCodeReady ? (
                        <span className="inline-flex items-center gap-1 border border-ion/40 bg-ion/10 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ion">
                          <KeyRound className="h-2.5 w-2.5" />
                          房间码已解锁
                        </span>
                      ) : null}
                      {event.mapName ? (
                        <span className="inline-flex items-center gap-1 border border-line/80 bg-black/30 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                          <MapPin className="h-2.5 w-2.5" />
                          {event.mapName}
                        </span>
                      ) : null}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line/70 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.16em]">
        <span className="truncate text-muted">
          {reminderCount > 0 ? `含 ${reminderCount} 条我的签到提醒` : "点击节点进入赛事详情"}
        </span>
        <Link to="/tournaments" className="shrink-0 text-muted transition-colors hover:text-ember">
          赛事矩阵 →
        </Link>
      </div>
    </SpotlightCard>
  );
}

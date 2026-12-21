import { useMemo, useState } from "react";
import { addMonths, format, startOfDay } from "date-fns";
import { Link } from "react-router-dom";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

import { MonthGrid } from "@/features/calendar/MonthGrid";
import { dayKey, useCalendarEvents } from "@/features/calendar/useCalendar";
import type { CalendarEvent } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * 波 P29：赛事页顶部的作战日历条。
 *
 * 原 /calendar 独立页并进 /tournaments：月格 + 事件 chip 原样复用
 * MonthGrid / useCalendarEvents，右侧补一条「选中日」事件清单，
 * 点 chip 直接跳对应赛事详情。翻月按钮 + 回今天，和旧页同款手感。
 */
export function CalendarStrip() {
  const [month, setMonth] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  const { eventsByDay, isLoading } = useCalendarEvents(month);

  const selectedEvents = useMemo(
    () => eventsByDay.get(dayKey(selected)) ?? [],
    [eventsByDay, selected],
  );

  return (
    <section className="border border-line/70 bg-void/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-3">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-ember" />
          <h2 className="font-display text-sm font-semibold uppercase tracking-[0.18em] text-ink">
            作战日历
          </h2>
          <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
            {format(month, "yyyy 年 MM 月")}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="上个月"
            onClick={() => setMonth(addMonths(month, -1))}
            className="flex h-7 w-7 items-center justify-center border border-line/80 text-muted transition-colors hover:text-ink"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              const today = startOfDay(new Date());
              setMonth(today);
              setSelected(today);
            }}
            className="h-7 border border-line/80 px-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted transition-colors hover:text-ink"
          >
            今天
          </button>
          <button
            type="button"
            aria-label="下个月"
            onClick={() => setMonth(addMonths(month, 1))}
            className="flex h-7 w-7 items-center justify-center border border-line/80 text-muted transition-colors hover:text-ink"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="grid lg:grid-cols-[1fr_20rem]">
        <MonthGrid
          month={month}
          selectedDate={selected}
          eventsByDay={eventsByDay}
          onSelectDate={setSelected}
          isLoading={isLoading}
        />
        <aside className="border-t border-line/70 bg-panel/40 lg:border-l lg:border-t-0">
          <div className="border-b border-line/60 px-3.5 py-2.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
            {format(selected, "MM 月 dd 日")} · {selectedEvents.length} 项
          </div>
          <div className="max-h-64 space-y-1.5 overflow-y-auto p-2.5 lg:max-h-[42rem]">
            {selectedEvents.length === 0 ? (
              <p className="px-1 py-6 text-center text-xs text-muted">这一天没有安排</p>
            ) : (
              selectedEvents.map((event) => <DayEvent key={event.id} event={event} />)
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

const TYPE_TONE: Record<string, string> = {
  tournament: "border-ion/50 text-ion",
  deadline: "border-flare/50 text-flare",
  match: "border-ember/50 text-ember",
};

function DayEvent({ event }: { event: CalendarEvent }) {
  const href = event.tournamentId
    ? `/tournaments/${encodeURIComponent(event.tournamentId)}`
    : undefined;
  const body = (
    <>
      <div className="flex items-center gap-1.5">
        <span
          className={cn(
            "border px-1 py-px font-mono text-[10px] uppercase tracking-[0.14em]",
            TYPE_TONE[event.type] ?? "border-line/70 text-muted",
          )}
        >
          {event.type}
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted">
          {format(new Date(event.startsAt), "HH:mm")}
        </span>
      </div>
      <div className="mt-1 truncate font-display text-[13px] font-semibold text-ink">
        {event.title}
      </div>
      {event.subtitle ? (
        <div className="mt-0.5 truncate font-mono text-[11px] text-muted">{event.subtitle}</div>
      ) : null}
    </>
  );
  if (!href) return <div className="border border-line/60 bg-white/[0.02] p-2.5">{body}</div>;
  return (
    <Link
      to={href}
      className="block border border-line/60 bg-white/[0.02] p-2.5 transition-colors hover:border-ember/40"
    >
      {body}
    </Link>
  );
}
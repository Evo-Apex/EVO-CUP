import { useMemo } from "react";
import { format, isSameDay, isSameMonth, isToday, startOfDay } from "date-fns";

import { Skeleton } from "@/components/ui/misc";
import { EventChip } from "@/features/calendar/EventChip";
import {
  MONDAY_FIRST,
  WEEKDAY_EN,
  WEEKDAY_LABELS,
  buildMonthCells,
  dayKey,
} from "@/features/calendar/useCalendar";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "@/lib/types";

const MAX_CHIPS = 3;

export interface MonthGridProps {
  month: Date;
  selectedDate: Date;
  eventsByDay: Map<string, CalendarEvent[]>;
  onSelectDate: (date: Date) => void;
  isLoading?: boolean;
}

interface DayCellProps {
  cell: Date;
  month: Date;
  selectedDate: Date;
  events: CalendarEvent[];
  onSelectDate: (date: Date) => void;
}

function DayCell({ cell, month, selectedDate, events, onSelectDate }: DayCellProps) {
  const inMonth = isSameMonth(cell, month);
  const today = isToday(cell);
  const selected = isSameDay(cell, selectedDate);
  const visible = events.slice(0, MAX_CHIPS);
  const overflow = events.length - visible.length;

  return (
    <div
      className={cn(
        "group relative flex min-h-[7.25rem] flex-col gap-1 p-1.5 transition-colors",
        inMonth ? "bg-void/80" : "bg-void/40",
        selected ? "bg-ember/[0.07]" : "hover:bg-panel/70",
      )}
    >
      <button
        type="button"
        onClick={() => onSelectDate(cell)}
        aria-label={`选择 ${format(cell, "yyyy 年 MM 月 dd 日")}`}
        aria-pressed={selected}
        className="absolute inset-0 z-0 cursor-pointer"
      />

      {selected ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 z-20 border-2 border-ember/90 shadow-[inset_0_0_18px_-6px_rgba(255,46,67,0.8)]" />
      ) : null}

      <div className="pointer-events-none relative z-10 flex items-center justify-between gap-1">
        <span
          className={cn(
            "flex h-6 min-w-6 items-center justify-center px-1 font-display text-sm font-bold tabular-nums",
            today
              ? "bg-ember text-white shadow-[0_0_16px_-4px_rgba(255,46,67,0.9)]"
              : inMonth
                ? "text-ink"
                : "text-muted/50",
          )}
        >
          {format(cell, "d")}
        </span>
        {events.length > 0 ? (
          <span className="font-mono text-[11px] tabular-nums text-muted/70">{events.length}</span>
        ) : null}
      </div>

      <div className="pointer-events-none relative z-10 flex min-w-0 flex-col gap-1">
        {visible.map((event) => (
          <EventChip key={event.id} event={event} dimmed={!inMonth} />
        ))}
        {overflow > 0 ? (
          <span className="px-1 font-mono text-[11px] tracking-[0.1em] text-ember/80">
            +{overflow} 更多
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 月视图：桌面 7 列完整网格（周一开头），移动端退化为按日期分组的紧凑列表。
 */
export function MonthGrid({ month, selectedDate, eventsByDay, onSelectDate, isLoading }: MonthGridProps) {
  const cells = useMemo(() => buildMonthCells(month), [month]);

  const monthDays = useMemo(() => cells.filter((cell) => isSameMonth(cell, month)), [cells, month]);

  /** 移动端只列有排期的日子；今天即使空着也保留一行。 */
  const mobileDays = useMemo(() => {
    const scheduled = monthDays.filter((cell) => (eventsByDay.get(dayKey(cell))?.length ?? 0) > 0);
    const today = new Date();
    if (isSameMonth(today, month) && !scheduled.some((cell) => isSameDay(cell, today))) {
      return [...scheduled, startOfDay(today)].sort((a, b) => a.getTime() - b.getTime());
    }
    return scheduled;
  }, [monthDays, eventsByDay, month]);

  if (isLoading) {
    return (
      <div>
        <div className="hidden grid-cols-7 gap-px border border-line/80 bg-line/40 lg:grid">
          {Array.from({ length: 35 }).map((_, index) => (
            <div key={index} className="min-h-[7.25rem] animate-pulse bg-void/70" />
          ))}
        </div>
        <div className="space-y-2 lg:hidden">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-16 w-full" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* 桌面：完整月网格 */}
      <div className="hidden overflow-hidden border border-line/80 lg:block">
        <div className="grid grid-cols-7 border-b border-line/70 bg-black/40">
          {MONDAY_FIRST.map((weekday) => (
            <div
              key={weekday}
              className={cn(
                "flex items-baseline justify-between border-r border-line/50 px-2 py-1.5 last:border-r-0",
                weekday === 0 || weekday === 6 ? "text-flare/80" : "text-muted",
              )}
            >
              <span className="font-display text-[12px] font-semibold uppercase tracking-[0.16em]">
                {WEEKDAY_LABELS[weekday]}
              </span>
              <span className="font-mono text-[11px] tracking-[0.18em] text-muted/50">
                {WEEKDAY_EN[weekday]}
              </span>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-px bg-line/40">
          {cells.map((cell) => {
            const key = dayKey(cell);
            return (
              <DayCell
                key={key}
                cell={cell}
                month={month}
                selectedDate={selectedDate}
                events={eventsByDay.get(key) ?? []}
                onSelectDate={onSelectDate}
              />
            );
          })}
        </div>
      </div>

      {/* 移动端：按日期分组的紧凑列表 */}
      <div className="lg:hidden">
        {mobileDays.length === 0 ? (
          <div className="border border-dashed border-line/80 bg-black/20 px-4 py-8 text-center text-xs text-muted">
            本月还没有排期，切到下个月看看。
          </div>
        ) : (
          <div className="divide-y divide-line/60 border border-line/80">
            {mobileDays.map((cell) => {
              const key = dayKey(cell);
              const events = eventsByDay.get(key) ?? [];
              const today = isToday(cell);
              const selected = isSameDay(cell, selectedDate);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSelectDate(cell)}
                  className={cn(
                    "flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors",
                    selected ? "bg-ember/10" : "hover:bg-white/[0.03]",
                  )}
                >
                  <span
                    className={cn(
                      "flex w-12 shrink-0 flex-col items-center border px-1 py-1",
                      today ? "border-ember/60 bg-ember/10" : "border-line/70 bg-black/30",
                    )}
                  >
                    <span
                      className={cn(
                        "font-mono text-[11px] uppercase tracking-[0.12em]",
                        today ? "text-ember" : "text-muted",
                      )}
                    >
                      {WEEKDAY_LABELS[cell.getDay()]}
                    </span>
                    <span
                      className={cn(
                        "font-display text-xl font-bold leading-tight tabular-nums",
                        today ? "text-ember" : "text-ink",
                      )}
                    >
                      {format(cell, "d")}
                    </span>
                  </span>

                  <span className="min-w-0 flex-1 space-y-1">
                    {events.length === 0 ? (
                      <span className="block text-[12px] text-muted/60">今天没有安排</span>
                    ) : (
                      events.slice(0, MAX_CHIPS).map((event) => <EventChip key={event.id} event={event} dense />)
                    )}
                    {events.length > MAX_CHIPS ? (
                      <span className="block font-mono text-[12px] text-ember/80">
                        还有 {events.length - MAX_CHIPS} 个节点
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

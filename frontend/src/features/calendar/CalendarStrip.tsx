import { useState } from "react";
import { addMonths, format, startOfDay } from "date-fns";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

import { MonthGrid } from "@/features/calendar/MonthGrid";
import { useCalendarEvents } from "@/features/calendar/useCalendar";

/**
 * 波 P29：赛事页的作战日历条。
 *
 * 原 /calendar 独立页并进 /tournaments：月格 + 事件 chip 原样复用
 * MonthGrid / useCalendarEvents，点 chip 直接跳对应赛事详情。翻月按钮 +
 * 回今天，和旧页同款手感。
 *
 * 波 P29c：右侧「选中日」面板删掉（爸爸嫌它空得占一整条高柱），月格吃满
 * 全宽；空出来的位置由 Tournaments 页塞 OPS BRIEF 看板。
 */
export function CalendarStrip() {
  const [month, setMonth] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  const { eventsByDay, isLoading } = useCalendarEvents(month);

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

      <MonthGrid
        month={month}
        selectedDate={selected}
        eventsByDay={eventsByDay}
        onSelectDate={setSelected}
        isLoading={isLoading}
      />
    </section>
  );
}
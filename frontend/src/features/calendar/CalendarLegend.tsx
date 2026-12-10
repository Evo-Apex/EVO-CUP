import { cn } from "@/lib/utils";
import type { CalendarEventType } from "@/lib/types";

import { EVENT_TYPE_ORDER, EVENT_TYPE_STYLE } from "@/features/calendar/useCalendar";

export interface CalendarLegendProps {
  className?: string;
  /** 传入则显示每种类型的节点数量。 */
  counts?: Partial<Record<CalendarEventType, number>>;
  /** 展示右侧的类型说明（桌面端用）。 */
  withHint?: boolean;
}

/** 事件类型图例：签到开启 / 签到截止 / 开赛 / 对局 / 我的签到提醒。 */
export function CalendarLegend({ className, counts, withHint = false }: CalendarLegendProps) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5", className)}>
      {EVENT_TYPE_ORDER.map((type) => {
        const style = EVENT_TYPE_STYLE[type];
        const count = counts?.[type];
        return (
          <span
            key={type}
            title={style.hint}
            className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.12em]"
          >
            <span
              aria-hidden
              className={cn("h-1.5 w-1.5 shrink-0 rotate-45", style.dot, style.pulse && "animate-hud-pulse")}
            />
            <span className={cn("whitespace-nowrap", style.accent)}>{style.label}</span>
            {count !== undefined ? (
              <span className="tabular-nums text-muted/70">{count}</span>
            ) : null}
          </span>
        );
      })}
      {withHint ? (
        <span className="hidden font-mono text-[12px] uppercase tracking-[0.12em] text-muted/60 xl:inline">
          · 红框 = 选中日期
        </span>
      ) : null}
    </div>
  );
}

import type { ReactNode } from "react";

import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "@/lib/types";

import { eventStyle } from "@/features/calendar/useCalendar";

export interface EventChipProps {
  event: CalendarEvent;
  /** 传入则渲染为可点击按钮；不传则渲染为纯展示条（避免按钮嵌套）。 */
  onClick?: () => void;
  /** 更紧凑的字号，用于横滑小卡。 */
  dense?: boolean;
  /** 上/下月补位日期的事件弱化显示。 */
  dimmed?: boolean;
  /** 是否显示时间前缀，默认显示。 */
  showTime?: boolean;
  className?: string;
}

/**
 * 月视图里的单条事件：类型色 + 时间 + 标题截断。
 * 我的签到提醒自带琥珀色与脉冲动效。
 */
export function EventChip({
  event,
  onClick,
  dense = false,
  dimmed = false,
  showTime = true,
  className,
}: EventChipProps) {
  const style = eventStyle(event.type);

  const body: ReactNode = (
    <>
      <span
        aria-hidden
        className={cn("h-1.5 w-1.5 shrink-0 rotate-45", style.dot, style.pulse && "animate-hud-pulse")}
      />
      {showTime ? (
        <span className="shrink-0 font-mono text-[11px] tabular-nums leading-4 opacity-80">
          {formatTime(event.startsAt)}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 flex-1 truncate font-display font-semibold leading-4",
          dense ? "text-[12px]" : "text-[12px]",
        )}
      >
        {event.title}
      </span>
    </>
  );

  const base = cn(
    "flex w-full items-center gap-1.5 border px-1.5 py-0.5 text-left transition-colors",
    style.chip,
    style.pulse && "animate-hud-pulse",
    dimmed && "opacity-40",
    dense && "py-[1px]",
    className,
  );

  if (!onClick) {
    return (
      <span className={cn(base, "pointer-events-none select-none")} title={`${formatTime(event.startsAt)} · ${event.title} · ${event.tournamentTitle}`}>
        {body}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title={`${formatTime(event.startsAt)} · ${event.title} · ${event.tournamentTitle}`}
      className={cn(base, "cursor-pointer")}
    >
      {body}
    </button>
  );
}

import { useRef } from "react";

import { Input, Select } from "@/components/ui/form";

/** 开赛时间 15 分钟一档（2026-12-16 维护者定的）。 */
const QUARTERS = ["00", "15", "30", "45"];
const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));

/** 往后取到最近的一刻钟，用来算默认开赛时间。 */
export function ceilToQuarter(date: Date): Date {
  const step = 15 * 60 * 1000;
  return new Date(Math.ceil(date.getTime() / step) * step);
}

/**
 * 开赛时间选择器：日期 + 时 + 分（只有 00 / 15 / 30 / 45）。
 * value 是本地时间串 YYYY-MM-DDTHH:mm，和原来的 datetime-local 一样。
 */
export function StartTimePicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [date = "", time = ""] = value.split("T");
  // 清空日期再重选时，沿用刚才的时和分
  const lastTime = useRef("20:00");
  if (/^\d{2}:\d{2}$/.test(time)) lastTime.current = time;
  const [hour, minute] = lastTime.current.split(":");
  // 以前建的赛事可能是 18:57 这样的时间：照实显示，不悄悄改掉
  const minutes = QUARTERS.includes(minute) ? QUARTERS : [...QUARTERS, minute].sort();
  const emit = (nextDate: string, nextHour: string, nextMinute: string) => {
    lastTime.current = `${nextHour}:${nextMinute}`;
    onChange(nextDate ? `${nextDate}T${nextHour}:${nextMinute}` : "");
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_3.75rem_auto_3.75rem] items-center gap-1.5">
      <Input
        id={id}
        type="date"
        className="min-w-0 px-2 tabular-nums"
        value={date}
        onChange={(event) => emit(event.target.value, hour, minute)}
      />
      <Select
        aria-label="开赛时间：时"
        className="px-2 pr-1 tabular-nums"
        value={hour}
        onChange={(event) => emit(date, event.target.value, minute)}
      >
        {HOURS.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </Select>
      <span className="text-muted" aria-hidden>
        :
      </span>
      <Select
        aria-label="开赛时间：分"
        className="px-2 pr-1 tabular-nums"
        value={minute}
        onChange={(event) => emit(date, hour, event.target.value)}
      >
        {minutes.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </Select>
    </div>
  );
}

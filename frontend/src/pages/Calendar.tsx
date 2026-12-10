import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { addMonths, format, isSameMonth, isToday, startOfDay, startOfMonth } from "date-fns";
import {
  ArrowRight,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  LogIn,
  RefreshCw,
  Swords,
  Target,
  Trophy,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/hud";
import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { TiltCard } from "@/components/fx/TiltCard";
import { CalendarLegend } from "@/features/calendar/CalendarLegend";
import { DayPanel } from "@/features/calendar/DayPanel";
import { EventChip } from "@/features/calendar/EventChip";
import { MonthGrid } from "@/features/calendar/MonthGrid";
import {
  CALENDAR_FILTERS,
  EVENT_TYPE_ORDER,
  EVENT_TYPE_STYLE,
  dayKey,
  filterByMonth,
  groupEventsByDay,
  matchesFilter,
  summarizeEvents,
  upcomingDays,
  useCalendarEvents,
  useUpcomingEvents,
  weekdayLabel,
  type CalendarFilter,
} from "@/features/calendar/useCalendar";
import { useAuthStore } from "@/store/auth";
import { cn } from "@/lib/utils";
import type { CalendarEventType } from "@/lib/types";

function HeroStat({
  label,
  value,
  unit,
  tone,
}: {
  label: string;
  value: number;
  unit: string;
  tone: string;
}) {
  return (
    <div className="bg-void/80 px-3 py-3">
      <div className="flex items-baseline gap-1">
        <CountUp
          to={value}
          duration={900}
          className={cn("font-display text-2xl font-bold leading-none tabular-nums", tone)}
        />
        <span className="font-mono text-[12px] text-muted">{unit}</span>
      </div>
      <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{label}</div>
    </div>
  );
}

export default function Calendar() {
  const [month, setMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [filter, setFilter] = useState<CalendarFilter>("all");
  const token = useAuthStore((state) => state.token);

  const { items, isLoading, isFetching, refetch, error, from, to } = useCalendarEvents(month);
  const upcoming = useUpcomingEvents(7);
  const refreshing = isFetching || upcoming.isFetching;

  const filteredItems = useMemo(
    () => items.filter((event) => matchesFilter(event, filter)),
    [items, filter],
  );
  const eventsByDay = useMemo(() => groupEventsByDay(filteredItems), [filteredItems]);
  const selectedEvents = useMemo(
    () => eventsByDay.get(dayKey(selectedDate)) ?? [],
    [eventsByDay, selectedDate],
  );
  const monthItems = useMemo(() => filterByMonth(filteredItems, month), [filteredItems, month]);
  const stats = useMemo(() => summarizeEvents(monthItems), [monthItems]);
  const typeCounts = useMemo(() => {
    const counts: Record<CalendarEventType, number> = {
      checkin_open: 0,
      checkin_close: 0,
      start: 0,
      match: 0,
      my_checkin: 0,
    };
    for (const event of monthItems) counts[event.type] += 1;
    return counts;
  }, [monthItems]);
  const nextDays = useMemo(
    () => upcomingDays(upcoming.items.filter((event) => matchesFilter(event, filter)), 7),
    [upcoming.items, filter],
  );

  const selectDate = (date: Date) => {
    setSelectedDate(startOfDay(date));
    if (!isSameMonth(date, month)) setMonth(startOfMonth(date));
  };

  const shiftMonth = (delta: number) => {
    const next = addMonths(month, delta);
    const today = new Date();
    setMonth(startOfMonth(next));
    setSelectedDate(isSameMonth(next, today) ? startOfDay(today) : startOfMonth(next));
  };

  const goToday = () => {
    const today = new Date();
    setMonth(startOfMonth(today));
    setSelectedDate(startOfDay(today));
  };

  const exportIcs = () => {
    window.location.href = `/api/calendar.ics?from=${from}&to=${to}`;
  };

  return (
    <div className="relative pb-6">
      {/* 背景点缀 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[46rem] overflow-hidden">
        <Aurora className="absolute inset-0 opacity-40" />
        <div className="hud-grid animate-drift absolute inset-0 opacity-20" />
      </div>

      <div className="relative space-y-6">
      {/* 顶栏 / HERO */}
      <section className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <div className="absolute inset-0">
          <img
            src="/assets/covers/legends-lineup.webp"
            alt=""
            className="h-full w-full object-cover object-right opacity-35"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/30" />
          <div className="absolute inset-0 bg-gradient-to-t from-void via-transparent to-void/60" />
          <div className="scanline absolute inset-0" />
        </div>

        <div className="relative grid gap-8 px-4 py-10 sm:px-6 lg:px-10 lg:py-14 xl:grid-cols-12 xl:items-end">
          <div className="xl:col-span-7">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="ember">OPERATION CALENDAR</Badge>
              <Badge tone="ion">免登录可看</Badge>
              {token ? <Badge tone="flare">已同步我的报名</Badge> : <Badge tone="default">登录同步签到提醒</Badge>}
            </div>

            <h1 className="mt-4 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.02em] text-ink sm:text-5xl lg:text-6xl">
              <GradientText>作战日历</GradientText>
              <span className="mt-2 block font-mono text-[12px] font-normal uppercase tracking-[0.4em] text-muted">
                OPERATION CALENDAR
              </span>
            </h1>

            <p className="mt-4 max-w-xl text-sm leading-relaxed text-muted">
              签到开闸、签到截止、发车开打、逐局跳分——同一张作战图上排完全部关键时间点。
              登录后自动叠加「我的签到提醒」，错过签到导致判负这种事，不该再发生。
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-2">
              <Link to="/tournaments">
                <Button size="sm">
                  进入赛事矩阵
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
              <Button size="sm" variant="secondary" onClick={exportIcs}>
                <Download className="h-3.5 w-3.5" />
                导出 .ics
              </Button>
              <Button size="sm" variant="ghost" onClick={goToday}>
                今天 · {format(new Date(), "MM/dd")}
              </Button>
            </div>
          </div>

          <div className="xl:col-span-5">
            <div className="grid grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4">
              <HeroStat label="本月赛事 / 场" value={stats.tournaments} unit="场" tone="text-ink" />
              <HeroStat label="签到节点 / 个" value={stats.checkins} unit="个" tone="text-ion" />
              <HeroStat label="对局节点 / 局" value={stats.matches} unit="局" tone="text-ember" />
              <HeroStat label="我的提醒 / 条" value={stats.reminders} unit="条" tone="text-amber-600 [[data-mode=dark]_&]:text-amber-300" />
            </div>
            <div className="mt-2 flex items-center justify-between border border-line/60 bg-void/60 px-3 py-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              <span>
                数据窗口 {format(new Date(from), "yyyy-MM-dd")} → {format(new Date(to), "yyyy-MM-dd")}
              </span>
              <button
                type="button"
                onClick={() => {
                  void refetch();
                  void upcoming.refetch();
                }}
                className="inline-flex items-center gap-1 text-[13px] text-muted transition-colors hover:text-ember"
              >
                <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
                刷新
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 工具条 */}
      <div className="relative flex flex-wrap items-center justify-between gap-3 hud-frame border border-line/80 bg-panel/60 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)} aria-label="上一个月">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-36">
            <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-ember">
              {format(month, "yyyy")} · OPERATION WINDOW
            </div>
            <div className="font-display text-2xl font-bold leading-tight tracking-[0.04em] text-ink">
              {format(month, "yyyy 年 MM 月")}
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)} aria-label="下一个月">
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={goToday}>
            回到本月
          </Button>

          <span className="mx-1 hidden h-6 w-px bg-line/70 sm:block" />
          <div className="flex flex-wrap items-center gap-1 border border-line/80 bg-void/50 p-1">
            {CALENDAR_FILTERS.map((option) => (
              <button
                key={option.key}
                type="button"
                title={option.hint}
                onClick={() => setFilter(option.key)}
                className={cn(
                  "px-2.5 py-1 font-display text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors",
                  filter === option.key
                    ? "bg-ember text-[color:var(--on-accent)]"
                    : "text-muted hover:bg-white/5 hover:text-ink",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="hidden items-center gap-1 font-mono text-[12px] uppercase tracking-[0.16em] text-muted xl:inline-flex">
            <Filter className="h-3 w-3" />
            {filteredItems.length} 个节点
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <CalendarLegend className="hidden xl:flex" withHint />
          <Button size="sm" variant="secondary" onClick={exportIcs}>
            <Download className="h-3.5 w-3.5" />
            导出 .ics
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border border-line/70 bg-void/50 px-3 py-2 xl:hidden">
        <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">图例</span>
        <CalendarLegend />
      </div>

      {!token ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-400/30 bg-amber-400/[0.06] px-3 py-2 text-[12px] text-amber-800 [[data-mode=dark]_&]:text-amber-200/90">
          <span className="inline-flex items-center gap-2">
            <LogIn className="h-3.5 w-3.5" />
            当前为访客视图：只看得到公开赛事节点。
          </span>
          <Link to="/login" className="font-mono uppercase tracking-[0.16em] text-amber-700 hover:text-amber-600 [[data-mode=dark]_&]:text-amber-300 [[data-mode=dark]_&]:hover:text-amber-200">
            登录后同步「我的签到提醒」→
          </Link>
        </div>
      ) : null}

      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-ember/40 bg-ember/10 px-3 py-2 text-[12px] text-ember">
          <span>作战日历接口暂时不可用：{error.message}</span>
          <Button size="sm" variant="ghost" onClick={() => void refetch()}>
            重试
          </Button>
        </div>
      ) : null}

      {/* 主体：月历 8 栏 + 当日面板 4 栏 */}
      <div className="relative grid gap-5 xl:grid-cols-12">
        <SpotlightCard className="relative hud-frame clip-notch border border-line/80 bg-panel/60 p-3 xl:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarRange className="h-4 w-4 text-ember" />
              <span className="font-display text-sm font-semibold uppercase tracking-[0.18em] text-ink">
                月视图
              </span>
              <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                MONTH GRID · 周一开头
              </span>
            </div>
            <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              每格最多 3 条 · 超出折叠
            </span>
          </div>

          <MonthGrid
            month={month}
            selectedDate={selectedDate}
            eventsByDay={eventsByDay}
            onSelectDate={selectDate}
            isLoading={isLoading}
          />
        </SpotlightCard>

        <div className="xl:col-span-4">
          <DayPanel date={selectedDate} events={selectedEvents} isLoading={isLoading} />
        </div>
      </div>

      {/* 接下来 7 天 */}
      <section className="relative pt-2">
        <SectionTitle
          index="// NEXT 7 DAYS"
          title="接下来 7 天"
          hint="横滑查看每天的节点，点卡片直接定位到当日"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              全部赛事 <ArrowRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:px-6 lg:-mx-10 lg:px-10">
          {upcoming.isLoading
            ? Array.from({ length: 7 }).map((_, index) => (
                <div
                  key={index}
                  className="h-40 w-[15.5rem] shrink-0 animate-pulse border border-line/70 bg-panel/60 sm:w-[17rem]"
                />
              ))
            : nextDays.map((day) => {
            const today = isToday(day.date);
            return (
              <TiltCard key={day.key} className="w-[15.5rem] shrink-0 snap-start sm:w-[17rem]">
                <button
                  type="button"
                  onClick={() => selectDate(day.date)}
                  className={cn(
                    "group flex h-full w-full flex-col gap-3 clip-notch-sm border p-3 text-left transition-colors",
                    today
                      ? "border-ember/60 bg-ember/[0.07]"
                      : "border-line/80 bg-panel/70 hover:border-ember/40 hover:bg-panel",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                        {weekdayLabel(day.date)}
                        {today ? " · 今天" : ""}
                      </div>
                      <div
                        className={cn(
                          "font-display text-2xl font-bold leading-tight tabular-nums",
                          today ? "text-ember" : "text-ink",
                        )}
                      >
                        {format(day.date, "MM/dd")}
                      </div>
                    </div>
                    <span className="border border-line/70 bg-void/50 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                      {day.events.length} 节点
                    </span>
                  </div>

                  <div className="min-h-14 space-y-1">
                    {day.events.length === 0 ? (
                      <span className="text-[12px] text-muted/60">待排期 · 无赛事节点</span>
                    ) : (
                      day.events.slice(0, 3).map((event) => <EventChip key={event.id} event={event} dense />)
                    )}
                    {day.events.length > 3 ? (
                      <span className="block font-mono text-[12px] text-ember/80">
                        +{day.events.length - 3} 个节点
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-auto flex items-center justify-between border-t border-line/60 pt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    <span className="truncate">
                      {day.events[0]?.tournamentTitle ?? "暂无赛事"}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-muted transition-colors group-hover:text-ember">
                      查看当日 <ArrowRight className="h-3 w-3" />
                    </span>
                  </div>
                </button>
              </TiltCard>
            );
          })}
        </div>
      </section>

      {/* 本月节点分布 */}
      <section className="relative -mx-4 border-y border-line/60 bg-panel/40 px-4 py-8 sm:-mx-6 sm:px-6 lg:-mx-10 lg:px-10">
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-20" />
        <div className="relative grid gap-6 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-4">
            <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ion">NODE DISTRIBUTION</div>
            <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.04em] text-ink">
              本月节点分布
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-muted">
              按类型拆解 {format(month, "yyyy 年 MM 月")} 的作战节点。切换上方筛选会同步刷新这组数字。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              <span className="inline-flex items-center gap-1">
                <Target className="h-3 w-3 text-ember" /> {stats.total} 个节点
              </span>
              <span className="inline-flex items-center gap-1">
                <Trophy className="h-3 w-3 text-flare" /> {stats.tournaments} 场赛事
              </span>
              <span className="inline-flex items-center gap-1">
                <Swords className="h-3 w-3 text-ion" /> {stats.matches} 局对局
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-5 lg:col-span-8">
            {EVENT_TYPE_ORDER.map((type) => {
              const style = EVENT_TYPE_STYLE[type];
              return (
                <div key={type} className="bg-void/85 px-3 py-4">
                  <div className="flex items-baseline gap-1.5">
                    <span
                      aria-hidden
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rotate-45",
                        style.dot,
                        style.pulse && "animate-hud-pulse",
                      )}
                    />
                    <CountUp
                      to={typeCounts[type]}
                      duration={800}
                      className={cn("font-display text-2xl font-bold leading-none tabular-nums", style.accent)}
                    />
                  </div>
                  <div className="mt-2 font-display text-[12px] font-semibold uppercase tracking-[0.12em] text-ink/85">
                    {style.label}
                  </div>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted/80">{style.hint}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      </div>
    </div>
  );
}

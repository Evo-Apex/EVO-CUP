import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  addDays,
  addMonths,
  endOfDay,
  endOfMonth,
  format,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";

import { api, qk } from "@/lib/api";
import type { CalendarEvent, CalendarEventType, CalendarView } from "@/lib/types";

/* -------------------------------------------------------------------------- */
/* 星期与日期基础                                                              */
/* -------------------------------------------------------------------------- */

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
export const WEEKDAY_SHORT = ["日", "一", "二", "三", "四", "五", "六"] as const;
export const WEEKDAY_EN = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;

/** 周一在前的表头顺序（索引对应 Date#getDay）。 */
export const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0] as const;

export function weekdayLabel(date: Date): string {
  return WEEKDAY_LABELS[date.getDay()] ?? "周日";
}

/** 统一的本地日期 key：yyyy-MM-dd（用于按天分组）。 */
export function dayKey(value: Date | string): string {
  const date = typeof value === "string" ? parseISO(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  return format(date, "yyyy-MM-dd");
}

/** 把任意时间点换算为毫秒时间戳，非法值归零便于稳定排序。 */
export function timeValue(value?: string | null): number {
  if (!value) return 0;
  const stamp = new Date(value).getTime();
  return Number.isNaN(stamp) ? 0 : stamp;
}

/**
 * 生成月视图网格：从当月 1 号所在周的周一，铺满到最后一周的周日。
 * 恒定 7 的整数倍，上/下月补位日期也包含在内。
 */
export function buildMonthCells(month: Date): Date[] {
  const first = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const lastWeekStart = startOfWeek(endOfMonth(month), { weekStartsOn: 1 });
  const end = addDays(lastWeekStart, 6);

  const cells: Date[] = [];
  for (let cursor = first; cursor <= end; cursor = addDays(cursor, 1)) {
    cells.push(cursor);
  }
  return cells;
}

/** 默认窗口：当月前后各一月，覆盖网格里所有补位日期。 */
export function monthWindow(month: Date): { from: string; to: string } {
  return {
    from: format(startOfMonth(addMonths(month, -1)), "yyyy-MM-dd"),
    to: format(endOfMonth(addMonths(month, 1)), "yyyy-MM-dd"),
  };
}

/* -------------------------------------------------------------------------- */
/* 事件类型样式                                                                */
/* -------------------------------------------------------------------------- */

export interface EventTypeStyle {
  /** 中文类型名 */
  label: string;
  /** 紧凑徽标用的短名 */
  short: string;
  /** 文字色 */
  accent: string;
  /** 小方块 / 圆点底色 */
  dot: string;
  /** 左侧竖条底色 */
  bar: string;
  /** 可点击 chip 的完整配色（含 hover） */
  chip: string;
  /** 不可点击徽标的完整配色 */
  badge: string;
  /** 是否需要脉冲动效（我的签到提醒） */
  pulse: boolean;
  /** 一句人话解释，用于图例与提示 */
  hint: string;
}

export const EVENT_TYPE_STYLE: Record<CalendarEventType, EventTypeStyle> = {
  checkin_open: {
    label: "签到开启",
    short: "开签",
    accent: "text-ion",
    dot: "bg-ion",
    bar: "bg-ion",
    chip: "border-ion/50 bg-ion/10 text-ion hover:bg-ion/20",
    badge: "border-ion/40 bg-ion/10 text-ion",
    pulse: false,
    hint: "签到通道开闸，队长确认参赛",
  },
  checkin_close: {
    label: "签到截止",
    short: "截止",
    accent: "text-flare",
    dot: "bg-flare",
    bar: "bg-flare",
    chip: "border-flare/50 bg-flare/10 text-flare hover:bg-flare/20",
    badge: "border-flare/40 bg-flare/10 text-flare",
    pulse: false,
    hint: "未签到的正选自动失去名额，候补依次递补",
  },
  start: {
    label: "开赛",
    short: "开赛",
    accent: "text-ember",
    dot: "bg-ember",
    bar: "bg-ember",
    chip: "border-ember/50 bg-ember/10 text-ember hover:bg-ember/20",
    badge: "border-ember/40 bg-ember/10 text-ember",
    pulse: false,
    hint: "首局发车，房间码对已签到队伍解锁",
  },
  match: {
    label: "对局",
    short: "对局",
    accent: "text-muted",
    dot: "bg-muted",
    bar: "bg-line",
    chip: "border-line bg-white/[0.04] text-muted hover:bg-white/[0.08]",
    badge: "border-line bg-black/30 text-muted",
    pulse: false,
    hint: "单局开打时间点，赛后积分榜实时跳动",
  },
  my_checkin: {
    label: "我的签到提醒",
    short: "我的",
    accent: "text-amber-300",
    dot: "bg-amber-400",
    bar: "bg-amber-400",
    chip: "border-amber-400/60 bg-amber-400/10 text-amber-300 hover:bg-amber-400/20",
    badge: "border-amber-400/50 bg-amber-400/10 text-amber-300",
    pulse: true,
    hint: "你已确认报名但还没签到，别让系统替你判负",
  },
};

/** 图例 / 统计卡片展示顺序：先我的，再赛事节点。 */
export const EVENT_TYPE_ORDER: CalendarEventType[] = [
  "my_checkin",
  "start",
  "checkin_open",
  "checkin_close",
  "match",
];

const EVENT_TYPES: CalendarEventType[] = [
  "checkin_open",
  "checkin_close",
  "start",
  "match",
  "my_checkin",
];

export function isCalendarEventType(value: unknown): value is CalendarEventType {
  return typeof value === "string" && (EVENT_TYPES as string[]).includes(value);
}

/** 后端类型字符串 → 样式；未知类型降级为「对局」的中性配色。 */
export function eventStyle(type: string): EventTypeStyle {
  return isCalendarEventType(type) ? EVENT_TYPE_STYLE[type] : EVENT_TYPE_STYLE.match;
}

/* -------------------------------------------------------------------------- */
/* 筛选                                                                        */
/* -------------------------------------------------------------------------- */

export type CalendarFilter = "all" | "mine" | "nodes";

export const CALENDAR_FILTERS: { key: CalendarFilter; label: string; hint: string }[] = [
  { key: "all", label: "全部", hint: "赛事节点 + 我的提醒" },
  { key: "mine", label: "我的赛事", hint: "只保留我报名 / 有队伍的场次" },
  { key: "nodes", label: "仅赛事节点", hint: "隐藏我的签到提醒" },
];

export function matchesFilter(event: CalendarEvent, filter: CalendarFilter): boolean {
  switch (filter) {
    case "nodes":
      return event.type !== "my_checkin";
    case "mine":
      return (
        event.type === "my_checkin" ||
        Boolean(event.myStatus) ||
        Boolean(event.teamName)
      );
    case "all":
    default:
      return true;
  }
}

/* -------------------------------------------------------------------------- */
/* 分组与统计                                                                  */
/* -------------------------------------------------------------------------- */

export interface DayGroup {
  date: Date;
  key: string;
  events: CalendarEvent[];
}

export function groupEventsByDay(items: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  for (const item of items) {
    const key = dayKey(item.startsAt);
    if (!key) continue;
    const bucket = map.get(key);
    if (bucket) bucket.push(item);
    else map.set(key, [item]);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => timeValue(a.startsAt) - timeValue(b.startsAt) || a.id.localeCompare(b.id));
  }
  return map;
}

export function eventsOnDay(items: CalendarEvent[], date: Date): CalendarEvent[] {
  const key = dayKey(date);
  if (!key) return [];
  return items.filter((item) => dayKey(item.startsAt) === key);
}

/** 从某天起连续 N 天的分日分组（默认从今天起 7 天）。 */
export function upcomingDays(items: CalendarEvent[], days = 7, from: Date = new Date()): DayGroup[] {
  const grouped = groupEventsByDay(items);
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return Array.from({ length: days }, (_, index) => {
    const date = addDays(start, index);
    const key = dayKey(date);
    return { date, key, events: grouped.get(key) ?? [] };
  });
}

export interface CalendarStats {
  /** 窗口内涉及的不同赛事场次 */
  tournaments: number;
  /** 签到类节点（开启 + 截止 + 我的提醒） */
  checkins: number;
  /** 对局节点 */
  matches: number;
  /** 我的签到提醒条数 */
  reminders: number;
  /** 节点总数 */
  total: number;
}

export function summarizeEvents(items: CalendarEvent[]): CalendarStats {
  const tournaments = new Set<string>();
  let checkins = 0;
  let matches = 0;
  let reminders = 0;

  for (const item of items) {
    if (item.tournamentId) tournaments.add(item.tournamentId);
    if (item.type === "checkin_open" || item.type === "checkin_close") checkins += 1;
    if (item.type === "my_checkin") {
      reminders += 1;
      checkins += 1;
    }
    if (item.type === "match") matches += 1;
  }

  return { tournaments: tournaments.size, checkins, matches, reminders, total: items.length };
}

/** 只保留落在某个月内的节点（用于「本月」口径统计）。 */
export function filterByMonth(items: CalendarEvent[], month: Date): CalendarEvent[] {
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  return items.filter((item) => {
    const date = new Date(item.startsAt);
    return date.getFullYear() === year && date.getMonth() === monthIndex;
  });
}

/* -------------------------------------------------------------------------- */
/* 数据请求                                                                    */
/* -------------------------------------------------------------------------- */

const EMPTY_EVENTS: CalendarEvent[] = [];

export function useCalendarEvents(month: Date) {
  // 用本地日界对应的 UTC 瞬间查询，避免“日期字符串被当成 UTC”导致当天早场事件丢失。
  const from = startOfDay(startOfMonth(addMonths(month, -1))).toISOString();
  const to = endOfDay(endOfMonth(addMonths(month, 1))).toISOString();

  const query = useQuery({
    queryKey: qk.calendar(from, to),
    queryFn: () => api.get<CalendarView>(`/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    staleTime: 60_000,
  });

  const items = query.data?.items ?? EMPTY_EVENTS;
  const eventsByDay = useMemo(() => groupEventsByDay(items), [items]);

  return { ...query, items, eventsByDay, from, to };
}

/**
 * 「接下来 7 天」独立窗口：即使用户正在翻看别的月份，
 * 这条横滑也始终以今天为起点，不会因为当前视图窗口而空掉。
 */
export function useUpcomingEvents(days = 7) {
  const start = startOfDay(new Date());
  const from = start.toISOString();
  const to = endOfDay(addDays(start, days - 1)).toISOString();

  const query = useQuery({
    queryKey: qk.calendar(from, to),
    queryFn: () => api.get<CalendarView>(`/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    staleTime: 60_000,
  });

  return { ...query, items: query.data?.items ?? EMPTY_EVENTS, from, to };
}

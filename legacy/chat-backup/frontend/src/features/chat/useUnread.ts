import { useCallback, useEffect, useSyncExternalStore } from "react";

import type { ChatRoom } from "@/features/chat/useChat";
import { api } from "@/lib/api";
import type { TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

/**
 * 聊天未读统计：侧栏红点 + 各频道自己的未读数。
 *
 * 为什么是模块级单例 store，而不是每个组件各挂一个 useQuery：
 * 侧栏（AppShell）和聊天页（Chat）要的是同一份数字，各自轮询会让请求数按组件数量翻倍；
 * 这里把「轮询器 + 计数」做成进程内单例，组件只通过 useSyncExternalStore 订阅快照。
 *
 * 为什么已读时间放 localStorage 而不是后端：
 * 「我看过没看过」是纯客户端的观感问题，写后端要多一张表、多一次写；
 * 换设备重新计未读在这个产品里可以接受（通知中心才是真正的持久化未读）。
 */

/** 一个频道的定位：世界频道没有 roomId。 */
export interface ChatRoomRef {
  room: ChatRoom;
  roomId?: string;
}

/** localStorage 键前缀：apexnexus.chat.read.<room>.<roomId>。 */
const READ_KEY_PREFIX = "apexnexus.chat.read.";

/**
 * 60 秒一轮。
 *
 * 未读只是「提醒」，比在线人数（30s）慢一拍完全够用；世界频道刷屏时也犯不着每 15 秒打一次后端。
 */
const POLL_INTERVAL_MS = 60_000;

/** 我的战队列表 5 分钟缓存：战队成员变动远没有聊天频繁，没必要每分钟拉一遍。 */
const TEAM_CACHE_MS = 5 * 60_000;

/** 同一间频道 2 秒内重复标记已读只落盘一次，避免刷屏时每条消息都写 localStorage。 */
const MARK_THROTTLE_MS = 2_000;

/**
 * 会话起点兜底。
 *
 * 第一次访问的用户没有任何已读记录：如果拿 1970 当 since，红点一上来就是「99+」，
 * 可它统计的是用户从没见过的全部历史 —— 那不是「未读」，那是「全部」。
 * 用本次会话开始时间兜底，第一次进来红点是 0，之后只累计真正的新消息。
 */
const SESSION_START = new Date().toISOString();

/* ------------------------------- 键与存储 ------------------------------- */

/** 频道在 counts / localStorage 里的唯一键：`<room>.<roomId>`。 */
function roomKey(room: ChatRoom, roomId?: string): string {
  const id = (roomId ?? "").trim();
  // 世界频道没有 roomId：用 global 占位，键才是规整的 `global.global`，
  // 不会出现 `apexnexus.chat.read.global.` 这种带空尾巴、肉眼很难查的键。
  return `${room}.${room === "global" || id.length === 0 ? "global" : id}`;
}

/** 对外暴露的 localStorage 键，方便排查「红点为什么不清」。 */
export function chatReadKey(room: ChatRoom, roomId?: string): string {
  return `${READ_KEY_PREFIX}${roomKey(room, roomId)}`;
}

function readStored(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    // 隐私模式 / 存储被禁用：读不到就当没记录，红点退化成「本次会话内有效」。
    return "";
  }
}

function writeStored(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 写不进去就算了，内存里的计数照常工作 */
  }
}

/**
 * 读某间频道的最后已读时间（RFC3339）。
 *
 * 没有记录时返回会话起点而不是空串：`since=` 空参数会让后端语义变成「全部历史」，
 * 那是 99+ 的来源，不是用户真正错过的消息。
 */
export function readMark(room: ChatRoom, roomId?: string): string {
  return readStored(chatReadKey(room, roomId)) || SESSION_START;
}

/* -------------------------------- 单例状态 ------------------------------- */

interface UnreadState {
  /** 每间频道的未读数，键是 `${room}.${roomId}`。 */
  counts: Record<string, number>;
  /** 除当前正在看的频道外的合计，侧栏红点用。 */
  total: number;
  /** 还没拿到第一轮数据（首屏别闪 0 又跳数）。 */
  loading: boolean;
  /** 最近一次成功刷新的时间戳，0 表示还没成功过。 */
  updatedAt: number;
}

const EMPTY_STATE: UnreadState = { counts: {}, total: 0, loading: true, updatedAt: 0 };

let state: UnreadState = EMPTY_STATE;
const listeners = new Set<() => void>();

let pollTimer: number | undefined;
let polling = false;
let inFlight = false;
/** 当前打开的频道：它不计未读，也不在轮询列表里算进合计。 */
let activeRoom: ChatRoomRef | null = null;
/** 我的战队 id 缓存：轮询只统计「世界 + 我的战队 + 当前频道」，不做全站扫描。 */
let teamCache: { ids: string[]; at: number } = { ids: [], at: 0 };
const lastMarkAt: Record<string, number> = {};
/** 登录态变化的订阅句柄：登录 / 换号后要立刻重新统计，不能等下一轮 60 秒。 */
let unsubscribeAuth: (() => void) | undefined;

function publish(next: UnreadState): void {
  state = next;
  for (const listener of listeners) listener();
}

function sumExcludingActive(counts: Record<string, number>): number {
  const skip = activeRoom ? roomKey(activeRoom.room, activeRoom.roomId) : "";
  let sum = 0;
  for (const [key, value] of Object.entries(counts)) {
    if (key === skip) continue;
    sum += value;
  }
  return sum;
}

/** 标记某间频道已读：写 localStorage + 本地计数立刻归零。 */
export function markRoomRead(room: ChatRoom, roomId?: string): void {
  const key = roomKey(room, roomId);
  const now = Date.now();

  if (now - (lastMarkAt[key] ?? 0) > MARK_THROTTLE_MS) {
    lastMarkAt[key] = now;
    writeStored(chatReadKey(room, roomId), new Date(now).toISOString());
  }

  // 当前频道刚被读过：本地马上归零，别等下一轮轮询才把红点摘掉。
  if ((state.counts[key] ?? 0) === 0) return;
  const counts = { ...state.counts, [key]: 0 };
  publish({ counts, total: sumExcludingActive(counts), loading: false, updatedAt: state.updatedAt });
}

/** 侧栏红点文案：≤99 原样，超过 99 一律 99+（三位数会把红点撑成一条）。 */
export function formatUnreadBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  return count > 99 ? "99+" : String(Math.floor(count));
}

/* -------------------------------- 轮询器 -------------------------------- */

async function refreshTeams(): Promise<void> {
  const now = Date.now();
  if (now - teamCache.at < TEAM_CACHE_MS) return;

  try {
    const data = await api.get<{ items?: TeamView[] }>("/me/teams");
    const ids = (data?.items ?? [])
      .map((team) => String(team?.id ?? "").trim())
      .filter((id) => id.length > 0);
    teamCache = { ids, at: Date.now() };
  } catch {
    // 战队列表拉不到就先只统计世界频道；30 秒后再试，别让整个红点失效。
    teamCache = { ids: teamCache.ids, at: now - TEAM_CACHE_MS + 30_000 };
  }
}

/** 要统计的频道：世界 + 我的每支战队 + 当前频道（离开后它的未读才有基线）。 */
function candidateRooms(): ChatRoomRef[] {
  const rooms: ChatRoomRef[] = [{ room: "global" }];
  const seen = new Set([roomKey("global")]);

  for (const id of teamCache.ids) {
    const key = roomKey("team", id);
    if (seen.has(key)) continue;
    seen.add(key);
    rooms.push({ room: "team", roomId: id });
  }

  if (activeRoom) {
    const key = roomKey(activeRoom.room, activeRoom.roomId);
    if (!seen.has(key)) {
      seen.add(key);
      rooms.push(activeRoom);
    }
  }

  return rooms;
}

async function pollUnread(): Promise<void> {
  if (inFlight) return;

  if (!useAuthStore.getState().token) {
    if (state !== EMPTY_STATE) publish(EMPTY_STATE);
    return;
  }

  // 页面不可见就不轮询：用户看不见红点，请求纯属浪费；回到前台由 visibilitychange 立刻补一轮。
  if (typeof document !== "undefined" && document.hidden) return;

  inFlight = true;
  try {
    await refreshTeams();

    const rooms = candidateRooms();
    const skip = activeRoom ? roomKey(activeRoom.room, activeRoom.roomId) : "";
    const counts: Record<string, number> = {};

    await Promise.all(
      rooms.map(async (ref) => {
        const key = roomKey(ref.room, ref.roomId);
        if (key === skip) {
          counts[key] = 0;
          return;
        }

        const params = new URLSearchParams();
        params.set("room", ref.room);
        const id = (ref.roomId ?? "").trim();
        if (ref.room !== "global" && id.length > 0) params.set("roomId", id);
        params.set("since", readMark(ref.room, ref.roomId));

        try {
          const data = await api.get<{ count?: number }>(`/chat/unread?${params.toString()}`);
          const raw = Number(data?.count ?? 0);
          counts[key] = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
        } catch {
          // 单间失败保留上一轮的值：接口还没上线时红点应该「没有」，而不是清零闪一下又回来。
          counts[key] = state.counts[key] ?? 0;
        }
      }),
    );

    publish({ counts, total: sumExcludingActive(counts), loading: false, updatedAt: Date.now() });
  } finally {
    inFlight = false;
  }
}

function handleVisibleAgain(): void {
  if (typeof document !== "undefined" && document.hidden) return;
  void pollUnread();
}

function startPolling(): void {
  if (polling || typeof window === "undefined") return;
  polling = true;
  void pollUnread();
  pollTimer = window.setInterval(() => void pollUnread(), POLL_INTERVAL_MS);
  document.addEventListener("visibilitychange", handleVisibleAgain);
  window.addEventListener("focus", handleVisibleAgain);

  // 登录 / 换号 / 退出都要立刻对齐：等 60 秒才亮红点，用户会以为功能坏了。
  unsubscribeAuth = useAuthStore.subscribe((next, prev) => {
    if (next.token === prev.token) return;
    if (!next.token) {
      publish(EMPTY_STATE);
      return;
    }
    // 换了账号（v33 · C3）：计数与战队缓存一起作废，
    // 否则第一轮先闪一遍上一个人的红点，再拿上一个人的战队去统计。
    teamCache = { ids: [], at: 0 };
    publish(EMPTY_STATE);
    void pollUnread();
  });
}

function stopPolling(): void {
  if (!polling) return;
  polling = false;
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }
  document.removeEventListener("visibilitychange", handleVisibleAgain);
  window.removeEventListener("focus", handleVisibleAgain);
  unsubscribeAuth?.();
  unsubscribeAuth = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 第一个订阅者拉起轮询，最后一个走掉就停：退出登录后不该还有定时器在打接口。
  if (listeners.size === 1) startPolling();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopPolling();
  };
}

function getSnapshot(): UnreadState {
  return state;
}

function setActiveRoom(ref: ChatRoomRef | null): void {
  // team / tournament 没有 roomId 等于「还没进具体频道」，不算当前频道。
  const next =
    ref && (ref.room === "global" || (ref.roomId ?? "").trim().length > 0) ? ref : null;
  const prevKey = activeRoom ? roomKey(activeRoom.room, activeRoom.roomId) : "";
  const nextKey = next ? roomKey(next.room, next.roomId) : "";
  if (prevKey === nextKey) return;

  activeRoom = next;
  // 切频道后合计会变（刚打开的这间不该再算未读），立刻重算，不等下一轮轮询。
  publish({ ...state, total: sumExcludingActive(state.counts) });
}

/* --------------------------------- Hook --------------------------------- */

export interface UseUnreadApi {
  /** 各频道未读数，键是 `${room}.${roomId}`（需要按频道取时用 unreadOf）。 */
  counts: Record<string, number>;
  /** 除当前频道外的合计：侧栏红点用它。 */
  total: number;
  /** 首轮数据还没到。 */
  loading: boolean;
  /** 最近一次成功刷新时间，0 表示还没成功过。 */
  updatedAt: number;
  /** 某间频道的未读数（当前频道恒为 0）。 */
  unreadOf: (room: ChatRoom, roomId?: string) => number;
  /** 侧栏红点文案（99+ 已处理）。 */
  badge: string;
  /** 手动补一轮（比如刚标记已读后想立刻对齐后端）。 */
  refresh: () => void;
}

/**
 * 订阅未读统计。
 *
 * 传入 active 的调用方（聊天页）负责声明「我现在看的是这间」，
 * 不传的调用方（侧栏）只读合计 —— 两边共享同一个轮询器，不会重复打接口。
 */
export function useUnread(active?: ChatRoomRef): UseUnreadApi {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const activeType = active?.room;
  const activeId = (active?.roomId ?? "").trim();

  useEffect(() => {
    if (!activeType) return;
    setActiveRoom({ room: activeType, roomId: activeId });
    // 离开聊天页 / 换频道时清空，否则「当前频道」会一直停在上一间，那间就永远不计未读。
    return () => setActiveRoom(null);
  }, [activeType, activeId]);

  const { counts } = snapshot;
  const unreadOf = useCallback(
    (room: ChatRoom, roomId?: string) => counts[roomKey(room, roomId)] ?? 0,
    [counts],
  );
  const refresh = useCallback(() => {
    void pollUnread();
  }, []);

  return {
    counts: snapshot.counts,
    total: snapshot.total,
    loading: snapshot.loading,
    updatedAt: snapshot.updatedAt,
    unreadOf,
    badge: formatUnreadBadge(snapshot.total),
    refresh,
  };
}

export default useUnread;

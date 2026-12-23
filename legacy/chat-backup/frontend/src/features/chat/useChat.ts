import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { markRoomRead } from "@/features/chat/useUnread";
import { ApiError, api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

/**
 * 站内聊天（世界 / 战队 / 赛事频道）。
 *
 * 为什么 SSE 不用 EventSource：浏览器原生 EventSource 不能带 Authorization 头，
 * 而本站登录态是 Bearer token（存在 localStorage，不进 cookie）。与其让后端再支持
 * `?token=`（token 会进访问日志、被 Referer / 代理抄走），不如用 fetch +
 * ReadableStream 自己解析 SSE 帧，Authorization 头照常带，顺带能精确控制重连。
 */

export type ChatRoom = "global" | "team" | "tournament";

/** 消息里带的发言者快照：段位只用来渲染徽章，展示名以后端给的中文为准。 */
export interface ChatUser {
  id: string;
  username: string;
  avatarUrl?: string;
  rankTier?: string;
  rankTierLabel?: string;
  /**
   * 发言者角色。后端 ChatUserBrief 目前不带这个字段，所以是可选的：
   * 带了就用它挡掉「给 staff 发入队邀请」这种必然 403 的操作，没带就交给后端拦。
   */
  role?: string;
}

export interface ChatMessage {
  id: string;
  roomType: ChatRoom;
  roomId?: string;
  userId: string;
  body: string;
  createdAt: string;
  user: ChatUser;
  /** 本地乐观插入、还没拿到服务端回执：UI 显示「发送中」，不显示删除按钮。 */
  pending?: boolean;
}

export interface ChatMuteState {
  muted: boolean;
  mutedUntil?: string;
  canSend: boolean;
}

/** 单条上限 200 字，前后端各校验一次：前端先截断，用户不会白写一整段。 */
export const CHAT_BODY_LIMIT = 200;

/** 首屏与每页条数，和接口默认值对齐，只在这里写一处。 */
export const CHAT_PAGE_SIZE = 50;

/** 重连退避：1s 起翻倍，封顶 30s；再加 0~500ms 抖动，避免断线后全员同时打回后端。 */
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

/**
 * 在线人数轮询间隔。
 *
 * 30 秒是「有人在说话」和「请求太吵」之间的折中：在线数只是个热度参考，
 * 差半分钟不影响任何人决策，但 5 秒轮询会让每个在线用户每分钟打 12 次后端。
 */
const PRESENCE_INTERVAL_MS = 30_000;

interface RawHistory {
  items?: unknown[];
  nextBefore?: string | number | null;
}

interface RawMute {
  muted?: boolean;
  mutedUntil?: string | null;
  canSend?: boolean;
}

/** 拼 /chat/* 的查询串：global 不带 roomId，其余频道必须带；limit 只在翻历史时给。 */
function chatQuery(
  room: ChatRoom,
  roomId: string,
  extra?: { before?: string; limit?: number },
): string {
  const params = new URLSearchParams();
  params.set("room", room);
  if (room !== "global" && roomId.length > 0) params.set("roomId", roomId);
  if (extra?.before) params.set("before", extra.before);
  if (extra?.limit) params.set("limit", String(extra.limit));
  return params.toString();
}

/** 后端字段可能是 null / 缺省，统一收敛成前端类型，避免渲染层到处判空。 */
function normalizeMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = String(item.id ?? "").trim();
  if (!id) return null;

  const user = (item.user && typeof item.user === "object" ? item.user : {}) as Record<string, unknown>;
  const rawRoom = String(item.roomType ?? "global");

  return {
    id,
    roomType: rawRoom === "team" || rawRoom === "tournament" ? rawRoom : "global",
    roomId: item.roomId ? String(item.roomId) : "",
    userId: String(item.userId ?? user.id ?? ""),
    body: String(item.body ?? ""),
    createdAt: String(item.createdAt ?? new Date().toISOString()),
    user: {
      id: String(user.id ?? item.userId ?? ""),
      username: String(user.username ?? "匿名玩家"),
      avatarUrl: user.avatarUrl ? String(user.avatarUrl) : "",
      rankTier: user.rankTier ? String(user.rankTier) : "",
      rankTierLabel: user.rankTierLabel ? String(user.rankTierLabel) : "",
      role: user.role ? String(user.role) : "",
    },
  };
}

/** 按时间升序；时间戳相同（并发写入同一秒）保持原顺序，不乱跳。 */
function sortMessages(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => {
    const at = new Date(a.createdAt).getTime();
    const bt = new Date(b.createdAt).getTime();
    if (Number.isNaN(at) || Number.isNaN(bt)) return 0;
    return at - bt;
  });
}

/** SSE 单帧解析：`event:` / `data:` 两行起，多行 data 用 \n 拼回 JSON。 */
function dispatchSseBlock(
  block: string,
  onEvent: (name: string, data: string) => void,
): void {
  let name = "message";
  const dataLines: string[] = [];

  for (const line of block.split("\n")) {
    if (line.length === 0 || line.startsWith(":")) continue; // 空行 / 心跳注释
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") name = value;
    else if (field === "data") dataLines.push(value);
  }

  // ready 事件可能不带 data，也要派发出去（用来点亮「已连接」）。
  if (dataLines.length > 0 || name === "ready") onEvent(name, dataLines.join("\n"));
}

async function readSseStream(
  response: Response,
  onEvent: (name: string, data: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const body = response.body;
  if (!body) throw new Error("聊天流不可读（浏览器不支持 ReadableStream）");

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      // 先把 CRLF 归一成 LF：分块边界可能把 \r\n 劈开，落单的 \r 会在下一块拼回来。
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

      let split = buffer.indexOf("\n\n");
      while (split >= 0) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        dispatchSseBlock(block, onEvent);
        split = buffer.indexOf("\n\n");
      }
    }
  } finally {
    // 主动断开时 cancel 可能抛错（流已经关了），吞掉即可。
    try {
      await reader.cancel();
    } catch {
      /* 忽略 */
    }
  }
}

export interface UseChatApi {
  messages: ChatMessage[];
  /** 首屏历史还在路上：列表区显示骨架。 */
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  send: (body: string) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  sending: boolean;
  deletingId: string | null;
  /** SSE 是否已连上（ready 或收到过消息即视为在线）。 */
  connected: boolean;
  /** 断线后正在按指数退避等待重连。 */
  reconnecting: boolean;
  mute: ChatMuteState | null;
  muted: boolean;
  mutedUntil: string;
  canSend: boolean;
  /** 发送被拦、删除失败等需要让用户看到的原因（后端给的中文）。 */
  blockReason: string | null;
  clearBlock: () => void;
  /** 频道已确定但未登录：界面应给登录入口而不是空转请求。 */
  loginRequired: boolean;
  loadError: string | null;
  reload: () => void;
  /** 近期发言人数：只有连接状态没有在线列表，用这个给频道一个热度感。 */
  speakerCount: number;
  /** 频道在线人数；null 表示未知（接口未上线 / 拉取失败 / 页面隐藏后还没刷新）。 */
  online: number | null;
}

/**
 * 频道数据源。team / tournament 频道没有 roomId 时视为「还没选频道对象」，
 * 不发请求也不连流（页面负责引导用户先选战队 / 赛事）。
 */
export function useChat(room: ChatRoom, roomId?: string): UseChatApi {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);

  const activeId = (roomId ?? "").trim();
  const active = room === "global" || activeId.length > 0;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nextBefore, setNextBefore] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);

  const [sending, setSending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [blockReason, setBlockReason] = useState<string | null>(null);

  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const [mute, setMute] = useState<ChatMuteState | null>(null);
  /** 频道在线人数；null = 未知（接口未上线 / 拉取失败），界面显示「—」。 */
  const [online, setOnline] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // 发送串行：连点 Enter 不会同时插两条一样的乐观消息。
  const sendingRef = useRef(false);

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);

  /* ------------------------------ 首屏历史 ------------------------------ */

  useEffect(() => {
    if (!active) {
      setMessages([]);
      setNextBefore(undefined);
      setLoading(false);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setMessages([]);
    setNextBefore(undefined);
    setLoadError(null);

    // 后端 ResolveRoom 对匿名一律 401：没登录就别白打一次接口，界面直接给登录入口。
    if (!token) {
      setLoading(false);
      return;
    }

    setLoading(true);

    api
      .get<RawHistory>(
        `/chat/messages?${chatQuery(room, activeId, { limit: CHAT_PAGE_SIZE })}`,
      )
      .then((data) => {
        if (cancelled) return;
        const items = (data?.items ?? [])
          .map(normalizeMessage)
          .filter((item): item is ChatMessage => item !== null);

        // 合并而不是覆盖：SSE 可能比历史接口先到（首屏刚进频道就有人发言），
        // 这时 prev 里已经有一两条新消息，直接覆盖会把它吞掉。
        setMessages((prev) => {
          const historyIds = new Set(items.map((item) => item.id));
          return sortMessages([
            ...items,
            ...prev.filter((item) => !historyIds.has(item.id)),
          ]);
        });

        const before = data?.nextBefore;
        const cursor = before === undefined || before === null ? "" : String(before);
        setNextBefore(cursor.length > 0 ? cursor : undefined);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(error instanceof Error ? error.message : "聊天记录加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // token 参与依赖：登录 / 登出后历史可见范围会变（比如战队频道）。
  }, [active, activeId, room, reloadKey, token]);

  /* ------------------------------ 更早消息 ------------------------------ */

  const loadMore = useCallback(() => {
    if (!active || loadingMore || !nextBefore) return;
    setLoadingMore(true);

    api
      .get<RawHistory>(
        `/chat/messages?${chatQuery(room, activeId, { before: nextBefore, limit: CHAT_PAGE_SIZE })}`,
      )
      .then((data) => {
        const older = (data?.items ?? [])
          .map(normalizeMessage)
          .filter((item): item is ChatMessage => item !== null);

        setMessages((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...older.filter((item) => !seen.has(item.id)), ...prev];
        });

        const before = data?.nextBefore;
        const cursor = before === undefined || before === null ? "" : String(before);
        setNextBefore(cursor.length > 0 ? cursor : undefined);
      })
      .catch((error: unknown) => {
        setBlockReason(error instanceof Error ? error.message : "更早的消息加载失败");
      })
      .finally(() => setLoadingMore(false));
  }, [active, activeId, loadingMore, nextBefore, room]);

  /* ------------------------------- 禁言态 ------------------------------- */

  useEffect(() => {
    if (!active || !token) {
      setMute(null);
      return;
    }

    let cancelled = false;
    const load = () => {
      api
        .get<RawMute>(`/chat/state?${chatQuery(room, activeId)}`)
        .then((data) => {
          if (cancelled) return;
          setMute({
            muted: Boolean(data?.muted),
            mutedUntil: data?.mutedUntil ? String(data.mutedUntil) : undefined,
            canSend: data?.canSend !== false,
          });
        })
        .catch(() => {
          // 禁言态只是辅助信息，接口挂了按「没被禁言」处理，真正拦截仍由后端做。
          if (!cancelled) setMute(null);
        });
    };

    load();
    // 每分钟对齐一次：禁言到期、被 staff 刚禁言都能在不刷新的情况下跟上。
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, activeId, room, token]);

  /* ------------------------------ 在线人数 ------------------------------ */

  useEffect(() => {
    if (!active || !token) {
      setOnline(null);
      return;
    }

    let cancelled = false;
    let timer: number | undefined;

    const load = () => {
      api
        .get<{ online?: number }>(`/chat/presence?${chatQuery(room, activeId)}`)
        .then((data) => {
          if (cancelled) return;
          const raw = Number(data?.online);
          // 字段缺失 / 不是数字一律当未知：显示「0 人在线」比「—」更容易被误读成「没人」。
          setOnline(Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null);
        })
        .catch(() => {
          if (!cancelled) setOnline(null);
        });
    };

    const start = () => {
      if (timer !== undefined) return;
      load();
      timer = window.setInterval(load, PRESENCE_INTERVAL_MS);
    };
    const stop = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };
    // 页面隐藏时暂停：后台标签页的在线数没人看，继续轮询只是白烧请求。
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, activeId, room, token]);

  /* ------------------------------ 已读标记 ------------------------------ */

  // 打开频道 / 回到前台就标记已读：红点跟着消失，用户不会看到「自己正在看的频道还有 3 条未读」。
  // 页面隐藏时不标：那会儿消息其实没被看见，回来时应当还能数进未读。
  useEffect(() => {
    if (!active || !token) return;
    const mark = () => {
      if (document.hidden) return;
      markRoomRead(room, activeId);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [active, activeId, room, token]);

  /* ----------------------------- SSE 订阅 ------------------------------ */

  useEffect(() => {
    if (!active || !token) {
      setConnected(false);
      setReconnecting(false);
      return;
    }
    if (typeof window === "undefined" || typeof fetch !== "function") return;

    const controller = new AbortController();
    let closed = false;
    let attempt = 0;
    let timer: number | undefined;

    const handleEvent = (name: string, data: string) => {
      if (name === "ready") {
        setConnected(true);
        setReconnecting(false);
        return;
      }

      let payload: unknown = null;
      if (data.length > 0) {
        try {
          payload = JSON.parse(data);
        } catch {
          payload = null;
        }
      }

      if (name === "chat.message") {
        // 后端可能直接推消息体，也可能包一层 { message }，两种都认。
        const candidate =
          (payload as { message?: unknown } | null)?.message ?? payload;
        const incoming = normalizeMessage(candidate);
        if (!incoming) return;
        setMessages((prev) => {
          // 乐观消息已经用服务端 id 替换过，这里按 id 去重就够。
          if (prev.some((item) => item.id === incoming.id)) return prev;
          return sortMessages([...prev, incoming]);
        });
        // 消息已经进到正在看的列表里，这条就算读过了；页面隐藏时不算（那时用户没看见）。
        if (!document.hidden) markRoomRead(room, activeId);
        return;
      }

      if (name === "chat.deleted") {
        const id = String((payload as { id?: unknown } | null)?.id ?? "");
        if (!id) return;
        setMessages((prev) => prev.filter((item) => item.id !== id));
      }
    };

    const connect = async () => {
      if (closed) return;

      try {
        const response = await fetch(`/api/chat/stream?${chatQuery(room, activeId)}`, {
          headers: {
            Accept: "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          cache: "no-store",
          signal: controller.signal,
        });

        if (!response.ok) {
          // 401 / 403：登录态过期，重连也不会成功；token 变化后本 effect 会重新跑。
          if (response.status === 401 || response.status === 403) {
            setConnected(false);
            return;
          }
          throw new Error(`chat stream ${response.status}`);
        }

        attempt = 0;
        setConnected(true);
        setReconnecting(false);
        await readSseStream(response, handleEvent, controller.signal);
      } catch {
        // 断线走下面的退避重连；主动 abort 时直接退出。
        if (closed || controller.signal.aborted) return;
      }

      if (closed) return;

      setConnected(false);
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
      attempt += 1;
      setReconnecting(true);
      timer = window.setTimeout(() => {
        void connect();
      }, delay + Math.floor(Math.random() * 500));
    };

    void connect();

    return () => {
      closed = true;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [active, activeId, room, token]);

  /* ------------------------------- 发送 ------------------------------- */

  // memo 一下：send 的依赖里有 me，每次渲染都换新对象会让 send 变不稳定。
  const me: ChatUser = useMemo(
    () =>
      user
        ? {
            id: user.id,
            username: user.username,
            avatarUrl: user.avatarUrl,
            rankTier: user.rankTier,
            rankTierLabel: user.rankTierLabel ?? "",
            role: user.role,
          }
        : { id: "", username: "我", avatarUrl: "", rankTier: "", rankTierLabel: "", role: "" },
    [user],
  );

  const send = useCallback(
    async (body: string): Promise<boolean> => {
      const text = body.trim().slice(0, CHAT_BODY_LIMIT);
      if (!text || !active || !token || sendingRef.current) return false;

      sendingRef.current = true;
      setSending(true);
      setBlockReason(null);

      const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const optimistic: ChatMessage = {
        id: tempId,
        roomType: room,
        roomId: activeId,
        userId: me.id,
        body: text,
        createdAt: new Date().toISOString(),
        user: me,
        pending: true,
      };

      // 先上屏：聊天里「按下回车到看见自己那条」超过 100ms 就会被当成没发出去。
      setMessages((prev) => [...prev, optimistic]);

      try {
        const result = await api.post<{ message?: unknown }>("/chat/messages", {
          room,
          roomId: room === "global" ? undefined : activeId,
          body: text,
        });

        const serverMessage = normalizeMessage(result?.message);
        setMessages((prev) => {
          const replaced = prev.map((item) =>
            item.id === tempId ? serverMessage ?? { ...optimistic, pending: false } : item,
          );
          // SSE 可能比 POST 响应先到：先按 id 去重，否则同一 id 渲染两个 key。
          const seen = new Set<string>();
          return sortMessages(
            replaced.filter((item) => {
              if (seen.has(item.id)) return false;
              seen.add(item.id);
              return true;
            }),
          );
        });
        return true;
      } catch (error) {
        // 回滚：失败的那条不留痕，避免用户以为发出去了。
        setMessages((prev) => prev.filter((item) => item.id !== tempId));
        setBlockReason(
          error instanceof Error && error.message ? error.message : "消息发送失败，请稍后重试",
        );

        // 被风控拦下时，禁言可能刚生效：立刻对齐一次状态，输入框当场变灰。
        if (error instanceof ApiError && error.code === "chat_blocked") {
          api
            .get<RawMute>(`/chat/state?${chatQuery(room, activeId)}`)
            .then((data) => {
              setMute({
                muted: Boolean(data?.muted),
                mutedUntil: data?.mutedUntil ? String(data.mutedUntil) : undefined,
                canSend: data?.canSend !== false,
              });
            })
            .catch(() => {
              /* 状态拉不到就维持原样，反正发送已经被拦了 */
            });
        }
        return false;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [active, activeId, me, room, token],
  );

  /* ------------------------------- 删除 ------------------------------- */

  const remove = useCallback(
    async (id: string) => {
      if (!id || id.startsWith("tmp-") || deletingId === id) return;
      setDeletingId(id);
      setBlockReason(null);

      try {
        await api.del<unknown>(`/chat/messages/${encodeURIComponent(id)}`);
        // 作者或 staff 才能删，后端校验；本地直接移除，SSE 的 chat.deleted 再兜一次。
        setMessages((prev) => prev.filter((item) => item.id !== id));
      } catch (error) {
        setBlockReason(
          error instanceof Error && error.message ? error.message : "删除失败，请稍后重试",
        );
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId],
  );

  /* ----------------------------- 派生状态 ----------------------------- */

  const mutedUntilMs = mute?.mutedUntil ? new Date(mute.mutedUntil).getTime() : Number.NaN;
  // 以 mutedUntil 为准：后端 canSend 可能和到期时间差几十秒，禁言已经到期就不该继续灰着输入框；
  // 真正能不能发仍然由后端 400 chat_blocked 说话。
  const muteActive =
    Boolean(mute?.muted) && (Number.isNaN(mutedUntilMs) || mutedUntilMs > Date.now());

  // canSend 还承载「不是这个房间的成员 / 没报名这场赛事」这类权限判断，所以要尊重后端值。
  const canSend = Boolean(token) && !muteActive && (mute ? mute.canSend : true);

  const speakerCount = new Set(messages.map((item) => item.userId).filter(Boolean)).size;

  return {
    messages,
    loading,
    loadingMore,
    hasMore: Boolean(nextBefore),
    loadMore,
    send,
    remove,
    sending,
    deletingId,
    connected,
    reconnecting,
    mute,
    muted: muteActive,
    mutedUntil: mute?.mutedUntil ?? "",
    canSend,
    /** 频道已经确定但还没登录：界面要给登录入口，而不是空转请求。 */
    loginRequired: active && !token,
    blockReason,
    clearBlock: () => setBlockReason(null),
    loadError,
    reload,
    speakerCount,
    online,
  };
}

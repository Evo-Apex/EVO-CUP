import { ArrowDown, Loader2, MessageSquare, RefreshCw, Send, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";

import { EmptyState } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { CHAT_BODY_LIMIT, useChat, type ChatMessage, type ChatRoom } from "@/features/chat/useChat";
import { MemberAvatar, RankTag } from "@/features/team/shared";
import { formatFullDateTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isAdmin, useAuthStore } from "@/store/auth";

/**
 * 单个频道的聊天面板：标题 + 连接状态 + 消息流 + 输入框。
 *
 * 页面（/chat）只负责选频道，所有与频道有关的读写、SSE、重连都在 useChat 里，
 * 这样战队详情 / 赛事详情以后想嵌一块聊天也只挂这一个组件。
 */
export interface ChatPanelProps {
  room: ChatRoom;
  roomId?: string;
  title: string;
  subtitle?: string;
  /** 空频道时的引导文案。 */
  emptyHint?: string;
  /** 面板高度交给调用方：桌面两栏时用视口高度，嵌在详情页时可以给得矮一点。 */
  heightClass?: string;
  className?: string;
}

export function ConnectionPill({
  connected,
  reconnecting,
}: {
  connected: boolean;
  reconnecting: boolean;
}) {
  if (connected) {
    return (
      <Badge tone="success" className="gap-2">
        <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-current" />
        已连接
      </Badge>
    );
  }
  if (reconnecting) {
    return (
      <Badge tone="flare" className="gap-2">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
        重连中
      </Badge>
    );
  }
  return (
    <Badge tone="muted" className="gap-2">
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
      离线
    </Badge>
  );
}

function MessageRow({
  message,
  isMine,
  canDelete,
  deleting,
  onDelete,
}: {
  message: ChatMessage;
  isMine: boolean;
  canDelete: boolean;
  deleting: boolean;
  onDelete: (id: string) => void;
}) {
  return (
    <li className={cn("group flex items-start gap-2.5 sm:gap-3", isMine && "flex-row-reverse text-right")}>
      <MemberAvatar
        name={message.user.username}
        avatarUrl={message.user.avatarUrl}
        className="h-9 w-9 text-[12px]"
      />

      <div className="min-w-0 max-w-[min(100%,44rem)]">
        <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", isMine && "justify-end")}>
          <span className="truncate font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
            {message.user.username}
          </span>
          {message.user.rankTier || message.user.rankTierLabel ? (
            <RankTag tier={message.user.rankTier} className="text-[11px]" />
          ) : null}
          <time
            dateTime={message.createdAt}
            title={formatFullDateTime(message.createdAt)}
            className="font-mono text-[11px] tabular-nums tracking-[0.06em] text-muted/70"
          >
            {formatTime(message.createdAt)}
          </time>
          {message.pending ? (
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/60">
              发送中
            </span>
          ) : null}
        </div>

        <p
          className={cn(
            "clip-notch-sm mt-1 whitespace-pre-wrap break-words border px-3 py-2 text-[13px] leading-relaxed",
            isMine
              ? "border-ember/35 bg-ember/[0.09] text-ink"
              : "border-line/70 bg-void/50 text-muted",
          )}
        >
          {message.body}
        </p>
      </div>

      {canDelete ? (
        <Button
          size="icon"
          variant="ghost"
          aria-label={`删除 ${message.user.username} 的这条消息`}
          title="删除消息"
          disabled={deleting}
          onClick={() => onDelete(message.id)}
          className="mt-6 h-8 w-8 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
        >
          {deleting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-ember" />
          ) : (
            <Trash2 className="h-3.5 w-3.5 text-ember/80" />
          )}
        </Button>
      ) : null}
    </li>
  );
}

export function ChatPanel({
  room,
  roomId,
  title,
  subtitle,
  emptyHint,
  heightClass = "h-[64vh] min-h-[440px]",
  className,
}: ChatPanelProps) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const staff = isAdmin(user);

  const {
    messages,
    loading,
    loadingMore,
    hasMore,
    loadMore,
    send,
    remove,
    sending,
    deletingId,
    connected,
    reconnecting,
    muted,
    mutedUntil,
    canSend,
    loginRequired,
    blockReason,
    clearBlock,
    loadError,
    reload,
    speakerCount,
  } = useChat(room, roomId);

  const [draft, setDraft] = useState("");
  const [atBottom, setAtBottom] = useState(true);

  const listRef = useRef<HTMLDivElement | null>(null);
  // 用 ref 同步「是否贴底」：滚动回调里要立刻读到，state 会有一次渲染的延迟。
  const atBottomRef = useRef(true);

  const scrollToBottom = useCallback((smooth: boolean) => {
    const element = listRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    atBottomRef.current = true;
    setAtBottom(true);
  }, []);

  const handleScroll = () => {
    const element = listRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const bottom = distance < 56;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
  };

  const lastId = messages.length > 0 ? messages[messages.length - 1]?.id : undefined;

  // 首屏 / 换频道：历史加载完直接贴底（聊天习惯是从最新一条往上读）。
  useEffect(() => {
    if (loading) return;
    scrollToBottom(false);
  }, [loading, room, roomId, scrollToBottom]);

  // 新消息只在用户本来就在底部时才自动滚，往上翻历史时不被抢走位置。
  useEffect(() => {
    if (!lastId) return;
    if (atBottomRef.current) scrollToBottom(true);
  }, [lastId, scrollToBottom]);

  const submit = () => {
    if (!canSend || sending) return;
    const body = draft.trim();
    if (!body) return;
    void send(body).then((ok) => {
      // 成功才清空输入框；被拦下时保留原文，改几个字就能重发。
      if (ok) setDraft("");
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组字时的 Enter 是选词，不是发送。
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    submit();
  };

  const placeholder = !token
    ? "登录后才能查看频道消息与发言"
    : muted
      ? "你已被禁言，暂时无法发言"
      : !canSend
        ? "你在这个频道没有发言权限"
        : "说点什么…Enter 发送 / Shift+Enter 换行";

  const notReadyForRoom = room !== "global" && !(roomId ?? "").trim();

  return (
    <section
      className={cn(
        "hud-frame clip-notch-sm flex flex-col overflow-hidden border border-line/80 bg-panel/60",
        heightClass,
        className,
      )}
    >
      {/* 头：频道名 + 连接状态 */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-void/50 px-3.5 py-2.5 sm:px-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.28em] text-ember/80">
            <span className="h-px w-5 bg-ember/70" />
            {room === "global" ? "GLOBAL" : room === "team" ? "TEAM" : "TOURNAMENT"}
          </div>
          <h2 className="mt-0.5 truncate font-display text-base font-bold uppercase tracking-[0.06em] text-ink sm:text-lg">
            {title}
          </h2>
          {subtitle ? (
            <p className="mt-0.5 line-clamp-1 text-[11px] leading-relaxed text-muted">{subtitle}</p>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
            {loading ? "—" : `${messages.length} 条 · ${speakerCount} 人`}
          </span>
          <ConnectionPill connected={connected} reconnecting={reconnecting} />
          <Button
            size="icon"
            variant="ghost"
            aria-label="重新加载聊天记录"
            title="重新加载"
            disabled={loading}
            onClick={reload}
            className="h-7 w-7"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </div>
      </header>

      {/* 消息流 */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-4"
        aria-live="polite"
        aria-label={`${title} 消息列表`}
      >
        {notReadyForRoom ? (
          <EmptyState
            title="还没选频道对象"
            description="先在左边选一支战队或一场赛事，再进对应的频道。"
            icon={<MessageSquare className="h-6 w-6" />}
          />
        ) : loginRequired ? (
          <EmptyState
            title="登录后进入频道"
            description="站内频道只对登录用户开放：登录后能看到历史消息、实时发言，也能撤回自己的发言。"
            icon={<MessageSquare className="h-6 w-6" />}
            action={
              <Link to="/login">
                <Button size="sm">登录账号</Button>
              </Link>
            }
          />
        ) : loading ? (
          <div className="space-y-3.5">
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <div key={index} className="flex items-start gap-3">
                <Skeleton className="h-9 w-9 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3 w-28" />
                  <Skeleton className={cn("h-9", index % 2 === 0 ? "w-3/4" : "w-1/2")} />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <EmptyState
            title="聊天记录加载失败"
            description={loadError}
            icon={<MessageSquare className="h-6 w-6" />}
            action={
              <Button variant="secondary" size="sm" onClick={reload}>
                <RefreshCw className="h-3.5 w-3.5" />
                重新加载
              </Button>
            }
          />
        ) : messages.length === 0 ? (
          <EmptyState
            title="这里还没有人开口"
            description={emptyHint ?? "第一条消息由你打破僵局：约训、找人、或者打个招呼。"}
            icon={<MessageSquare className="h-6 w-6" />}
          />
        ) : (
          <>
            {hasMore ? (
              <div className="mb-3 flex justify-center">
                <Button variant="ghost" size="sm" disabled={loadingMore} onClick={loadMore}>
                  {loadingMore ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowDown className="h-3.5 w-3.5 rotate-180" />
                  )}
                  加载更早的消息
                </Button>
              </div>
            ) : null}

            <ul className="space-y-3.5">
              {messages.map((message) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  isMine={Boolean(user && message.userId === user.id)}
                  canDelete={Boolean(
                    !message.pending && (staff || (user && message.userId === user.id)),
                  )}
                  deleting={deletingId === message.id}
                  onDelete={(id) => void remove(id)}
                />
              ))}
            </ul>
          </>
        )}

        {!atBottom && !loading && messages.length > 0 ? (
          <div className="pointer-events-none sticky bottom-1 flex justify-center">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => scrollToBottom(true)}
              className="pointer-events-auto shadow-lg"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              回到底部
            </Button>
          </div>
        ) : null}
      </div>

      {/* 发送区 */}
      <div className="shrink-0 border-t border-line/70 bg-void/45 px-3 py-2.5 sm:px-4">
        {blockReason ? (
          <div className="mb-2 flex items-start gap-2 border border-red-500/40 bg-red-500/10 px-2.5 py-1.5">
            <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-400" />
            <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-red-400 [[data-mode=light]_&]:text-red-700">
              {blockReason}
            </p>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={clearBlock}
              className="shrink-0 text-red-400/70 transition-colors hover:text-red-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {muted ? (
          <div className="mb-2 border border-flare/40 bg-flare/10 px-2.5 py-1.5 font-mono text-[11px] tracking-[0.06em] text-flare">
            已被禁言 · {mutedUntil ? `解禁时间 ${formatFullDateTime(mutedUntil)}` : "解禁时间待定"}
          </div>
        ) : null}

        {!token ? (
          <div className="mb-2 flex flex-wrap items-center gap-2 border border-line/80 bg-white/[0.03] px-2.5 py-1.5">
            <p className="text-[12px] text-muted">登录后才能查看频道消息与发言。</p>
            <Link to="/login" className="ml-auto">
              <Button size="sm" variant="secondary">
                登录账号
              </Button>
            </Link>
          </div>
        ) : null}

        {token && !canSend && !muted ? (
          <div className="mb-2 border border-line/80 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] tracking-[0.06em] text-muted">
            你在这个频道没有发言权限（战队频道限队内成员，赛事频道限报名队伍 / 观战者 / 主办方）。
          </div>
        ) : null}

        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            rows={2}
            maxLength={CHAT_BODY_LIMIT}
            disabled={!canSend}
            placeholder={placeholder}
            aria-label={`在 ${title} 发言`}
            onChange={(event) => setDraft(event.target.value.slice(0, CHAT_BODY_LIMIT))}
            onKeyDown={handleKeyDown}
            className="clip-notch-sm min-h-[54px] max-h-32 flex-1 resize-none border border-line bg-void/70 px-3 py-2 text-[13px] leading-relaxed text-ink transition-colors placeholder:text-muted/60 focus:border-ember/70 focus:outline-none focus:ring-2 focus:ring-ember/15 disabled:opacity-50"
          />
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span
              className={cn(
                "font-mono text-[11px] tabular-nums tracking-[0.08em]",
                draft.length >= CHAT_BODY_LIMIT ? "text-ember" : "text-muted/70",
              )}
            >
              {draft.length}/{CHAT_BODY_LIMIT}
            </span>
            <Button
              size="sm"
              disabled={!canSend || sending || draft.trim().length === 0}
              onClick={submit}
              className="w-[84px]"
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              发送
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

export default ChatPanel;

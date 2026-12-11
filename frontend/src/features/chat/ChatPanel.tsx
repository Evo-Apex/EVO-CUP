import {
  ArrowDown,
  Flag,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { EmptyState } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Label, Select, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import {
  CHAT_BODY_LIMIT,
  useChat,
  type ChatMessage,
  type ChatRoom,
  type ChatUser,
} from "@/features/chat/useChat";
import { MemberAvatar, RankTag } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { formatFullDateTime, formatTime } from "@/lib/format";
import type { InviteView, TeamView } from "@/lib/types";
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

/** 战队上限（3 主力 + 1 替补）。和后端 maxMembersPerTeam 对齐：满员的队不摆邀请按钮，省得点了必 409。 */
const TEAM_MEMBER_LIMIT = 4;

/**
 * 举报理由。
 * value 必须是后端约定的英文枚举（abuse / politics / sexual / spam / other），
 * 中文只是展示名 —— 换成中文提交后端会当成非法枚举拒掉。
 */
export type ReportReason = "abuse" | "politics" | "sexual" | "spam" | "other";

const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: "abuse", label: "辱骂" },
  { value: "politics", label: "政治敏感" },
  { value: "sexual", label: "色情" },
  { value: "spam", label: "广告引流" },
  { value: "other", label: "其他" },
];

/** 备注上限 200 字：与后端校验对齐，前端先截断，用户不会写完一大段才被拒。 */
const REPORT_NOTE_LIMIT = 200;

/**
 * 正文里的 @提及规则：@ + 3~20 位字母 / 数字 / 下划线。
 *
 * 只承认「独立成词」的提及：
 * 1) 前面不能紧邻 [a-zA-Z0-9_]，否则 a@abc.com 这类邮箱会被误染色；
 * 2) 后面也不能还接着同样的字符，否则超长 ID 只会被截走前 20 位，
 *    剩下的半截留在正文里，chip 看着像被啃了一口。
 * 不用 lookbehind 是因为目标浏览器里还有老 Safari，手工判断前一个字符最省心。
 */
const isMentionWordChar = (char: string | undefined): boolean =>
  char !== undefined && /[a-zA-Z0-9_]/.test(char);

/** 把正文切成「普通文本 / 提及」片段，顺序保持原样，不改动任何字符。 */
function splitMentions(body: string): { text: string; mention: boolean }[] {
  const parts: { text: string; mention: boolean }[] = [];
  // 正则放在函数里 new：带 g 的 RegExp 会带 lastIndex 状态，
  // 模块级共享在并发渲染 / StrictMode 重放时容易吃到别人的游标位置。
  const pattern = /@[a-zA-Z0-9_]{3,20}/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    // start === cursor 说明这条紧贴着上一条提及（如「@abc@def」），那是边界而不是邮箱，不能再挡。
    const gluedToWord = isMentionWordChar(body[start - 1]) && start !== cursor;
    if (gluedToWord || isMentionWordChar(body[end])) continue;
    if (start > cursor) parts.push({ text: body.slice(cursor, start), mention: false });
    parts.push({ text: match[0], mention: true });
    cursor = end;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor), mention: false });
  return parts;
}

/**
 * 消息正文渲染：@提及 用 ember 色 chip 高亮，其余字符原样输出。
 *
 * 一段正文只切成若干 inline 片段，整体仍是一个 <p>：
 * 外层已经声明了 whitespace-pre-wrap（保留换行 / 连续空格）和 break-words（超长串折行），
 * 只要不插块级元素，这两条排版约定就继续生效。
 */
function MessageBody({ body }: { body: string }) {
  // 同一条消息在列表里只会重渲染几次，但历史消息多时仍值得缓存一份切分结果。
  const parts = useMemo(() => splitMentions(body), [body]);
  return (
    <>
      {parts.map((part, index) =>
        part.mention ? (
          <span
            key={`${index}:${part.text}`}
            // 圆角在这套 HUD 皮里没有先例（全站都是切角/直角），所以只给底色 + ember 字色，
            // 靠色块把提及从正文里拎出来；px-1 让底色不至于贴着字压死。
            className="bg-ember/15 px-1 font-medium text-ember"
          >
            {part.text}
          </span>
        ) : (
          <span key={`${index}:${part.text}`}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * 发言者是不是 staff。
 *
 * 后端消息快照（ChatUserBrief）目前只有 id / 昵称 / 头像 / 段位，没有 role；
 * 带了就用它挡掉必然 403 的邀请，没带就交给后端返回 403 时把原因透出来。
 */
function isStaffAuthor(author: ChatUser): boolean {
  const role = (author.role ?? "").trim();
  return role === "admin" || role === "maintainer";
}

function MessageRow({
  message,
  isMine,
  canDelete,
  deleting,
  onDelete,
  canInvite,
  inviting,
  inviteTeamName,
  onInvite,
  canReport,
  reported,
  reporting,
  onReport,
}: {
  message: ChatMessage;
  isMine: boolean;
  canDelete: boolean;
  deleting: boolean;
  onDelete: (id: string) => void;
  canInvite: boolean;
  inviting: boolean;
  inviteTeamName: string;
  onInvite: (message: ChatMessage) => void;
  /** 能不能举报：非自己、非 staff 视角、还没举报过、不是乐观消息。 */
  canReport: boolean;
  /** 本次会话已经举报过：按钮转灰态，用户不会以为刚才没点中。 */
  reported: boolean;
  reporting: boolean;
  onReport: (message: ChatMessage) => void;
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
          <MessageBody body={message.body} />
        </p>
      </div>

      {canDelete || canInvite || canReport || reported ? (
        // 操作区默认透明，hover / 键盘聚焦才显形：常态下一列消息不该被一堆图标切碎。
        <div className="mt-6 flex shrink-0 flex-col items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          {canInvite ? (
            <Button
              size="icon"
              variant="ghost"
              aria-label={`邀请 ${message.user.username} 加入 ${inviteTeamName}`}
              title={`邀请 ${message.user.username} 加入 ${inviteTeamName}`}
              disabled={inviting}
              onClick={() => onInvite(message)}
              className="h-8 w-8"
            >
              {inviting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-ion" />
              ) : (
                <UserPlus className="h-3.5 w-3.5 text-ion/80" />
              )}
            </Button>
          ) : null}

          {canReport || reported ? (
            <Button
              size="icon"
              variant="ghost"
              aria-label={
                reported ? "该消息已举报" : `举报 ${message.user.username} 的这条消息`
              }
              title={reported ? "已举报，等待管理员处理" : "举报这条消息"}
              disabled={reported || reporting}
              onClick={() => onReport(message)}
              className="h-8 w-8"
            >
              {reporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-flare" />
              ) : (
                <Flag
                  className={cn(
                    "h-3.5 w-3.5",
                    reported ? "text-muted/40" : "text-flare/80",
                  )}
                />
              )}
            </Button>
          ) : null}

          {canDelete ? (
            <Button
              size="icon"
              variant="ghost"
              aria-label={`删除 ${message.user.username} 的这条消息`}
              title="删除消息"
              disabled={deleting}
              onClick={() => onDelete(message.id)}
              className="h-8 w-8"
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-ember" />
              ) : (
                <Trash2 className="h-3.5 w-3.5 text-ember/80" />
              )}
            </Button>
          ) : null}
        </div>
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
    online,
  } = useChat(room, roomId);

  const queryClient = useQueryClient();

  const [draft, setDraft] = useState("");
  const [atBottom, setAtBottom] = useState(true);
  /** 二次确认中的邀请对象：非空即弹确认框（误点邀请会真的给人家推通知，必须挡一道）。 */
  const [inviteTarget, setInviteTarget] = useState<ChatMessage | null>(null);
  /** 本次会话里已邀请成功的人：按钮即时消失，免得连点后被后端 409 打回。 */
  const [invitedIds, setInvitedIds] = useState<string[]>([]);

  /* ------------------------------ 举报入口 ------------------------------ */

  /** 举报弹窗正在对哪条消息开：非空即弹窗。 */
  const [reportTarget, setReportTarget] = useState<ChatMessage | null>(null);
  /**
   * 本会话里已经举报过的消息 id。
   * 只存内存：举报是个「提交即止」的动作，刷新页面后允许重新举报也不是坏事；
   * 但同一会话里反复弹同一个窗只会让用户重复点，所以本地记一份挡住。
   */
  const [reportedIds, setReportedIds] = useState<string[]>([]);
  const [reportReason, setReportReason] = useState<ReportReason>("abuse");
  const [reportNote, setReportNote] = useState("");
  const [reportError, setReportError] = useState<string | null>(null);

  const reportMutation = useMutation({
    mutationFn: (vars: { id: string; reason: ReportReason; note: string }) =>
      api.post<unknown>(`/chat/messages/${encodeURIComponent(vars.id)}/report`, {
        reason: vars.reason,
        // 备注是可选字段：空字符串也照发会让后端多一条空串记录，干脆不带。
        ...(vars.note ? { note: vars.note } : {}),
      }),
    onSuccess: (_data, vars) => {
      toast.success("举报已提交，管理员会处理");
      setReportedIds((prev) => (prev.includes(vars.id) ? prev : [...prev, vars.id]));
      setReportTarget(null);
      setReportNote("");
      setReportError(null);
    },
    onError: (error) => {
      // 后端的中文提示原样透出（已举报 / 消息不存在 / 不能举报自己），不自己编一套。
      const text = (error as Error).message || "举报失败，请稍后重试";
      setReportError(text);
      toast.error(text);
    },
  });

  /** 打开举报窗时重置表单：上一次填的备注不该顺延到另一条消息上。 */
  const openReport = (message: ChatMessage) => {
    setReportTarget(message);
    setReportReason("abuse");
    setReportNote("");
    setReportError(null);
  };

  const confirmReport = () => {
    if (!reportTarget || reportMutation.isPending) return;
    reportMutation.mutate({
      id: reportTarget.id,
      reason: reportReason,
      note: reportNote.trim(),
    });
  };

  /**
   * 能不能举报这条消息。
   *
   * staff 不显示：管理员在后台「聊天治理 / 举报」里直接处理，自己再走一遍举报入口
   * 只会让同一条消息产生两条待处理记录。自己的消息也没必要举报（删掉就行），
   * 乐观消息（pending）还没有服务端 id，点了也只会 404。
   */
  const canReport = (message: ChatMessage): boolean => {
    if (!token || !user || staff) return false;
    if (message.pending) return false;
    if (message.userId === user.id) return false;
    if (reportedIds.includes(message.id)) return false;
    return true;
  };

  /* ------------------------------ 邀请入队 ------------------------------ */

  // 邀请必须有个「以哪支战队的名义」的上下文：这里取当前用户当队长的战队。
  // 用 qk.myTeams() 与聊天页共享同一份缓存，不额外多打接口。
  const myTeamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
    staleTime: 30_000,
  });

  const captainTeams = useMemo(
    () => (myTeamsQuery.data?.items ?? []).filter((team) => Boolean(user && team.captainId === user.id)),
    [myTeamsQuery.data, user],
  );

  // 在自己战队的频道里就默认用这支队，其它频道退回第一支自己当队长的队。
  const inviteTeam =
    captainTeams.find((team) => room === "team" && team.id === roomId) ?? captainTeams[0] ?? null;

  const inviteMemberIds = useMemo(
    () => new Set((inviteTeam?.members ?? []).map((member) => member.userId)),
    [inviteTeam],
  );

  const inviteMutation = useMutation({
    mutationFn: (vars: { teamId: string; userId: string; username: string }) =>
      // 直接邀请接口：不要求对方挂着「求组队」，聊天里看到人就能拉（被邀请方仍需自己接受）。
    api.post<InviteView>(`/teams/${vars.teamId}/invites`, { userId: vars.userId }),
    onSuccess: (_data, vars) => {
      toast.success(`已向 ${vars.username} 发出入队邀请`);
      setInviteTarget(null);
      setInvitedIds((prev) => (prev.includes(vars.userId) ? prev : [...prev, vars.userId]));
      // 对方「我的邀请」列表变了，顺手失效一次，别让人以为没发出去。
      void queryClient.invalidateQueries({ queryKey: qk.invites() });
    },
    onError: (error) => {
      // 403 无权限 / 409 已在该队 / 404 未开放求组：后端给的中文原样透出，不自己编一套。
      toast.error((error as Error).message);
    },
  });

  /** 能不能邀请这条消息的作者：队长身份 + 非自己 + 不在队里 + 不是 staff + 队未满。 */
  const canInvite = (message: ChatMessage): boolean => {
    if (!inviteTeam || !user || !token) return false;
    if (message.pending) return false;
    if (message.userId === user.id) return false;
    if (inviteMemberIds.has(message.userId)) return false;
    if (invitedIds.includes(message.userId)) return false;
    if (inviteTeam.memberCount >= TEAM_MEMBER_LIMIT) return false;
    if (isStaffAuthor(message.user)) return false;
    return true;
  };

  const confirmInvite = () => {
    if (!inviteTarget || !inviteTeam || inviteMutation.isPending) return;
    inviteMutation.mutate({
      teamId: inviteTeam.id,
      userId: inviteTarget.userId,
      username: inviteTarget.user.username,
    });
  };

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
        : "说点什么… Enter 发送 / Shift+Enter 换行 · 输入 @用户名 可提醒队友";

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
          {/* 邀请入队要有个「以哪支队的名义」，把上下文写在头部，用户点按钮前就知道会发去哪。 */}
          {inviteTeam ? (
            <p className="mt-0.5 line-clamp-1 font-mono text-[11px] tracking-[0.12em] text-ion/80">
              当前战队：{inviteTeam.name}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
            {loading ? "—" : `${messages.length} 条 · ${speakerCount} 人`}
          </span>
          {/* 在线人数每 30 秒轮询，页面隐藏时暂停；null = 未知，显示「—」而不是假的 0。 */}
          <span
            title="在线人数每 30 秒刷新一次，页面切到后台时暂停"
            className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70"
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                online === null ? "bg-muted/40" : "bg-success",
              )}
            />
            {online === null ? "— 人在线" : `${online} 人在线`}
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
                  canInvite={canInvite(message)}
                  inviting={
                    inviteMutation.isPending && inviteTarget?.id === message.id
                  }
                  inviteTeamName={inviteTeam?.name ?? ""}
                  onInvite={setInviteTarget}
                  canReport={canReport(message)}
                  reported={reportedIds.includes(message.id)}
                  reporting={reportMutation.isPending && reportTarget?.id === message.id}
                  onReport={openReport}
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

      {/* 邀请二次确认：邀请会真的给对面推一条待处理邀请，点错不该有副作用。 */}
      <Dialog
        open={Boolean(inviteTarget && inviteTeam)}
        onOpenChange={(open) => {
          if (!open) setInviteTarget(null);
        }}
        title="发出入队邀请"
        description={inviteTeam ? `以「${inviteTeam.name}」的名义发出` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setInviteTarget(null)}>
              取消
            </Button>
            <Button onClick={confirmInvite} disabled={inviteMutation.isPending}>
              {inviteMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              确认邀请
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-[13px] leading-relaxed text-muted">
          <p>
            将邀请{" "}
            <span className="font-display font-semibold text-ink">
              {inviteTarget?.user.username ?? ""}
            </span>{" "}
            加入{" "}
            <span className="font-display font-semibold text-ink">
              {inviteTeam?.name ?? ""}
            </span>
            （当前 {inviteTeam?.memberCount ?? 0}/{TEAM_MEMBER_LIMIT} 人）。
          </p>
          <p className="text-[12px]">
            对方会在「我的邀请」里看到这条请求并决定是否接受；同一支战队重复邀请会被后端拦下。
          </p>
        </div>
      </Dialog>

      {/*
        举报弹窗：POST /api/chat/messages/:id/report。
        把被举报的那条原文贴回弹窗里 —— 消息列表里的 icon 只有 14px，
        不确认一遍很容易举报到上下相邻的另一条。
      */}
      <Dialog
        open={reportTarget !== null}
        onOpenChange={(open) => {
          // 提交中不让 Esc / 遮罩关掉：请求已发出，关窗只会让人以为没提交。
          if (!open && !reportMutation.isPending) setReportTarget(null);
        }}
        title="举报这条消息"
        description="提交后进入后台待处理队列，管理员复核后决定驳回 / 删消息 / 禁言。"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setReportTarget(null)}
              disabled={reportMutation.isPending}
            >
              取消
            </Button>
            <Button type="button" onClick={confirmReport} disabled={reportMutation.isPending}>
              {reportMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Flag className="h-3.5 w-3.5" />
              )}
              {reportMutation.isPending ? "提交中" : "提交举报"}
            </Button>
          </>
        }
      >
        <div className="space-y-3.5">
          <div className="border border-line/70 bg-void/40 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-[13px] font-semibold text-ink">
                {reportTarget?.user.username ?? ""}
              </span>
              <time className="font-mono text-[11px] tabular-nums tracking-[0.06em] text-muted/70">
                {formatFullDateTime(reportTarget?.createdAt)}
              </time>
            </div>
            <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted">
              {/* 引用原文也走同一套提及渲染：弹窗里和列表里长得一样，才不容易举报错相邻那条。 */}
              <MessageBody body={reportTarget?.body ?? ""} />
            </p>
          </div>

          <Field>
            <Label htmlFor="report-reason">举报理由</Label>
            <Select
              id="report-reason"
              value={reportReason}
              onChange={(event) => setReportReason(event.target.value as ReportReason)}
              className="h-9 text-[13px]"
            >
              {REPORT_REASONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field>
            <Label htmlFor="report-note">备注（可选）</Label>
            <Textarea
              id="report-note"
              value={reportNote}
              rows={3}
              placeholder="补充说明哪句话、什么场景，方便管理员快速判断"
              onChange={(event) => setReportNote(event.target.value.slice(0, REPORT_NOTE_LIMIT))}
              className="min-h-[72px] text-[13px]"
            />
            <p className="mt-1 text-right font-mono text-[11px] tabular-nums tracking-[0.08em] text-muted/70">
              {reportNote.length}/{REPORT_NOTE_LIMIT}
            </p>
          </Field>

          <FieldError>{reportError}</FieldError>
        </div>
      </Dialog>
    </section>
  );
}

export default ChatPanel;

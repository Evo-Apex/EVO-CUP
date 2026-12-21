import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  BookMarked,
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Flag,
  Lightbulb,
  Loader2,
  MessageSquareOff,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserX,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 契约类型                                                                    */
/*   · 消息 / 禁言 / 拦截记录三份回包都是 { data: { items } }，api 层已剥壳      */
/*   · user 是后端带回的轻量用户，字段缺省时前端只显示占位，不当成错误          */
/* -------------------------------------------------------------------------- */

interface ChatUserLite {
  username: string;
  avatarUrl?: string;
}

interface ChatMessageRow {
  id: string;
  roomType: string;
  roomId: string;
  userId: string;
  body: string;
  createdAt: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
  user?: ChatUserLite | null;
}

interface ChatMuteRow {
  userId: string;
  reason: string;
  expiresAt: string;
  user?: ChatUserLite | null;
}

interface ModerationEventRow {
  id: string;
  userId: string;
  roomType: string;
  roomId: string;
  category: string;
  snippet: string;
  createdAt: string;
  user?: ChatUserLite | null;
}

/**
 * 一条举报。
 *
 * 回包有两种形态，都认：
 *   · 约定契约：message / reporter / author 三个嵌套快照；
 *   · 当前后端实现：messageSnippet / reporterName / messageAuthorName 扁平字段。
 * 字段缺省一律退到占位，渲染层不判空 —— 少一个字段不该让整行变空白。
 */
interface ChatReportRow {
  id: string;
  messageId: string;
  reporterId: string;
  reason: string;
  reasonLabel?: string | null;
  note?: string | null;
  status: string;
  handledAt?: string | null;
  createdAt: string;
  message?: { id: string; body: string; userId: string; user?: ChatUserLite | null } | null;
  reporter?: ChatUserLite | null;
  author?: ChatUserLite | null;
  /** 以下为当前后端实现的扁平字段（messageSnippet 已在后端截到 60 字）。 */
  messageSnippet?: string | null;
  messageDeleted?: boolean;
  messageAuthorName?: string | null;
  reporterName?: string | null;
  roomType?: string | null;
}

/** 被举报消息正文：嵌套优先，其次扁平片段。 */
function reportBody(report?: ChatReportRow | null): string {
  if (!report) return "";
  return report.message?.body || report.messageSnippet || "";
}

/** 作者展示名：嵌套 user 快照 → 扁平 messageAuthorName。 */
function reportAuthorName(report?: ChatReportRow | null): string {
  if (!report) return "未知用户";
  return (
    report.author?.username ||
    report.message?.user?.username ||
    report.messageAuthorName ||
    "未知用户"
  );
}

function reportAuthorAvatar(report?: ChatReportRow | null): string | undefined {
  return report?.author?.avatarUrl || report?.message?.user?.avatarUrl || undefined;
}

/** 举报人展示名：嵌套 reporter 快照 → 扁平 reporterName。 */
function reportReporterName(report?: ChatReportRow | null): string {
  if (!report) return "未知用户";
  return report.reporter?.username || report.reporterName || "未知用户";
}

/** 理由文案：后端的 reasonLabel 最准（辱骂攻击 / 色情低俗…），没有才退到本地表。 */
function reportReasonText(report?: ChatReportRow | null): string {
  if (!report) return "未分类";
  return report.reasonLabel?.trim() || categoryMeta(report.reason).label;
}

/**
 * 追加词库里的一行。
 * createdBy 后端只回 uuid（不回用户名）：这里是运营留档用的「谁加的」，
 * 拿 id 去用户页能查到人，多查一次也比让接口多做一次 join 便宜。
 */
interface BlocklistRow {
  id: string;
  word: string;
  category: string;
  createdBy: string;
  createdAt: string;
}

/** 候选词：来自拦截记录的高频命中词，count 是被拦了多少次。 */
interface WordSuggestionRow {
  word: string;
  count: number;
}

interface AdminUserLite {
  id: string;
  username: string;
}

/** 频道类型：与后端 model.ChatRoomType 的三个值一一对应。 */
const ROOM_TYPES = [
  { value: "global", label: "世界频道" },
  { value: "team", label: "战队频道" },
  { value: "tournament", label: "赛事频道" },
] as const;

function roomLabel(roomType?: string | null): string {
  if (!roomType) return "未知频道";
  const hit = ROOM_TYPES.find((item) => item.value === roomType);
  return hit ? hit.label : roomType;
}

/** 频道类型的徽章配色：大厅走主色，战队/赛事用另外两支强调色区分。 */
const ROOM_TONES: Record<string, "ember" | "ion" | "flare"> = {
  global: "ember",
  team: "ion",
  tournament: "flare",
};

type BadgeTone = "default" | "ember" | "flare" | "ion" | "success" | "warning" | "muted";

/**
 * 屏蔽词分类 → 中文徽章。
 * 后端把 category 当短串存（辱骂 / 政治敏感 / 色情 / 广告），历史数据可能还是英文枚举，
 * 所以两边都认；认不出来就原样显示，方便线上直接看出多了哪一类。
 */
const CATEGORY_META: Record<string, { label: string; tone: BadgeTone }> = {
  insult: { label: "辱骂", tone: "ember" },
  abuse: { label: "辱骂", tone: "ember" },
  辱骂: { label: "辱骂", tone: "ember" },
  political: { label: "政治敏感", tone: "warning" },
  politics: { label: "政治敏感", tone: "warning" },
  政治敏感: { label: "政治敏感", tone: "warning" },
  sexual: { label: "色情", tone: "flare" },
  porn: { label: "色情", tone: "flare" },
  色情: { label: "色情", tone: "flare" },
  spam: { label: "广告", tone: "ion" },
  ad: { label: "广告", tone: "ion" },
  广告: { label: "广告", tone: "ion" },
  // 举报理由里的「其他」：屏蔽词那边不会用，但两处共用一张表省得再分叉
  other: { label: "其他", tone: "muted" },
};

function categoryMeta(category?: string | null): { label: string; tone: BadgeTone } {
  if (!category) return { label: "未分类", tone: "muted" };
  return CATEGORY_META[category] ?? CATEGORY_META[category.toLowerCase()] ?? {
    label: category,
    tone: "muted",
  };
}

const CHAT_LIMIT = 50;
const EVENT_LIMIT = 50;
const MUTE_MIN = 1;
const MUTE_MAX = 10080;

/** 举报列表一页条数：与接口默认对齐，写一处方便以后统一调大。 */
const REPORT_LIMIT = 50;

/**
 * 举报的可处理动作。
 * value 必须是后端约定的 action（dismiss / delete_message / mute_user），
 * 文案只是给运营看的中文；mute_user 才会额外带 minutes。
 */
type ReportAction = "dismiss" | "delete_message" | "mute_user";

const MUTE_ACTION_MINUTES = 60;

const REPORT_ACTION_META: Record<
  ReportAction,
  { title: string; verb: string; description: string; confirm: string; danger: boolean }
> = {
  dismiss: {
    title: "驳回举报",
    verb: "驳回",
    description: "驳回只是给这条举报结案：消息保留、作者不受影响。判错了由用户重新举报即可。",
    confirm: "确认驳回",
    danger: false,
  },
  delete_message: {
    title: "删除被举报消息",
    verb: "删消息",
    description: "删除后被举报消息在频道内立即消失（软删除，原行与操作人留档），举报记为已处理。",
    confirm: "确认删除",
    danger: true,
  },
  mute_user: {
    title: "禁言消息作者",
    verb: "禁言",
    description: `作者会在全部频道被禁止发言 ${MUTE_ACTION_MINUTES} 分钟，到期自动恢复；举报记为已处理。`,
    confirm: `确认禁言 ${MUTE_ACTION_MINUTES} 分钟`,
    danger: true,
  },
};

/** 举报状态筛选：三个值就是后端 status 参数的完整枚举（没有「全部」时就别造一个必 400 的值）。 */
const REPORT_STATUS_OPTIONS = [
  { value: "open", label: "待处理" },
  { value: "resolved", label: "已处理" },
  { value: "dismissed", label: "已驳回" },
] as const;

type ReportStatus = (typeof REPORT_STATUS_OPTIONS)[number]["value"];

const REPORT_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  open: { label: "待处理", tone: "warning" },
  resolved: { label: "已处理", tone: "success" },
  dismissed: { label: "已驳回", tone: "muted" },
};

function reportStatusMeta(status?: string | null): { label: string; tone: BadgeTone } {
  if (!status) return { label: "未知", tone: "muted" };
  return REPORT_STATUS_META[status] ?? { label: status, tone: "muted" };
}

/** 追加词长度：与后端校验保持一致（按字符算，中文 2–24 个字）。 */
const WORD_MIN = 2;
const WORD_MAX = 24;
/** 候选词一次取多少条：后台页面看一屏够用，拉太多运营也读不完。 */
const SUGGESTION_LIMIT = 20;

/**
 * 追加词分类下拉。
 * value 必须用后端 moderation.Category 的英文枚举（insult / political / sexual / spam），
 * 中文只是展示名 —— 分类决定了玩家看到的那句「内容包含 X，已被拦截」。
 */
const BLOCKLIST_CATEGORIES = [
  { value: "insult", label: "辱骂" },
  { value: "political", label: "政治敏感" },
  { value: "sexual", label: "色情" },
  { value: "spam", label: "广告" },
] as const;

/** 按字符数（不是 UTF-16 码元）算长度：中文与 emoji 都按一个字算，才符合运营的直觉。 */
function charLength(value: string): number {
  return Array.from(value).length;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 禁言接口只收 userId，但运营手上多数时候只有用户名。
 * 这里先用后台用户检索把用户名换成 id：完全同名优先，其次唯一命中；
 * 多命中就要求填 id —— 猜错人把无辜玩家禁言，比让运营多查一次贵得多。
 */
async function resolveUserId(identifier: string): Promise<string> {
  const value = identifier.trim();
  if (UUID_RE.test(value)) return value;

  const payload = await api.get<{ items: AdminUserLite[] }>(
    `/admin/users?q=${encodeURIComponent(value)}`,
  );
  const items = payload.items ?? [];
  const exact = items.find((user) => user.username.toLowerCase() === value.toLowerCase());
  if (exact) return exact.id;
  if (items.length === 1) return items[0].id;
  throw new Error(
    items.length > 1 ? `「${value}」匹配到多个用户，请改填用户 ID` : `找不到用户名「${value}」`,
  );
}

/** 剩余禁言时长：粗到「天/小时/分」就够，秒级跳动只会晃眼。 */
function remainingLabel(expiresAt: string, now: number): string {
  const target = new Date(expiresAt).getTime();
  if (Number.isNaN(target)) return "——";
  const diff = target - now;
  if (diff <= 0) return "已到期";
  const totalMinutes = Math.floor(diff / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分`;
}

/* -------------------------------------------------------------------------- */
/* 删除消息（二次确认）                                                        */
/* -------------------------------------------------------------------------- */

function DeleteMessageDialog({
  message,
  open,
  onOpenChange,
}: {
  message: ChatMessageRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次换消息都退回未勾选：上一次的确认不能顺延到另一条消息上。
  useEffect(() => {
    if (open) {
      setArmed(false);
      setError(null);
    }
  }, [open, message?.id]);

  const mutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/chat/messages/${id}`),
    onSuccess: () => {
      toast.success("消息已删除");
      // 前缀失效：列表按筛选 + 分页分键，一次刷掉全部分页
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-messages"] });
      onOpenChange(false);
    },
    onError: (err) => {
      const text = (err as Error).message || "删除失败";
      setError(text);
      toast.error(text);
    },
  });

  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="删除聊天消息"
      description="删除后该消息在频道内立即消失，行与删除人仍会留档给审计。"
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !message || !armed}
            onClick={() => {
              if (message) mutation.mutate(message.id);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : "确认删除"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={message?.user?.avatarUrl} name={message?.user?.username ?? "?"} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {message?.user?.username ?? "未知用户"}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {roomLabel(message?.roomType)} · {message ? formatDateTime(message.createdAt) : "——"}
            </div>
          </div>
          <Badge tone={ROOM_TONES[message?.roomType ?? ""] ?? "muted"}>
            {message?.roomType ?? "unknown"}
          </Badge>
        </div>

        <div className="border border-line/70 bg-panel-2/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">内容预览</div>
          <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
            {message?.body || "——"}
          </p>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-void/30 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <input
            type="checkbox"
            checked={armed}
            onChange={(event) => setArmed(event.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[color:var(--accent)]"
          />
          <span>
            我已核对这条消息确实违规：删除会同时影响所有正在看该频道的用户，操作会写入审计流水。
          </span>
        </label>

        {error ? (
          <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Tab 1：消息                                                                 */
/* -------------------------------------------------------------------------- */

function MessagesTab() {
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [roomType, setRoomType] = useState("all");
  const [offset, setOffset] = useState(0);
  const [deleting, setDeleting] = useState<ChatMessageRow | null>(null);

  // 关键词防抖 300ms：每敲一个字都查会让分页和总数一直抖。
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // 筛选一变就回第一页：否则旧 offset 叠新条件多半是空结果。
  useEffect(() => {
    setOffset(0);
  }, [roomType, keyword]);

  const messagesQuery = useQuery({
    queryKey: qk.admin("chat-messages", `${roomType}|${keyword}|${offset}`),
    queryFn: () => {
      const params = new URLSearchParams({
        limit: String(CHAT_LIMIT),
        offset: String(offset),
      });
      if (roomType !== "all") params.set("roomType", roomType);
      if (keyword) params.set("q", keyword);
      return api.get<{ items: ChatMessageRow[]; total: number }>(
        `/admin/chat/messages?${params.toString()}`,
      );
    },
    // 翻页时保留上一页数据，表格不闪骨架
    placeholderData: keepPreviousData,
  });

  const items = messagesQuery.data?.items ?? [];
  const total = messagesQuery.data?.total ?? items.length;
  const pageIndex = Math.floor(offset / CHAT_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / CHAT_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + CHAT_LIMIT < total;
  const filtersActive = keyword !== "" || roomType !== "all";

  const resetFilters = () => {
    setSearch("");
    setRoomType("all");
  };

  return (
    <Panel>
      <PanelHead
        title="消息"
        icon={MessagesSquare}
        hint={`${total} 条 · 最近 ${CHAT_LIMIT} 条一页`}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void messagesQuery.refetch()}
            disabled={messagesQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", messagesQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        }
      />

      <Toolbar>
        <ToolbarField label="频道类型" htmlFor="chat-room" className="w-40">
          <Select
            id="chat-room"
            value={roomType}
            onChange={(event) => setRoomType(event.target.value)}
            className="h-9 text-[13px]"
          >
            <option value="all">全部频道</option>
            {ROOM_TYPES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </Select>
        </ToolbarField>

        <ToolbarField label="关键词" htmlFor="chat-q" className="min-w-[12rem] flex-1 sm:max-w-sm">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              id="chat-q"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="按消息正文搜索"
              aria-label="搜索聊天消息"
              className="h-9 pl-8 text-[13px]"
            />
          </div>
        </ToolbarField>

        {filtersActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
            清除筛选
          </Button>
        ) : null}

        <Meta className="ml-auto">
          命中 <span className="text-ink">{items.length}</span>
          {keyword ? ` · q=${keyword}` : ""}
        </Meta>
      </Toolbar>

      {messagesQuery.isError ? (
        <div className="p-2">
          <ErrorBlock
            title="消息列表加载失败"
            message={(messagesQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void messagesQuery.refetch()}
          />
        </div>
      ) : null}

      {messagesQuery.isLoading ? (
        <SkeletonRows rows={9} />
      ) : items.length === 0 ? (
        <div className="p-3">
          <EmptyBlock
            icon={MessageSquareOff}
            title={filtersActive ? "没有匹配的消息" : "还没有聊天消息"}
            hint={
              filtersActive
                ? "换个关键词，或把频道筛选清掉试试。"
                : "等玩家在频道里开口后再回来。"
            }
            action={
              filtersActive ? (
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  清除筛选
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[1000px]">
          <THead>
            <TH className="w-[8.5rem]">时间</TH>
            <TH className="w-[7rem]">频道</TH>
            <TH className="w-[9rem]">用户</TH>
            <TH>内容</TH>
            <TH className="w-[6rem]">状态</TH>
            <TH className="w-[6.5rem] text-right">操作</TH>
          </THead>
          <tbody>
            {items.map((message) => {
              const deleted = Boolean(message.deletedAt);
              return (
                <TR key={message.id}>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatDateTime(message.createdAt)}
                  </TD>
                  <TD>
                    <Badge tone={ROOM_TONES[message.roomType] ?? "muted"}>
                      {roomLabel(message.roomType)}
                    </Badge>
                  </TD>
                  <TD className="max-w-[9rem]">
                    <div className="flex items-center gap-2">
                      <TeamLogo
                        src={message.user?.avatarUrl}
                        name={message.user?.username ?? "?"}
                        size="xs"
                      />
                      <span className="truncate text-ink">{message.user?.username ?? "未知用户"}</span>
                    </div>
                  </TD>
                  <TD className="max-w-[28rem]">
                    <span
                      className={cn(
                        "block truncate text-[13px] leading-relaxed",
                        deleted ? "text-muted line-through" : "text-ink",
                      )}
                      title={message.body}
                    >
                      {message.body || "——"}
                    </span>
                  </TD>
                  <TD>
                    {deleted ? (
                      <Badge tone="muted" title={`删除于 ${formatDateTime(message.deletedAt)}`}>
                        已删除
                      </Badge>
                    ) : (
                      <Badge tone="success">可见</Badge>
                    )}
                  </TD>
                  <TD>
                    <div className="flex items-center justify-end">
                      <Button
                        variant="ghost"
                        size="icon"
                        className={cn("h-8 w-8", deleted ? "text-muted/50" : "text-ember hover:bg-ember/10")}
                        title={deleted ? "这条消息已经删除" : "删除这条消息"}
                        aria-label={`删除 ${message.user?.username ?? "该用户"} 的消息`}
                        disabled={deleted}
                        onClick={() => setDeleting(message)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
        <Meta>GET /api/admin/chat/messages · 软删除，删除人入审计</Meta>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!canPrev || messagesQuery.isFetching}
            onClick={() => setOffset(Math.max(0, offset - CHAT_LIMIT))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            上一页
          </Button>
          <Meta className="tabular-nums">
            第 {pageIndex} 页 / 共 {totalPages} 页 · 共 {total} 条
          </Meta>
          <Button
            variant="outline"
            size="sm"
            disabled={!canNext || messagesQuery.isFetching}
            onClick={() => setOffset(offset + CHAT_LIMIT)}
          >
            下一页
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <DeleteMessageDialog
        open={deleting !== null}
        message={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      />
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* 举报处置（二次确认）                                                         */
/* -------------------------------------------------------------------------- */

/**
 * 举报的三个动作要么对外不可逆（删消息 / 禁言），要么是对举报人的一个结案承诺（驳回），
 * 所以统一走「先勾已核对、按钮才可点」的同一条节奏 —— 和上面的删消息弹窗一致，
 * 运营手快连点时不会误伤下一条举报。
 */
function ReportActionDialog({
  report,
  action,
  onOpenChange,
}: {
  report: ChatReportRow | null;
  action: ReportAction | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = report !== null && action !== null;
  const meta = action ? REPORT_ACTION_META[action] : null;

  // 换举报或换动作都退回未勾选：上一次的确认不能顺延成下一次的默认同意。
  useEffect(() => {
    if (open) {
      setArmed(false);
      setError(null);
    }
  }, [open, report?.id, action]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; action: ReportAction }) =>
      api.post<unknown>(`/admin/chat/reports/${vars.id}/actions`, {
        action: vars.action,
        // 只有禁言要时长；驳回 / 删消息多带 minutes 会被后端当成多余参数。
        ...(vars.action === "mute_user" ? { minutes: MUTE_ACTION_MINUTES } : {}),
      }),
    onSuccess: (_data, vars) => {
      toast.success(
        vars.action === "dismiss"
          ? "举报已驳回"
          : vars.action === "delete_message"
            ? "被举报消息已删除"
            : `已禁言该用户 ${MUTE_ACTION_MINUTES} 分钟`,
      );
      // 举报状态变了；删消息改了消息表、禁言改了名单，三个缓存一起失效，
      // 否则切回其他 tab 还会看到「可见 / 未被禁言」的旧行。
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-reports"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-messages"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-mutes"] });
      onOpenChange(false);
    },
    onError: (err) => {
      const text = (err as Error).message || "处理失败";
      setError(text);
      toast.error(text);
    },
  });

  const pending = mutation.isPending;
  const reasonMeta = categoryMeta(report?.reason);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={meta?.title ?? "处理举报"}
      description={meta?.description}
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant={meta?.danger ? "danger" : "primary"}
            type="button"
            disabled={pending || !report || !action || !armed}
            onClick={() => {
              if (report && action) mutation.mutate({ id: report.id, action });
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Flag className="h-4 w-4" />}
            {pending ? "处理中" : meta?.confirm ?? "确认处理"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={reportAuthorAvatar(report)} name={reportAuthorName(report)} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {reportAuthorName(report)}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              被举报于 {report ? formatDateTime(report.createdAt) : "——"}
            </div>
          </div>
          <Badge tone={reasonMeta.tone} title={report?.reason ?? ""}>
            {reportReasonText(report)}
          </Badge>
        </div>

        <div className="border border-line/70 bg-panel-2/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">被举报内容</div>
          <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
            {reportBody(report) || "——（消息可能已被删除或找不到）"}
          </p>
        </div>

        {report?.note ? (
          <div className="border border-line/70 bg-void/30 px-3 py-2.5">
            <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
              举报人备注 · {reportReporterName(report)}
            </div>
            <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-muted">
              {report.note}
            </p>
          </div>
        ) : null}

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-void/30 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <input
            type="checkbox"
            checked={armed}
            onChange={(event) => setArmed(event.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[color:var(--accent)]"
          />
          <span>
            我已核对过原消息与举报理由：这个动作会写入审计流水，并在频道内立即生效。
          </span>
        </label>

        {error ? (
          <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Tab 2：举报                                                                 */
/* -------------------------------------------------------------------------- */

function ReportsTab() {
  const [status, setStatus] = useState<ReportStatus>("open");
  const [offset, setOffset] = useState(0);
  /** 正在处置的举报与动作：两个都非空才弹二次确认。 */
  const [pendingReport, setPendingReport] = useState<ChatReportRow | null>(null);
  const [pendingAction, setPendingAction] = useState<ReportAction | null>(null);

  // 状态一换就回第一页：否则旧 offset 叠新筛选多半是空结果。
  useEffect(() => {
    setOffset(0);
  }, [status]);

  const reportsQuery = useQuery({
    queryKey: qk.admin("chat-reports", `${status}|${offset}`),
    queryFn: () => {
      const params = new URLSearchParams({
        status,
        limit: String(REPORT_LIMIT),
        offset: String(offset),
      });
      return api.get<{ items: ChatReportRow[]; total: number }>(
        `/admin/chat/reports?${params.toString()}`,
      );
    },
    // 翻页时保留上一页数据，表格不闪骨架
    placeholderData: keepPreviousData,
  });

  const items = reportsQuery.data?.items ?? [];
  const total = reportsQuery.data?.total ?? items.length;
  const pageIndex = Math.floor(offset / REPORT_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / REPORT_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + REPORT_LIMIT < total;

  const openAction = (report: ChatReportRow, action: ReportAction) => {
    setPendingReport(report);
    setPendingAction(action);
  };

  const closeAction = () => {
    setPendingReport(null);
    setPendingAction(null);
  };

  return (
    <Panel>
      <PanelHead
        title="举报"
        icon={Flag}
        hint={`${total} 条 · ${REPORT_STATUS_OPTIONS.find((item) => item.value === status)?.label ?? ""}`}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void reportsQuery.refetch()}
            disabled={reportsQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", reportsQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        }
      />

      <Toolbar>
        <ToolbarField label="处理状态" className="min-w-[14rem]">
          <div
            className="flex items-center border border-line bg-void/40"
            role="group"
            aria-label="举报状态筛选"
          >
            {REPORT_STATUS_OPTIONS.map((option) => {
              const active = status === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatus(option.value)}
                  className={cn(
                    "h-9 border-l border-line px-3 font-mono text-[12px] uppercase tracking-[0.12em] transition-colors first:border-l-0",
                    active
                      ? "bg-ember/10 text-ember"
                      : "text-muted hover:bg-panel-2 hover:text-ink",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </ToolbarField>

        <Meta className="ml-auto">
          本页 <span className="text-ink">{items.length}</span> 条 · limit {REPORT_LIMIT}
        </Meta>
      </Toolbar>

      {/* 口径说明：举报只是线索，删消息 / 禁言才是处置，两者分开留痕 */}
      <div className="flex items-start gap-2 border-b border-line bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        <Flag className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
        <span>
          举报来自前台消息操作区的旗标按钮。驳回 = 判为不违规；删消息 = 软删除原消息；禁言 = 作者停言{" "}
          {MUTE_ACTION_MINUTES} 分钟。三个动作都会把举报置为已处理并写入审计。
        </span>
      </div>

      {reportsQuery.isError ? (
        <div className="p-2">
          <ErrorBlock
            title="举报列表加载失败"
            message={(reportsQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void reportsQuery.refetch()}
          />
        </div>
      ) : null}

      {reportsQuery.isLoading ? (
        <SkeletonRows rows={8} />
      ) : items.length === 0 ? (
        <div className="p-3">
          <EmptyBlock
            icon={Flag}
            title={
              status === "open" ? "没有待处理的举报" : "这个状态下没有举报记录"
            }
            hint={
              status === "open"
                ? "频道里暂时没人点旗标；有举报会出现在这里，处置后自动归档到「已处理 / 已驳回」。"
                : "切换到「待处理」看看还有没有没结案的举报。"
            }
          />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[1120px]">
          <THead>
            <TH className="w-[8.5rem]">时间</TH>
            <TH className="w-[8rem]">举报人</TH>
            <TH className="w-[8rem]">作者</TH>
            <TH className="w-[6.5rem]">理由</TH>
            <TH>片段</TH>
            <TH className="w-[6rem]">状态</TH>
            <TH className="w-[17rem] text-right">操作</TH>
          </THead>
          <tbody>
            {items.map((report) => {
              const statusMeta = reportStatusMeta(report.status);
              const reasonMeta = categoryMeta(report.reason);
              const isOpen = report.status === "open";
              const authorName = reportAuthorName(report);
              const reporterName = reportReporterName(report);
              const body = reportBody(report);
              return (
                <TR key={report.id}>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatDateTime(report.createdAt)}
                  </TD>
                  <TD className="max-w-[8rem]">
                    <div className="flex items-center gap-2">
                      <TeamLogo src={report.reporter?.avatarUrl} name={reporterName} size="xs" />
                      <span className="truncate text-ink">{reporterName}</span>
                    </div>
                  </TD>
                  <TD className="max-w-[8rem]">
                    <div className="flex items-center gap-2">
                      <TeamLogo src={reportAuthorAvatar(report)} name={authorName} size="xs" />
                      <span className="truncate text-ink">{authorName}</span>
                    </div>
                  </TD>
                  <TD>
                    <Badge tone={reasonMeta.tone} title={report.reason || "未分类"}>
                      {reportReasonText(report)}
                    </Badge>
                  </TD>
                  <TD className="max-w-[26rem]">
                    <span
                      className={cn(
                        "block truncate text-[13px] leading-relaxed",
                        report.messageDeleted ? "text-muted line-through" : "text-ink",
                      )}
                      title={body}
                    >
                      {body || "——"}
                    </span>
                    {report.messageDeleted || report.note ? (
                      <span className="mt-0.5 block truncate font-mono text-[11px] text-muted/80">
                        {report.messageDeleted ? "消息已删除" : ""}
                        {report.messageDeleted && report.note ? " · " : ""}
                        {report.note ? `备注：${report.note}` : ""}
                      </span>
                    ) : null}
                  </TD>
                  <TD>
                    <Badge
                      tone={statusMeta.tone}
                      title={report.handledAt ? `处理于 ${formatDateTime(report.handledAt)}` : undefined}
                    >
                      {statusMeta.label}
                    </Badge>
                  </TD>
                  <TD>
                    {isOpen ? (
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-muted hover:bg-white/5 hover:text-ink"
                          title="判为不违规，驳回这条举报"
                          onClick={() => openAction(report, "dismiss")}
                        >
                          <Check className="h-3.5 w-3.5" />
                          驳回
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-ember hover:bg-ember/10"
                          title="删除被举报的那条消息"
                          onClick={() => openAction(report, "delete_message")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删消息
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-flare hover:bg-flare/10"
                          title={`禁言作者 ${MUTE_ACTION_MINUTES} 分钟`}
                          onClick={() => openAction(report, "mute_user")}
                        >
                          <Ban className="h-3.5 w-3.5" />
                          禁言 {MUTE_ACTION_MINUTES} 分钟
                        </Button>
                      </div>
                    ) : (
                      <span className="block text-right font-mono text-[11px] uppercase tracking-[0.12em] text-muted/60">
                        {report.handledAt ? formatDateTime(report.handledAt) : "已归档"}
                      </span>
                    )}
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
        <Meta>GET /api/admin/chat/reports · 举报只说「有人觉得违规」，处置才动消息</Meta>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!canPrev || reportsQuery.isFetching}
            onClick={() => setOffset(Math.max(0, offset - REPORT_LIMIT))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            上一页
          </Button>
          <Meta className="tabular-nums">
            第 {pageIndex} 页 / 共 {totalPages} 页 · 共 {total} 条
          </Meta>
          <Button
            variant="outline"
            size="sm"
            disabled={!canNext || reportsQuery.isFetching}
            onClick={() => setOffset(offset + REPORT_LIMIT)}
          >
            下一页
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <ReportActionDialog
        report={pendingReport}
        action={pendingAction}
        onOpenChange={(open) => {
          if (!open) closeAction();
        }}
      />
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* Tab 3：禁言                                                                 */
/* -------------------------------------------------------------------------- */

function MutesTab() {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const [identifier, setIdentifier] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  // 剩余时长每 30 秒重算一次：够贴近实时，又不用为倒计时折腾渲染。
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const mutesQuery = useQuery({
    queryKey: qk.admin("chat-mutes"),
    queryFn: () => api.get<{ items: ChatMuteRow[] }>("/admin/chat/mutes"),
  });

  const unmuteMutation = useMutation({
    mutationFn: (userId: string) => api.del<void>(`/admin/chat/mutes/${userId}`),
    onSuccess: () => {
      toast.success("已解除禁言");
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-mutes"] });
    },
    onError: (error) => toast.error((error as Error).message || "解除失败"),
  });

  const muteMutation = useMutation({
    mutationFn: async (values: { idOrName: string; minutes: number; reason: string }) => {
      const userId = await resolveUserId(values.idOrName);
      return api.post<unknown>("/admin/chat/mutes", {
        userId,
        minutes: values.minutes,
        reason: values.reason,
      });
    },
    onSuccess: () => {
      toast.success("已加入禁言名单");
      setIdentifier("");
      setReason("");
      setMinutes("60");
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "chat-mutes"] });
    },
    onError: (error) => {
      const text = (error as Error).message || "禁言失败";
      setFormError(text);
      toast.error(text);
    },
  });

  const mutes = mutesQuery.data?.items ?? [];
  const activeCount = useMemo(
    () => mutes.filter((mute) => new Date(mute.expiresAt).getTime() > now).length,
    [mutes, now],
  );

  const pending = muteMutation.isPending;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = identifier.trim();
    const parsed = Number(minutes);
    if (!value) {
      setFormError("请填写用户 ID 或用户名");
      return;
    }
    if (!Number.isInteger(parsed) || parsed < MUTE_MIN || parsed > MUTE_MAX) {
      setFormError(`禁言分钟数需为 ${MUTE_MIN}–${MUTE_MAX} 的整数（最长 7 天）`);
      return;
    }
    if (reason.trim().length > 200) {
      setFormError("原因最多 200 个字符");
      return;
    }
    setFormError(null);
    muteMutation.mutate({ idOrName: value, minutes: parsed, reason: reason.trim() });
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel>
        <PanelHead
          title="禁言名单"
          icon={Ban}
          hint={`${mutes.length} 人 · 生效中 ${activeCount}`}
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void mutesQuery.refetch()}
              disabled={mutesQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", mutesQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          }
        />

        {mutesQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="禁言名单加载失败"
              message={(mutesQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void mutesQuery.refetch()}
            />
          </div>
        ) : null}

        {mutesQuery.isLoading ? (
          <SkeletonRows rows={6} />
        ) : mutes.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={UserX}
              title="当前没有人被禁言"
              hint="右侧表单可以把用户加进来，到期后自动失效，也可以随时手动解除。"
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[760px]">
            <THead>
              <TH className="w-[9rem]">用户</TH>
              <TH>原因</TH>
              <TH className="w-[9rem]">到期时间</TH>
              <TH className="w-[7rem]">剩余</TH>
              <TH className="w-[6rem] text-right">操作</TH>
            </THead>
            <tbody>
              {mutes.map((mute) => {
                const remaining = remainingLabel(mute.expiresAt, now);
                const expired = remaining === "已到期";
                return (
                  <TR key={mute.userId}>
                    <TD className="max-w-[9rem]">
                      <div className="flex items-center gap-2">
                        <TeamLogo
                          src={mute.user?.avatarUrl}
                          name={mute.user?.username ?? "?"}
                          size="xs"
                        />
                        <span className="truncate text-ink">{mute.user?.username ?? mute.userId}</span>
                      </div>
                    </TD>
                    <TD className="max-w-[20rem]">
                      <span
                        className="block truncate text-[13px] text-muted"
                        title={mute.reason || "未填写原因"}
                      >
                        {mute.reason || "未填写原因"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(mute.expiresAt)}
                    </TD>
                    <TD>
                      <span
                        className={cn(
                          "font-mono text-[12px] uppercase tracking-[0.14em]",
                          expired ? "text-muted" : "text-ember",
                        )}
                      >
                        {remaining}
                      </span>
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-muted hover:bg-white/5 hover:text-ink"
                          disabled={unmuteMutation.isPending && unmuteMutation.variables === mute.userId}
                          onClick={() => unmuteMutation.mutate(mute.userId)}
                        >
                          {unmuteMutation.isPending && unmuteMutation.variables === mute.userId ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eraser className="h-3.5 w-3.5" />
                          )}
                          解除
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/chat/mutes · 一人一条，续期覆盖</Meta>
          <Meta className="tabular-nums">生效中 {activeCount} / {mutes.length}</Meta>
        </div>
      </Panel>

      <Panel className="self-start">
        <PanelHead title="新增禁言" icon={Ban} hint="最长 7 天" />
        <form className="space-y-3.5 p-4" onSubmit={onSubmit} noValidate>
          <Field>
            <Label htmlFor="mute-identifier">
              用户 ID 或用户名 <span className="text-ember">*</span>
            </Label>
            <Input
              id="mute-identifier"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="填 UUID 直连，填用户名会自动查 id"
              autoComplete="off"
              className="h-9 text-[13px]"
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              用户名会先走用户检索换 id，重名时会要求改填 ID
            </p>
          </Field>

          <Field>
            <Label htmlFor="mute-minutes">
              分钟数 <span className="text-ember">*</span>
            </Label>
            <Input
              id="mute-minutes"
              type="number"
              min={MUTE_MIN}
              max={MUTE_MAX}
              step={1}
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
              className="h-9 font-mono text-[13px] tabular-nums"
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {MUTE_MIN}–{MUTE_MAX} 分钟 · 60 = 1 小时，1440 = 1 天
            </p>
          </Field>

          <Field>
            <Label htmlFor="mute-reason">原因</Label>
            <Input
              id="mute-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              placeholder="例如：频道内刷广告"
              className="h-9 text-[13px]"
            />
            <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {reason.length}/200 · 会显示给被禁言用户
            </p>
          </Field>

          <FieldError>{formError}</FieldError>

          <Button type="submit" size="sm" className="w-full" disabled={pending}>
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Ban className="h-3.5 w-3.5" />}
            {pending ? "提交中" : "加入禁言名单"}
          </Button>

          <p className="border border-line/70 bg-panel-2/40 px-3 py-2 text-[12px] leading-relaxed text-muted">
            禁言只挡发送，不禁看；解除或到期后立即恢复发言。重复提交同一用户会覆盖原到期时间与原因。
          </p>
        </form>
      </Panel>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Tab 4：拦截记录                                                             */
/* -------------------------------------------------------------------------- */

function EventsTab() {
  const eventsQuery = useQuery({
    queryKey: qk.admin("chat-moderation", String(EVENT_LIMIT)),
    queryFn: () =>
      api.get<{ items: ModerationEventRow[] }>(
        `/admin/chat/moderation-events?limit=${EVENT_LIMIT}`,
      ),
  });

  const events = eventsQuery.data?.items ?? [];

  // 分类计数放在抬头顺手给出，运营一眼看出最近哪类违规在冒头。
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const event of events) {
      const label = categoryMeta(event.category).label;
      map.set(label, (map.get(label) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [events]);

  return (
    <Panel>
      <PanelHead
        title="拦截记录"
        icon={ShieldAlert}
        hint={`最近 ${EVENT_LIMIT} 条`}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void eventsQuery.refetch()}
            disabled={eventsQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", eventsQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        }
      />

      {/* 口径说明：让复查的人先知道这里为什么只有片段，别以为是日志被截断了 */}
      <div className="flex items-start gap-2 border-b border-line bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
        <span>
          命中即拦截，原文不入库，只留片段。屏蔽词在玩家点发送的那一刻就判掉，违规正文不落库，这里只留能复盘「为什么拦」的片段。
        </span>
      </div>

      {counts.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-2">
          <Meta>分类命中</Meta>
          {counts.map(([label, count]) => (
            <Meta key={label} className="normal-case tracking-[0.08em]">
              <span className="text-ink">{label}</span> {count}
            </Meta>
          ))}
        </div>
      ) : null}

      {eventsQuery.isError ? (
        <div className="p-2">
          <ErrorBlock
            title="拦截记录加载失败"
            message={(eventsQuery.error as Error)?.message ?? "未知错误"}
            onRetry={() => void eventsQuery.refetch()}
          />
        </div>
      ) : null}

      {eventsQuery.isLoading ? (
        <SkeletonRows rows={7} />
      ) : events.length === 0 ? (
        <div className="p-3">
          <EmptyBlock
            icon={ShieldAlert}
            title="还没有拦截记录"
            hint="频道里暂时没人触碰屏蔽词；有命中的发言会在这里留一条片段。"
          />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[880px]">
          <THead>
            <TH className="w-[8.5rem]">时间</TH>
            <TH className="w-[7rem]">分类</TH>
            <TH className="w-[9rem]">用户</TH>
            <TH className="w-[8rem]">频道</TH>
            <TH>片段</TH>
          </THead>
          <tbody>
            {events.map((event) => {
              const meta = categoryMeta(event.category);
              return (
                <TR key={event.id}>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatDateTime(event.createdAt)}
                  </TD>
                  <TD>
                    <Badge tone={meta.tone} title={event.category || "未分类"}>
                      {meta.label}
                    </Badge>
                  </TD>
                  <TD className="max-w-[9rem]">
                    <div className="flex items-center gap-2">
                      <TeamLogo
                        src={event.user?.avatarUrl}
                        name={event.user?.username ?? "?"}
                        size="xs"
                      />
                      <span className="truncate text-ink">{event.user?.username ?? "未知用户"}</span>
                    </div>
                  </TD>
                  <TD>
                    <Badge tone={ROOM_TONES[event.roomType] ?? "muted"}>
                      {roomLabel(event.roomType)}
                    </Badge>
                  </TD>
                  <TD className="max-w-[30rem]">
                    <span
                      className="block truncate font-mono text-[12px] text-muted"
                      title={event.snippet}
                    >
                      {event.snippet || "——"}
                    </span>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
        <Meta>GET /api/admin/chat/moderation-events?limit={EVENT_LIMIT}</Meta>
        <Meta className="tabular-nums">共 {events.length} 条</Meta>
      </div>
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* Tab 5：词库（追加词 + 候选词）                                              */
/*   · 左侧是运营手工补进库的词，右侧是拦截记录里冒出来的高频候选词            */
/*   · 代码里的静态基线词表不在这个列表里：这里只增不减地往上叠                */
/* -------------------------------------------------------------------------- */

function WordsTab() {
  const queryClient = useQueryClient();
  const wordInputRef = useRef<HTMLInputElement | null>(null);
  const [word, setWord] = useState("");
  // 默认「广告」：后端对空分类也按 spam 落库（四类里误伤最小的一档），
  // 而运营最常见的补词就是刷屏引流，先给个能直接提交的默认值少点一次。
  const [category, setCategory] = useState<string>("spam");
  const [formError, setFormError] = useState<string | null>(null);

  const blocklistQuery = useQuery({
    queryKey: qk.admin("chat-blocklist"),
    queryFn: () => api.get<{ items: BlocklistRow[] }>("/admin/chat/blocklist"),
  });

  const suggestionsQuery = useQuery({
    queryKey: qk.admin("chat-word-suggestions", String(SUGGESTION_LIMIT)),
    queryFn: () =>
      api.get<{ items: WordSuggestionRow[] }>(
        `/admin/chat/word-suggestions?limit=${SUGGESTION_LIMIT}`,
      ),
  });

  /**
   * 加 / 删词之后候选词也要一起失效：
   * 候选词是按拦截记录聚合的，后端会把已经在词库里的词从候选里剔掉，
   * 只刷词库列表的话右侧会留着一个「点了就报重复」的旧词。
   */
  const invalidateWords = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "chat-blocklist"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "chat-word-suggestions"] });
  };

  const addMutation = useMutation({
    mutationFn: (vars: { word: string; category: string }) =>
      api.post<{ item: BlocklistRow }>("/admin/chat/blocklist", vars),
    onSuccess: (_data, vars) => {
      toast.success(`「${vars.word}」已加入词库`);
      // 成功后清空表单：连补几个词时不用手删上一次的内容（分类退回默认广告）
      setWord("");
      setCategory("spam");
      setFormError(null);
      invalidateWords();
    },
    onError: (error) => {
      const text = (error as Error).message || "加词失败";
      setFormError(text);
      toast.error(text);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/chat/blocklist/${id}`),
    onSuccess: () => {
      toast.success("已从词库移除");
      invalidateWords();
    },
    onError: (error) => toast.error((error as Error).message || "删除失败"),
  });

  const items = blocklistQuery.data?.items ?? [];
  const suggestions = suggestionsQuery.data?.items ?? [];
  const pending = addMutation.isPending;

  // 词库里的词在表里是唯一索引，重复提交只会拿到后端报错；先在候选词那边挡一道。
  const existingWords = useMemo(
    () => new Set(items.map((item) => item.word.toLowerCase())),
    [items],
  );

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = word.trim();
    const length = charLength(value);
    if (length < WORD_MIN) {
      setFormError(`词至少 ${WORD_MIN} 个字`);
      return;
    }
    if (length > WORD_MAX) {
      setFormError(`词最多 ${WORD_MAX} 个字`);
      return;
    }
    if (value.includes(",")) {
      // 拦截留档把命中词用逗号拼成一列（"刷屏,代练"），词里带逗号会被拆成两个假词，
      // 候选词榜单从此永远补不完；后端也会拒，这里提前说清楚原因。
      setFormError("词里不能有英文逗号（拦截留档按逗号分隔命中词）");
      return;
    }
    setFormError(null);
    addMutation.mutate({ word: value, category });
  };

  /** 候选词一键预填：只填表单不直接提交 —— 分类还得运营点头，词也可能要截短。 */
  const prefillFromSuggestion = (suggestion: WordSuggestionRow) => {
    setWord(suggestion.word);
    setCategory("spam");
    setFormError(null);
    wordInputRef.current?.focus();
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel>
        <PanelHead
          title="追加词库"
          icon={BookMarked}
          hint={`${items.length} 个词`}
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void blocklistQuery.refetch()}
              disabled={blocklistQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", blocklistQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          }
        />

        {/* 加词表单贴在列表上方：提交完立刻能在下面看到新行，不用来回滚 */}
        <form onSubmit={onSubmit} noValidate>
          <Toolbar>
            <ToolbarField
              label="追加词"
              htmlFor="blocklist-word"
              className="min-w-[12rem] flex-1 sm:max-w-xs"
            >
              <Input
                id="blocklist-word"
                ref={wordInputRef}
                value={word}
                onChange={(event) => setWord(event.target.value)}
                placeholder={`${WORD_MIN}–${WORD_MAX} 个字，例如 代练`}
                maxLength={WORD_MAX}
                autoComplete="off"
                aria-label="要加入词库的词"
                className="h-9 text-[13px]"
              />
            </ToolbarField>

            <ToolbarField label="分类" htmlFor="blocklist-category" className="w-40">
              <Select
                id="blocklist-category"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                className="h-9 text-[13px]"
              >
                {BLOCKLIST_CATEGORIES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </Select>
            </ToolbarField>

            <Button type="submit" size="sm" disabled={pending}>
              {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {pending ? "提交中" : "加入词库"}
            </Button>

            <Meta className="ml-auto tabular-nums">
              {charLength(word)}/{WORD_MAX}
            </Meta>
          </Toolbar>
        </form>

        {formError ? (
          <div className="border-b border-line px-4 py-2">
            <FieldError>{formError}</FieldError>
          </div>
        ) : null}

        {blocklistQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="词库加载失败"
              message={(blocklistQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void blocklistQuery.refetch()}
            />
          </div>
        ) : null}

        {blocklistQuery.isLoading ? (
          <SkeletonRows rows={7} />
        ) : items.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={BookMarked}
              title="词库还是空的"
              hint="用上面的表单补第一个词，或从右侧候选词里挑一个高频命中词加进来。代码里的基线词表不在这里显示。"
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[760px]">
            <THead>
              <TH>词</TH>
              <TH className="w-[7rem]">分类</TH>
              <TH className="w-[9rem]">添加人</TH>
              <TH className="w-[9rem]">时间</TH>
              <TH className="w-[5.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {items.map((item) => {
                const meta = categoryMeta(item.category);
                const removing = deleteMutation.isPending && deleteMutation.variables === item.id;
                return (
                  <TR key={item.id}>
                    <TD className="max-w-[18rem]">
                      <span
                        className="block truncate font-mono text-[13px] text-ink"
                        title={item.word}
                      >
                        {item.word}
                      </span>
                    </TD>
                    <TD>
                      <Badge tone={meta.tone} title={item.category || "未分类"}>
                        {meta.label}
                      </Badge>
                    </TD>
                    <TD className="max-w-[9rem]">
                      {/* 后端只回 uuid，显示前 8 位省地方，完整 id 放 title 里方便抄去用户页 */}
                      <span
                        className="block truncate font-mono text-[11px] uppercase tracking-[0.12em] text-muted"
                        title={item.createdBy || "系统"}
                      >
                        {item.createdBy ? item.createdBy.slice(0, 8) : "系统"}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(item.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-ember hover:bg-ember/10"
                          title={`把「${item.word}」从追加词库移除`}
                          aria-label={`删除屏蔽词 ${item.word}`}
                          disabled={removing}
                          onClick={() => deleteMutation.mutate(item.id)}
                        >
                          {removing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/chat/blocklist · 只叠加，不动代码基线词表</Meta>
          <Meta className="tabular-nums">共 {items.length} 个词</Meta>
        </div>
      </Panel>

      <Panel className="self-start">
        <PanelHead
          title="候选词"
          icon={Lightbulb}
          hint={`top ${SUGGESTION_LIMIT}`}
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void suggestionsQuery.refetch()}
              disabled={suggestionsQuery.isFetching}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", suggestionsQuery.isFetching && "animate-spin")}
              />
              刷新
            </Button>
          }
        />

        <div className="flex items-start gap-2 border-b border-line bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
          <span>
            候选词来自拦截记录里的高频命中词，按被拦次数排序。点「加入词库」只预填左侧表单（分类默认广告），确认分类后再提交。
          </span>
        </div>

        {suggestionsQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="候选词加载失败"
              message={(suggestionsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void suggestionsQuery.refetch()}
            />
          </div>
        ) : null}

        {suggestionsQuery.isLoading ? (
          <SkeletonRows rows={6} />
        ) : suggestions.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={Lightbulb}
              title="还没有候选词"
              hint="等频道里有人触词被拦之后，这里会按命中次数列出最该补进词库的词。"
            />
          </div>
        ) : (
          <ul className="divide-y divide-line/40">
            {suggestions.map((item) => {
              const already = existingWords.has(item.word.toLowerCase());
              return (
                <li
                  key={item.word}
                  className="flex items-center justify-between gap-2 px-4 py-2"
                >
                  <div className="min-w-0">
                    <span
                      className="block truncate font-mono text-[13px] text-ink"
                      title={item.word}
                    >
                      {item.word}
                    </span>
                    <Meta className="normal-case tracking-[0.08em]">命中 {item.count} 次</Meta>
                  </div>
                  <Button
                    size="sm"
                    variant={already ? "ghost" : "outline"}
                    className="h-8 shrink-0"
                    disabled={already}
                    title={already ? "这个词已经在追加词库里" : `把「${item.word}」预填到表单`}
                    onClick={() => prefillFromSuggestion(item)}
                  >
                    {already ? null : <Plus className="h-3.5 w-3.5" />}
                    {already ? "已在词库" : "加入词库"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/chat/word-suggestions?limit={SUGGESTION_LIMIT}</Meta>
          <Meta className="tabular-nums">{suggestions.length} 个候选</Meta>
        </div>
      </Panel>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面壳                                                                      */
/* -------------------------------------------------------------------------- */

type TabKey = "messages" | "reports" | "mutes" | "events" | "words";

const TABS: { key: TabKey; label: string; hint: string; icon: typeof MessagesSquare }[] = [
  { key: "messages", label: "消息", hint: "msg", icon: MessagesSquare },
  // 举报紧跟消息：运营看到待处理投诉的第一反应就是去消息里核原文
  { key: "reports", label: "举报", hint: "report", icon: Flag },
  { key: "mutes", label: "禁言", hint: "mute", icon: Ban },
  { key: "events", label: "拦截记录", hint: "block", icon: ShieldAlert },
  { key: "words", label: "词库", hint: "words", icon: BookMarked },
];

export default function Chat() {
  const [tab, setTab] = useState<TabKey>("messages");

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / chat"
        title="聊天治理"
        description="三个频道（世界 / 战队 / 赛事）的消息检索与删除、玩家举报处置、禁言名单维护、屏蔽词拦截复查与追加词库维护。删除、举报处置与禁言都会写入审计流水，可按操作人回查。"
        meta={
          <>
            <Meta>GET /api/admin/chat/*</Meta>
            <Meta>软删除 · 留删除人</Meta>
          </>
        }
      />

      {/* 分段 Tab：直角、无圆角，与 AdminKit 的按钮同一套语气 */}
      <div className="flex w-fit flex-wrap items-stretch border border-line bg-panel">
        {TABS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              aria-pressed={active}
              onClick={() => setTab(item.key)}
              className={cn(
                "relative flex items-center gap-2 px-4 py-2.5 font-display text-[13px] font-semibold uppercase tracking-[0.12em] transition-colors",
                active ? "bg-ember/[0.08] text-ink" : "text-muted hover:bg-panel-2 hover:text-ink",
              )}
            >
              {active ? <span className="absolute inset-x-0 top-0 h-[2px] bg-ember" /> : null}
              <Icon className={cn("h-4 w-4 shrink-0", active ? "text-ember" : "text-muted")} />
              {item.label}
              <span
                className={cn(
                  "font-mono text-[11px] uppercase tracking-[0.16em]",
                  active ? "text-ember/80" : "text-muted/50",
                )}
              >
                {item.hint}
              </span>
            </button>
          );
        })}
      </div>

      {tab === "messages" ? <MessagesTab /> : null}
      {tab === "reports" ? <ReportsTab /> : null}
      {tab === "mutes" ? <MutesTab /> : null}
      {tab === "events" ? <EventsTab /> : null}
      {tab === "words" ? <WordsTab /> : null}
    </div>
  );
}

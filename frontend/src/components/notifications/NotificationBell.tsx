import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, Inbox, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { api, qk } from "@/lib/api";
import { fromNow, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Notification, NotificationList } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const NOTIFICATION_LIMIT = 20;
const POLL_INTERVAL_MS = 60_000;

/** 通知类型的中文标签，后端 type 保持不变，只在这里翻译。 */
const TYPE_LABELS: Record<string, string> = {
  registration: "报名成功",
  registration_waitlist: "候补",
  registration_promoted: "候补转正",
  checkin_disqualified: "未签到判负", // 2026-12-15 取消签到后不再有新的，只给以前的通知用
  registration_disqualified: "取消资格",
  registration_withdrawn: "移出报名",
  team_invite: "战队邀请",
  mercenary_invite: "雇佣兵邀请",
  mercenary_contract: "雇佣兵",
  match_settled: "已结算",
  ep_settled: "赛事 EP",
  ep_adjusted: "EP 调整",
  shop_order: "商城订单",
  shop_restock: "补货通知",
};

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

/** 按通知类型给一个轻量标记色，只借 token，不写死颜色。 */
function typeAccent(type: string): string {
  switch (type) {
    case "registration_promoted":
      return "text-flare";
    case "checkin_disqualified":
      return "text-ember";
    case "match_settled":
    case "ep_settled":
    case "ep_adjusted":
    case "shop_order":
    case "shop_restock":
      return "text-ion";
    default:
      // 新类型故意不单列：默认就是 ember 强调色，和「未读」的红点同一套语义。
      return "text-ember";
  }
}

/**
 * 波 P36：SSE 事件流 hook。/api/me/stream 开着时红点与列表秒级更新，
 * 60s 轮询保留为兜底（SSE 断开 → EventSource 自动重连，间隙由轮询补洞；
 * 重连成功也不关轮询——成本已被后端 10s 未读数缓存挡住）。
 *
 * 三类事件：
 * - notification：整条通知落库推送（id/type/title/body/link）——直接
 *   unshift 进列表缓存 + 未读数 +1（本地推算，下一条通知的权威数会修正）。
 * - notification_count：开流/重连时后端补的权威未读数——直接覆盖。
 * - tournament（波 P37 全站事件总线）：报名赛事的状态变更扇出到队员——
 *   失效赛事列表/详情缓存 + 顶栏 toast（报名选手不在详情页也知道开赛了）。
 *   payload 形态有三种：详情视图 / {tournamentId,deleted} / 带 tournament
 *   嵌套的视图——统一按 id 兜底链取值。
 */
function useEventStream(enabled: boolean) {
  const queryClient = useQueryClient();
  const token = useAuthStore((state) => state.token);
  useEffect(() => {
    if (!enabled || !token) return;
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;

    // EventSource 没有 Authorization 头——token 走 ?token=（bearer() 波 P36
    // 起认 query token）。URL 进访问日志的风险评估见 middleware.go 注释。
    const source = new EventSource(`/api/me/stream?token=${encodeURIComponent(token)}`);
    const handleCount = (event: Event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as { unread?: number };
        if (typeof data.unread === "number") {
          queryClient.setQueryData<NotificationList | undefined>(qk.notifications(), (prev) =>
            prev ? { ...prev, unread: data.unread as number } : prev,
          );
        }
      } catch {
        // 坏帧忽略，轮询兜底。
      }
    };
    const handleNotification = (event: Event) => {
      try {
        const item = JSON.parse((event as MessageEvent<string>).data) as Notification;
        if (!item || !item.id) return;
        queryClient.setQueryData<NotificationList | undefined>(qk.notifications(), (prev) => {
          if (!prev) return prev;
          if (prev.items.some((n) => n.id === item.id)) return prev;
          return { ...prev, items: [item, ...prev.items].slice(0, NOTIFICATION_LIMIT), unread: prev.unread + 1 };
        });
      } catch {
        // 坏帧忽略。
      }
    };
    const handleTournament = (event: Event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as {
          id?: string;
          tournamentId?: string;
          status?: string;
          title?: string;
          deleted?: boolean;
          tournament?: { id?: string; status?: string; title?: string };
        };
        const tid = data.tournamentId ?? data.id ?? data.tournament?.id;
        const status = data.status ?? data.tournament?.status;
        const title = data.title ?? data.tournament?.title;
        if (tid) {
          // 列表键是 ["tournaments", status]——按前缀整体失效，不带精确键。
          void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
          void queryClient.invalidateQueries({ queryKey: ["tournament", tid] });
        }
        if (data.deleted) {
          toast.info(title ? `赛事「${title}」已删除` : "你报名的赛事已删除");
        } else if (status) {
          toast.info(`${title ? `「${title}」` : "赛事"}状态更新：${statusLabel(status)}`);
        }
      } catch {
        // 坏帧忽略，轮询兜底。
      }
    };
    source.addEventListener("notification_count", handleCount);
    source.addEventListener("notification", handleNotification);
    source.addEventListener("tournament", handleTournament);
    return () => {
      source.removeEventListener("notification_count", handleCount);
      source.removeEventListener("notification", handleNotification);
      source.removeEventListener("tournament", handleTournament);
      source.close();
    };
  }, [enabled, token, queryClient]);
}

/**
 * NotificationBell：顶栏铃铛 + 未读角标 + 下拉通知列表。
 * 波 P36：SSE 实时推送优先，60 秒轮询兜底；点击条目标记已读并跳到 link，
 * 底部可一键全部已读。
 */
export function NotificationBell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const signedIn = Boolean(token && user);

  useEventStream(signedIn);

  const listQuery = useQuery({
    queryKey: qk.notifications(),
    queryFn: () => api.get<NotificationList>(`/notifications?limit=${NOTIFICATION_LIMIT}`),
    enabled: signedIn,
    refetchInterval: signedIn ? POLL_INTERVAL_MS : false,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

  // 跨设备收到到账、发货或补货通知时，余额和订单随通知一起刷新。
  // items 也要 ?. ：回包缺 items（网关截断 / 缓存半成品）时别让整条路由炸掉。
  const latestShopNotice = listQuery.data?.items?.find((n) => n.type.startsWith("ep_") || n.type.startsWith("shop_"));
  const previousNotice = useRef<{ userId: string; id?: string } | null>(null);
  useEffect(() => {
    if (!user || !listQuery.data) return;
    const prior = previousNotice.current;
    previousNotice.current = { userId: user.id, id: latestShopNotice?.id };
    if (prior?.userId === user.id && latestShopNotice && latestShopNotice.id !== prior.id) {
      void queryClient.invalidateQueries({ queryKey: ["shop"] });
    }
  }, [user, listQuery.data, latestShopNotice, queryClient]);

  const readMutation = useMutation({
    mutationFn: (id: string) => api.post<void>(`/notifications/${id}/read`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.notifications() });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const readAllMutation = useMutation({
    mutationFn: () => api.post<void>("/notifications/read-all"),
    onSuccess: () => {
      toast.success("全部通知已标记为已读");
      void queryClient.invalidateQueries({ queryKey: qk.notifications() });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!signedIn) return null;

  const items = listQuery.data?.items ?? [];
  const unread = listQuery.data?.unread ?? 0;
  const total = listQuery.data?.total ?? 0;
  const badge = unread > 99 ? "99+" : String(unread);

  const openItem = (item: Notification) => {
    if (!item.isRead) readMutation.mutate(item.id);
    setOpen(false);
    if (item.link) navigate(item.link);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={unread > 0 ? `通知中心（${unread} 条未读）` : "通知中心"}
        aria-expanded={open}
        className="relative flex h-9 w-9 items-center justify-center border border-line/80 bg-panel/60 text-muted transition-colors hover:border-ember/50 hover:text-ink"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center bg-ember px-1 font-mono text-[11px] leading-none tabular-nums text-[color:var(--on-accent)]">
            {badge}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="fixed inset-x-3 top-[4.25rem] z-50 border border-line bg-panel shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-[22rem]">
          <div className="flex items-center justify-between border-b border-line/70 px-4 py-3">
            <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
              通知中心
            </span>
            <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
              {/* 波 P27：total 到手后把「就这些」和「后面还有」分开说——
                  列表只拉最近 20 条，历史更深的别让用户以为丢了。 */}
              {unread > 0 ? `${badge} 条未读` : "全部已读"}
              {total > items.length ? ` · 最近 ${items.length}/${total}` : ""}
            </span>
          </div>

          {listQuery.isError ? (
            <div className="px-4 py-6 text-center">
              <p className="break-words font-mono text-[12px] leading-relaxed text-muted">
                通知加载失败：{(listQuery.error as Error)?.message ?? "未知错误"}
              </p>
              <button
                type="button"
                onClick={() => void listQuery.refetch()}
                className="mt-3 inline-flex items-center gap-1.5 border border-line px-2.5 py-1 font-mono text-[13px] uppercase tracking-[0.16em] text-muted transition-colors hover:border-ember/50 hover:text-ink"
              >
                <RefreshCw className={cn("h-3 w-3", listQuery.isFetching && "animate-spin")} />
                重试
              </button>
            </div>
          ) : listQuery.isLoading ? (
            <div className="space-y-1.5 p-3">
              {Array.from({ length: 3 }).map((_, index) => (
                <div key={index} className="h-14 w-full animate-pulse bg-line/50" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <Inbox className="mx-auto h-5 w-5 text-muted/70" />
              <p className="mt-2 font-display text-sm tracking-wide text-ink">暂无通知</p>
              <p className="mt-1 text-xs text-muted">报名、递补、判负与单局结算都会推到这里。</p>
            </div>
          ) : (
            <ul className="max-h-[22rem] divide-y divide-line/50 overflow-y-auto">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    className={cn(
                      "flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-panel-2/70",
                      item.isRead && "opacity-70",
                    )}
                  >
                    <span className="flex items-start gap-2">
                      <span
                        className={cn(
                          "mt-1.5 h-1.5 w-1.5 shrink-0",
                          item.isRead ? "bg-line" : "bg-ember",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate font-display text-[13px] font-semibold tracking-[0.02em]",
                            item.isRead ? "text-muted" : "text-ink",
                          )}
                        >
                          {item.title}
                        </span>
                        {item.body ? (
                          <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
                            {item.body}
                          </span>
                        ) : null}
                        <span className="mt-1 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                          <span className={typeAccent(item.type)}>{typeLabel(item.type)}</span>
                          <span className="text-line">/</span>
                          <span>{fromNow(item.createdAt)}</span>
                          {item.link ? (
                            <>
                              <span className="text-line">/</span>
                              <span className="truncate normal-case text-muted/80" title={item.link}>
                                {item.link.startsWith("/tournaments/") ? "前往赛事页 →" : item.link}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="border-t border-line/70 px-4 py-2.5">
            <button
              type="button"
              onClick={() => readAllMutation.mutate()}
              disabled={unread === 0 || readAllMutation.isPending}
              className="flex w-full items-center justify-center gap-1.5 font-mono text-[13px] uppercase tracking-[0.18em] text-muted transition-colors hover:text-ember disabled:cursor-not-allowed disabled:opacity-40"
            >
              <CheckCheck className={cn("h-3.5 w-3.5", readAllMutation.isPending && "animate-pulse")} />
              {readAllMutation.isPending ? "处理中…" : "全部已读"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

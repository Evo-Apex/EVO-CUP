import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useShopMutation } from "./write";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import type { Catalog, EPWallet, ShopMe, ShopOrder, ShopProduct } from "./types";

export const demoShop =
  import.meta.env.DEV &&
  import.meta.env.VITE_SHOP_PREVIEW === "true" &&
  ["127.0.0.1", "localhost"].includes(window.location.hostname);
export const ep = (points: number) => points.toLocaleString("zh-CN");
export const dateOf = (time: string, year = false) =>
  new Date(time).toLocaleString("zh-CN", {
    ...(year ? { year: "numeric" } : {}),
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
export const statusText = {
  queued: "预约排队中",
  ready: "待确认兑换",
  pending: "待发货",
  shipped: "已发货",
  completed: "已完成",
  cancelled: "已取消",
  expired: "预约已过期",
} satisfies Record<ShopOrder["status"], string>;
export const shortName = (p: ShopProduct) => [p.name, p.subtitle].filter(Boolean).join(" ");
export const canQueue = (p: ShopProduct) =>
  p.stock === 0 &&
  p.reservable &&
  !!p.nextReleaseAt &&
  p.queueSize < p.planned &&
  (!p.maxQueue || p.queueSize < p.maxQueue);
export const awaiting = (order: ShopOrder) => order.status === "queued" || order.status === "ready";
export const missed = (order: ShopOrder) =>
  order.status === "ready" && !!order.expiresAt && Date.parse(order.expiresAt) <= Date.now();

// 只在临近的截止时刻重新绘制。最终是否过期始终由服务端判定。
export function useDeadline(end?: string | null) {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!end) return;
    let timer: number;
    const wake = () => {
      const remaining = Date.parse(end) - Date.now();
      if (remaining > 0) timer = window.setTimeout(wake, Math.min(remaining, 2147483000));
      else redraw((n) => n + 1);
    };
    wake();
    return () => window.clearTimeout(timer);
  }, [end]);
}

// 旧浏览器和本机 HTTP 调试也能生成符合 UUID v4 格式的请求号。
export function shopRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join(
    "",
  );
}

type Balance = Pick<EPWallet, "userId" | "available" | "frozen" | "canManageEP">;
export function useBalance() {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ["shop", "balance", userId],
    queryFn: () => api.get<Balance>("/me/ep/balance"),
    enabled: !!userId,
    staleTime: 15000,
    refetchInterval: 60000,
    retry: false,
  });
}

export function useWallet(offset = 0) {
  const user = useAuthStore((s) => s.user);
  return useQuery({
    queryKey: ["shop", "ep", user?.id, offset],
    queryFn: () => api.get<EPWallet>("/me/ep?limit=20&offset=" + offset),
    enabled: !!user,
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useStorefront() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  const navigate = useNavigate();
  const login = () => navigate("/login", { state: { from: location.pathname + location.search + location.hash } });
  const query = useQueryClient();
  const catalog = useQuery({
    queryKey: ["shop", "catalog"],
    queryFn: () => api.get<Catalog>("/shop"),
    staleTime: 10_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const wallet = useBalance();
  const me = useQuery({
    queryKey: ["shop", "me", user?.id],
    queryFn: () => api.get<ShopMe>("/shop/me"),
    enabled: !!user,
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  });
  const refresh = useCallback(() => query.invalidateQueries({ queryKey: ["shop"] }), [query]);
  const wishes = me.data?.wishlist ?? [];
  const orders = me.data?.orders ?? [];
  const expiry = orders
    .filter((o) => o.status === "ready" && !missed(o) && o.expiresAt)
    .sort((a, b) => Date.parse(a.expiresAt!) - Date.parse(b.expiresAt!))[0]?.expiresAt;
  useDeadline(expiry);
  const wish = useShopMutation({
    mutationFn: ({ id, wished }: { id: string; wished: boolean }) =>
      api.put("/shop/wishlist/" + encodeURIComponent(id), { wished }),
    onSuccess: async (_, { wished }) => {
      if (user?.id !== useAuthStore.getState().user?.id) return;
      await refresh();
      toast.success(wished ? "已加入心愿单" : "已移出心愿单");
    },
    onError: (e) => toast.error(e.message),
  });
  const toggle = (id: string) => {
    if (!user) return login();
    if (!me.data) return toast.error("还未获取心愿单，请稍后重试");
    if (!wish.isPending) wish.mutate({ id, wished: !wishes.includes(id) });
  };
  return {
    user,
    login,
    catalog,
    wallet,
    me,
    orders,
    wishes,
    toggle,
    refresh,
    wishing: wish.isPending,
    brands: catalog.data?.brands ?? [],
    products: catalog.data?.products ?? [],
    campaigns: catalog.data?.campaigns ?? [],
  };
}
export type Storefront = ReturnType<typeof useStorefront>;

import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

/**
 * 全局赛事选择（波 P19 联动锚点）：
 *
 * 波 P18 把赛事选择器做进了赛事战队管理页，但赛事管理、落点、成绩各自为政——
 * 管理员在几个页面选同一场赛事。这里把「选中哪场赛事」抽成模块级存储 +
 * localStorage 持久化，任何后台页用 useSelectedTournament() 读写同一个选择；
 * useTournamentOptions() 供选项列表（/admin/tournaments 一次拉全）。
 */

export interface TourOption {
  id: string;
  title: string;
  brand?: string;
  status: string;
  startsAt: string;
  /** 官方自办 / 社区申请。 */
  kind: string;
  entryMode?: string;
  rosterPublished?: boolean;
  captainQqGroup?: string;
  reviewRequired?: boolean;
}

/** 进行中的状态集合：其余（finished/cancelled）算已结束。 */
const ACTIVE_STATUSES = new Set(["draft", "registering", "checkin", "ongoing"]);
export const isFinished = (status: string) => !ACTIVE_STATUSES.has(status);
export const supportsPostReview = (event: Pick<TourOption, "status" | "kind" | "brand">) =>
  event.status === "finished" && event.kind === "official" && event.brand === "evo-cup";
export const postReviewUrl = (event?: string) =>
  `/admin/tournaments/teams?tab=post-review${event ? "&event=" + encodeURIComponent(event) : ""}`;

const STORAGE_KEY = "apexnexus:admin-tournament-selection";

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

let currentSelection = readStored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return currentSelection;
}

export function setSelectedTournament(id: string) {
  currentSelection = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // 隐私模式写不进去就只活在内存里，不影响使用。
  }
  listeners.forEach((listener) => listener());
}

/** [selectedId, setSelected]——跨页面共享、刷新不丢。 */
export function useSelectedTournament() {
  const selected = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return [selected, setSelectedTournament] as const;
}

/** 赛事选项列表：/admin/tournaments 一次拉全，映射成 TourOption。 */
export function useTournamentOptions() {
  const query = useQuery({
    queryKey: ["admin", "tournaments", "options"],
    queryFn: () => api.get<{ items?: TourOption[] } | TourOption[]>("/admin/tournaments"),
  });
  const payload = query.data;
  const raw = Array.isArray(payload) ? payload : (payload?.items ?? []);
  const items: TourOption[] = raw.map((item) => ({
    id: item.id,
    title: item.title,
    brand: item.brand,
    status: item.status,
    startsAt: item.startsAt ?? "",
    kind: item.kind ?? "official",
    entryMode: item.entryMode ?? "teams",
    rosterPublished: item.rosterPublished,
    captainQqGroup: item.captainQqGroup,
    reviewRequired: item.reviewRequired,
  }));
  return { items, loading: query.isLoading };
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { ApiError, api } from "@/lib/api";
import type { DropBoard, DropMode } from "@/lib/types";

import { normalizeDropMode } from "./modes";

const MODE_STORAGE_KEY = "apexnexus.dropMode";

/** 选点板轮询间隔：别人提交后这里最迟 8s 跟上。 */
const REFETCH_MS = 8000;

function readStoredMode(): DropMode {
  if (typeof window === "undefined") return "random";
  try {
    return normalizeDropMode(window.localStorage.getItem(MODE_STORAGE_KEY));
  } catch {
    return "random";
  }
}

/**
 * 跳点板数据 + 模式切换。
 *
 * 模式的「真相」在服务端（Tournament.DropMode）：组织者在后台或工作台设好之后，
 * 观众打开页面看到的顺位就应该按那个模式生成。所以：
 * - 首次请求**不带** mode，先拿到服务端的权威值；
 * - 只有用户在这次会话里主动点了模式按钮，才把 mode 作为参数发出去
 *   （后端也只在「还没有任何选点」时采纳它并落库重排）。
 *
 * 这样避免了「localStorage 里上次看别的赛事时的 random 把主办方配置洗掉」。
 * 板子只在 picking 阶段轮询：全部选完后没有新的写入，继续轮询纯属浪费。
 */
export function useDropBoard(idOrSlug: string | undefined) {
  const queryClient = useQueryClient();
  // explicitMode = 用户本次会话主动切换的模式；null 表示「跟随服务端」。
  const [explicitMode, setExplicitMode] = useState<DropMode | null>(null);

  const setMode = useCallback((next: DropMode) => {
    setExplicitMode(next);
    try {
      // 只作为下次打开页面的排序偏好记忆，不会自动写回后端。
      window.localStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      // 隐私模式下 localStorage 可能抛错，模式就退回「仅本次会话生效」。
    }
  }, []);

  // 键里带 explicitMode：它是请求参数的一部分，缓存必须跟着参数分桶。
  // Organizer 页用 ["drop-board"] 前缀失效，能一次覆盖全部模式视角。
  const boardKey = ["drop-board", idOrSlug ?? "", explicitMode ?? "server"] as const;

  const boardQuery = useQuery({
    queryKey: boardKey,
    queryFn: () => api.dropBoard(idOrSlug as string, explicitMode ?? undefined),
    enabled: Boolean(idOrSlug),
    // 切模式会换 key；只有同一场赛事的上一份数据才能垫底，
    // 否则从别的赛事点进来会先闪一下旧板子（队伍/地图都是错的）。
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === (idOrSlug ?? "") ? previous : undefined,
    // 全部选完就没有新的写入，停止轮询。
    refetchInterval: (query) =>
      query.state.data?.phase === "complete" ? false : REFETCH_MS,
  });

  // 列表排序用的模式：用户主动切过就用他的选择，否则用服务端落库值，
  // 服务端还没回来时退到本地记忆（只影响列表排序，不影响提交资格）。
  const mode: DropMode =
    explicitMode ?? (boardQuery.data?.mode ? normalizeDropMode(boardQuery.data.mode) : readStoredMode());

  // 已选队数：poi 非空即视为该队已锁定。展示口径统一从这里取，
  // 避免页面各处各算一套（旧代码用 taken.size 冒充「剩余点位」）。
  const pickedCount =
    boardQuery.data?.teams.filter((team) => team.poi.trim().length > 0).length ?? 0;
  // 后端只会在一个点都没选时采纳 mode；已有选点时切模式只是本地排序视角。
  const modeLocked = boardQuery.data?.phase === "picking" && pickedCount > 0;

  const pickMutation = useMutation({
    mutationFn: (poi: string) => api.pickDropPOI(idOrSlug as string, poi),
    onSuccess: (board, poi) => {
      // 后端已经把新板子返回了，直接写回缓存，省掉一次轮询。
      queryClient.setQueryData<DropBoard>(boardKey, board);
      void queryClient.invalidateQueries({ queryKey: ["drop-board", idOrSlug ?? ""] });
      toast.success(`已锁定跳点：${poi}`);
    },
    onError: (error) => {
      const conflict = error instanceof ApiError && error.status === 409;
      toast.error(conflict ? error.message : (error as Error).message || "选点失败，请重试");
      // 409 = 被抢先，刷新一次拿到最新占位再让队长重选。
      void boardQuery.refetch();
    },
  });

  // 多标签页开着同一块板子时，和别处的选择对齐。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== MODE_STORAGE_KEY) return;
      setExplicitMode(normalizeDropMode(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return { boardQuery, pickMutation, mode, setMode, pickedCount, modeLocked };
}

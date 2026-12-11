import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ApiError, api } from "@/lib/api";
import type { DropBoard, DropMode } from "@/lib/types";

import { normalizeDropMode } from "./modes";

/** 选点板轮询间隔：别人提交后这里最迟 8s 跟上。 */
const REFETCH_MS = 8000;

/**
 * 跳点板数据（模式只读）。
 *
 * 模式不再由前端决定，也不再有「本次会话切换」这条路径：
 * 跳点模式是主办方在创建 / 编辑赛事时写进赛事配置的赛制参数，
 * 前端只负责把服务端落库值读出来做列表排序视角与文案展示。
 * 因此这里：
 * - 请求永远不带 mode 参数（避免任何一次访问把主办方的配置改掉）；
 * - 不暴露 setMode / modeLocked（页面已经没有可点的模式控件）。
 *
 * 真正能提交点位的仍然只有后端 DropBoard.canPick 为 true 的那支队伍，
 * 前端排序怎么变都不会让谁多出一次选点机会。
 */
export function useDropBoard(idOrSlug: string | undefined) {
  const queryClient = useQueryClient();
  // 键与 qk.dropBoard 同构：后台「清空选点」后用 ["drop-board"] 前缀失效能刷到这块板子。
  const boardKey = ["drop-board", idOrSlug ?? ""] as const;

  const boardQuery = useQuery({
    queryKey: boardKey,
    queryFn: () => api.dropBoard(idOrSlug as string),
    enabled: Boolean(idOrSlug),
    // 全部选完就没有新的写入，停止轮询。
    refetchInterval: (query) =>
      query.state.data?.phase === "complete" ? false : REFETCH_MS,
  });

  // 服务端还没回来时退到 random：列表按 order 原样排列，不会闪出一份假的重排结果。
  const mode: DropMode = boardQuery.data?.mode
    ? normalizeDropMode(boardQuery.data.mode)
    : "random";

  // 已选队数：poi 非空即视为该队已锁定。展示口径统一从这里取，
  // 避免页面各处各算一套（旧代码用 taken.size 冒充「剩余点位」）。
  const pickedCount =
    boardQuery.data?.teams.filter((team) => team.poi.trim().length > 0).length ?? 0;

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

  return { boardQuery, pickMutation, mode, pickedCount };
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { api, qk } from "@/lib/api";
import type { DropBoard, TournamentDetailResponse } from "@/lib/types";

/**
 * 跳点作战板的数据层。
 * - GET /api/tournaments/:id/drop-board → DropBoard（轮询刷新，别人选完点能自动看到）
 * - POST /api/tournaments/:id/drop-pick { poi } → 提交本队跳点
 * 赛事详情只用来补赛事名与「我的队伍」（board.myTeamId 为空时兜底）。
 */
export function useDropBoard(tournamentId: string) {
  const queryClient = useQueryClient();
  const enabled = tournamentId.length > 0;

  const boardQuery = useQuery({
    queryKey: qk.dropBoard(tournamentId),
    queryFn: () => api.get<DropBoard>(`/tournaments/${tournamentId}/drop-board`),
    enabled,
    staleTime: 5_000,
    retry: 1,
    // 顺位会随着别的队伍选点推进，拿到数据后每 20s 轻量轮询一次。
    refetchInterval: (query) => (query.state.data ? 20_000 : false),
  });

  const tournamentQuery = useQuery({
    queryKey: qk.tournament(tournamentId),
    queryFn: () => api.get<TournamentDetailResponse>(`/tournaments/${tournamentId}`),
    enabled,
    staleTime: 60_000,
    retry: 1,
  });

  const pickMutation = useMutation({
    mutationFn: (poi: string) =>
      api.post<DropBoard | undefined>(`/tournaments/${tournamentId}/drop-pick`, { poi }),
    onSuccess: (data) => {
      if (data) {
        queryClient.setQueryData(qk.dropBoard(tournamentId), data);
      }
      toast.success("跳点已提交，等待其他队伍完成选点");
      void queryClient.invalidateQueries({ queryKey: qk.dropBoard(tournamentId) });
    },
    onError: (error: Error) => {
      toast.error(error.message);
      // 失败多半是点位刚被别人选走 / 顺位已推进，重新拉一次让界面回到真实状态。
      void queryClient.invalidateQueries({ queryKey: qk.dropBoard(tournamentId) });
    },
  });

  const refresh = () => {
    void boardQuery.refetch();
    void tournamentQuery.refetch();
  };

  return {
    boardQuery,
    tournamentQuery,
    pickMutation,
    refresh,
    isRefreshing: boardQuery.isFetching || tournamentQuery.isFetching,
  };
}

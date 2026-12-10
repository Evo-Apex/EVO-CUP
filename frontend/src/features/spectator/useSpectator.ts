import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { api, qk } from "@/lib/api";
import type { SpectatorApplyResult, SpectatorView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

/**
 * 观战通道的数据层：一个查询（状态 + 人数 + 房间码）两个动作（申请 / 撤回）。
 * 查询只在登录后启用；已通过审核的用户每 30 秒轻量轮询，房主临时补的房间码也能自动出现。
 */
export function useSpectator(tournamentId: string) {
  const token = useAuthStore((state) => state.token);
  const queryClient = useQueryClient();
  const enabled = Boolean(token) && tournamentId.length > 0;

  const stateQuery = useQuery({
    queryKey: qk.spectator(tournamentId),
    queryFn: () => api.get<SpectatorView>(`/tournaments/${tournamentId}/spectate`),
    enabled,
    staleTime: 15_000,
    refetchInterval: (query) =>
      query.state.data?.status === "approved" && !query.state.data.roomCode ? 30_000 : false,
  });

  const applyMutation = useMutation({
    mutationFn: () => api.post<SpectatorApplyResult>(`/tournaments/${tournamentId}/spectate`),
    onSuccess: (result) => {
      toast.success("观战申请已通过");
      // 乐观写入人数与状态，随后再以服务端为准刷新。
      queryClient.setQueryData<SpectatorView>(qk.spectator(tournamentId), (prev) => ({
        status: result.status,
        spectatorCount: result.spectatorCount,
        roomCodeUnlocked: prev?.roomCodeUnlocked ?? false,
        roomCode: prev?.roomCode ?? "",
        roomCodeMessage: prev?.roomCodeMessage ?? "",
      }));
      void queryClient.invalidateQueries({ queryKey: qk.spectator(tournamentId) });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const withdrawMutation = useMutation({
    mutationFn: () => api.del<void>(`/tournaments/${tournamentId}/spectate`),
    onSuccess: () => {
      toast.success("已撤回观战申请");
      void queryClient.invalidateQueries({ queryKey: qk.spectator(tournamentId) });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return {
    token,
    state: stateQuery.data ?? null,
    isLoading: stateQuery.isLoading,
    isFetching: stateQuery.isFetching,
    isError: stateQuery.isError,
    error: stateQuery.error as Error | null,
    refetch: stateQuery.refetch,
    apply: applyMutation,
    withdraw: withdrawMutation,
  };
}

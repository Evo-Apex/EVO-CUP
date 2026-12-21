import { useQuery } from "@tanstack/react-query";
import { Copy, MessageCircle } from "lucide-react";

import { copyText } from "@/features/tools/clipboard";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

/** 同一屏的卡片共用一次身份查询，群号不放入公开赛事缓存。 */
export function CaptainQqGroup({ tournamentId }: { tournamentId: string }) {
  const userId = useAuthStore((state) => state.token && state.user?.id);
  const groups = useQuery({
    queryKey: ["tournaments", "captain-qq-groups", userId],
    queryFn: () => api.get<{ groups: Record<string, string> }>("/me/captain-qq-groups"),
    enabled: !!userId,
    staleTime: 15_000,
    // 列表页没有逐场 SSE，停留在赛事卡片时也要跟进公布、撤回和递补。
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    gcTime: 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const number = groups.data?.groups[tournamentId];
  if (!userId || !number || groups.isError) return null;

  return (
    <button
      type="button"
      className="relative z-10 flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 border border-ion/30 bg-ion/[0.07] px-3 py-2 text-left text-sm text-ion transition-colors hover:border-ion/70 hover:bg-ion/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ion"
      aria-label={`复制队长 QQ 群号 ${number}`}
      onClick={() => void copyText(number, "已复制队长 QQ 群号")}
    >
      <MessageCircle size={16} aria-hidden />
      <span className="font-medium">队长 QQ 群</span>
      <strong className="select-text font-mono tracking-wider text-ink">{number}</strong>
      <span className="ml-auto inline-flex items-center gap-1 text-xs"><Copy size={14} aria-hidden />复制</span>
    </button>
  );
}

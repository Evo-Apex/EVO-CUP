import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Filter, Radio, RefreshCw, Trophy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { TournamentCard } from "@/components/TournamentCard";
import { EmptyState, PageHeader, SectionTitle } from "@/components/hud";
import { api, qk } from "@/lib/api";
import { TOURNAMENT_STATUS_LABELS, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TournamentView } from "@/lib/types";

const FILTERS = [
  { key: "", label: "全部" },
  { key: "registering", label: "报名中" },
  { key: "checkin", label: "签到中" },
  { key: "ongoing", label: "进行中" },
  { key: "finished", label: "已结束" },
];

export default function Tournaments() {
  const [status, setStatus] = useState("");

  const { data, isLoading, isFetching, refetch, error } = useQuery({
    queryKey: qk.tournaments(status),
    queryFn: () => api.get<{ items: TournamentView[] }>(`/tournaments${status ? `?status=${status}` : ""}`),
  });

  const items = data?.items ?? [];
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of items) {
      map[item.status] = (map[item.status] ?? 0) + 1;
    }
    return map;
  }, [items]);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="TOURNAMENT BOARD / 赛事矩阵"
        title="赛事"
        description="20 队名额、候补队列、赛前签到与 ALGS 计分全部自动化。选一场，带上你的三人小队。"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void refetch()} disabled={isFetching}>
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              刷新
            </Button>
            <Button size="sm" onClick={() => (window.location.href = "/teams")}>
              组建小队
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap gap-1 border border-line/80 bg-black/30 p-1">
          {FILTERS.map((filter) => (
            <button
              key={filter.key}
              type="button"
              onClick={() => setStatus(filter.key)}
              className={cn(
                "px-3 py-1.5 font-display text-xs font-semibold uppercase tracking-[0.16em] transition-colors",
                status === filter.key ? "bg-ember text-white" : "text-muted hover:bg-white/5 hover:text-ink",
              )}
            >
              {filter.label}
              {filter.key && counts[filter.key] ? (
                <span className="ml-1.5 font-mono text-[10px] opacity-70">{counts[filter.key]}</span>
              ) : null}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
          <Filter className="h-3 w-3" />
          {status ? TOURNAMENT_STATUS_LABELS[status] ?? statusLabel(status) : "全部赛事"} · {items.length} 场
        </div>
      </div>

      {isLoading ? (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="border border-line/80 bg-panel/60">
              <Skeleton className="h-40 w-full" />
              <div className="space-y-3 p-5">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-1.5 w-full" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <EmptyState
          title="赛事雷达离线"
          description={(error as Error).message}
          icon={<Radio className="h-8 w-8" />}
          action={
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              重试
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="暂无此状态的赛事"
          description="换一个筛选条件，或去自由人大厅找队友，下一场开赛时别缺席。"
          icon={<Trophy className="h-8 w-8" />}
        />
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {items.map((tournament) => (
            <TournamentCard key={tournament.id} tournament={tournament} />
          ))}
        </div>
      )}

      <SectionTitle index="// NOTE" title="赛制说明" hint="不同赛制决定冠军如何产生" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="border border-line/80 bg-panel/60 p-5">
          <div className="font-display text-lg text-white">常规积分制</div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            固定局数内累计排名分与击杀分，总分最高者夺冠。同分依次比较单局最高分、单局最高击杀、最近一局排名。
          </p>
        </div>
        <div className="border border-line/80 bg-panel/60 p-5">
          <div className="font-display text-lg text-flare">ALGS 赛点制</div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            达到赛点门槛后获得"MATCH POINT"资格，再吃下一局鸡即夺冠；比赛在冠军产生的那一刻冻结。
          </p>
        </div>
      </div>
    </div>
  );
}

import { RefreshCw, Target } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { APEX_MAPS } from "@/lib/maps";
import { cn } from "@/lib/utils";
import { phaseLabel } from "@/features/drop/model";

function Metric({
  label,
  value,
  suffix,
  accent,
}: {
  label: string;
  value: string | number;
  suffix?: string;
  accent?: "ember" | "ion" | "muted";
}) {
  const tone =
    accent === "ember" ? "text-ember" : accent === "ion" ? "text-ion" : "text-ink";
  return (
    <div className="border-l border-line/80 pl-2.5">
      <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">{label}</div>
      <div className={cn("mt-0.5 font-display text-lg font-bold leading-none tabular-nums", tone)}>
        {value}
        {suffix ? <span className="ml-0.5 text-[10px] font-medium text-muted">{suffix}</span> : null}
      </div>
    </div>
  );
}

/**
 * 作战板工具条：地图归属（后端固定 map 时只做展示）、刷新、
 * 剩余可选点计数与当前阶段提示。
 */
export function DropToolbar({
  mapId,
  mapKnown,
  phase,
  currentOrder,
  currentTeamLabel,
  remaining,
  total,
  pickedTeams,
  teamCount,
  canPickNow,
  refreshing,
  onRefresh,
}: {
  mapId: string;
  mapKnown: boolean;
  phase: string;
  currentOrder: number;
  currentTeamLabel: string | null;
  remaining: number;
  total: number;
  pickedTeams: number;
  teamCount: number;
  canPickNow: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">地图</span>
          {APEX_MAPS.map((item) => {
            const active = item.id === mapId;
            return (
              <span
                key={item.id}
                title={active ? "本场地图" : "本场地图由裁判锁定，其他地图不可切换"}
                className={cn(
                  "border px-2 py-0.5 font-display text-[10px] uppercase tracking-[0.14em]",
                  active
                    ? "border-ember/70 bg-ember/10 text-ember"
                    : "border-line/60 text-muted/50",
                )}
              >
                {item.name}
              </span>
            );
          })}
          {!mapKnown ? (
            <Badge tone="flare" className="ml-0.5">
              {mapId || "未知地图"}
            </Badge>
          ) : null}
          <span className="hidden items-center gap-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted sm:inline-flex">
            <Badge tone="muted">锁定</Badge>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Badge tone={canPickNow ? "ember" : "default"}>{phaseLabel(phase)}</Badge>
          <Button
            variant="secondary"
            size="sm"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="刷新作战板"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3 px-3.5 py-3">
        <div className="flex flex-wrap items-end gap-4">
          <Metric label="剩余可选点" value={remaining} suffix={`/ ${total}`} accent="ember" />
          <Metric label="已选队伍" value={pickedTeams} suffix={`/ ${teamCount || 20}`} accent="ion" />
          <Metric label="当前顺位" value={currentOrder ? `#${currentOrder}` : "—"} />
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          <Target className={cn("h-3.5 w-3.5", canPickNow ? "text-ember" : "text-muted")} />
          {currentTeamLabel ? `轮到 ${currentTeamLabel}` : "等待顺位生成"}
        </div>
      </div>
    </Card>
  );
}

export default DropToolbar;

import { Lock } from "lucide-react";

import type { RankMeta } from "@/lib/ranks";
import { RANK_TIERS } from "@/lib/ranks";
import type { RankTier } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * 段位勋章墙（勋章界面）：八档段位勋章全量陈列。
 *
 * 口径（维护者定的，防止两种段位互相误导）：
 * - **历史段位** = 这面墙本身，包含全部段位勋章；已解锁 = 历史上到过该档，
 *   未解锁 = 还没到过（灰显 + 锁），勋章仍然陈列不隐藏。
 * - **最高段位** = 历史上到过的最高一档，即解锁链的顶端（ring 标记「最高」）。
 * 视觉证据另见「历史段位图」上传槽：勋章界面截图，需包含全部段位勋章。
 */
const TONE_RING: Record<RankMeta["tone"], string> = {
  muted: "border-line text-muted",
  success: "border-success/50 text-success",
  ion: "border-ion/50 text-ion",
  flare: "border-flare/50 text-flare",
  ember: "border-ember/60 text-ember",
};

export function RankMedalWall({
  best,
  className,
}: {
  /** 最高段位（历史到过最高）；空串 = 没填过，全墙未解锁。 */
  best: RankTier | "";
  className?: string;
}) {
  const bestIndex = best ? RANK_TIERS.findIndex((item) => item.value === best) : -1;
  return (
    <div className={cn("space-y-2", className)}>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
        {RANK_TIERS.map((item, index) => {
          const unlocked = bestIndex >= 0 && index <= bestIndex;
          const isBest = index === bestIndex;
          return (
            <div
              key={item.value}
              title={`${item.label} · ${unlocked ? "已解锁" : "未解锁"}`}
              className={cn(
                "flex flex-col items-center justify-center gap-1 rounded-md border px-1 py-2 text-center",
                unlocked ? TONE_RING[item.tone] : "border-line/60 text-muted/40",
                isBest && "ring-1 ring-ember/70",
              )}
            >
              <span className="flex items-center gap-1 font-mono text-[11px] tracking-[0.08em]">
                {!unlocked && <Lock className="h-2.5 w-2.5" aria-hidden="true" />}
                {item.label}
              </span>
              {isBest && (
                <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-ember">
                  最高
                </span>
              )}
            </div>
          );
        })}
      </div>
      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
        历史段位 = 勋章墙全部段位勋章 · 最高段位 = 历史到过最高
      </p>
    </div>
  );
}
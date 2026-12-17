import { Gift } from "lucide-react";

import { Card } from "@/components/ui/card";
import { groupRewards } from "@/features/tournament/rewards";
import type { TournamentView } from "@/lib/types";

/** 赛事详情页的奖励明细；没有奖励就整块不出现。 */
export function RewardsCard({ tournament }: { tournament: TournamentView }) {
  const type = tournament.rewardType ?? "none";
  const groups = type === "custom" ? groupRewards(tournament.rewards ?? []) : [];
  if (type === "none" || (type === "custom" && groups.length === 0)) return null;

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between border-b border-line/60 pb-2">
        <h2 className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">奖励</h2>
        <Gift className="h-3.5 w-3.5 text-ember" aria-hidden />
      </div>
      {type === "evo_points" ? (
        <p className="mt-2.5 font-display text-base font-semibold text-ink">EVO 积分</p>
      ) : (
        <dl className="mt-1 divide-y divide-line/40 text-[13px]">
          {groups.map((group) => (
            <div key={group.label} className="flex items-baseline justify-between gap-4 py-2">
              <dt className="shrink-0 text-muted">{group.label}</dt>
              <dd className="min-w-0 space-y-0.5 text-right text-ink">
                {group.values.map((value, index) => (
                  <div key={index} className="break-words tabular-nums">
                    {group.shared ? <span className="text-muted">每队 </span> : null}
                    {value}
                  </div>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

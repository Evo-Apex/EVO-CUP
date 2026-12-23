import { Gift } from "lucide-react";
import { Link } from "react-router-dom";

import { Card } from "@/components/ui/card";
import { defaultEPLabel, groupRewards, supportsEP } from "@/features/tournament/rewards";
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
        <div className="mt-2.5">
          <p className="font-display text-base font-semibold">EP · 商城积分</p>
          {tournament.status === "cancelled" ? (
            <p className="my-2 text-sm text-muted">本场赛事已取消，无法结算 EP。</p>
          ) : supportsEP(tournament.mode) ? (
            <div className="my-2 space-y-2 text-sm leading-relaxed text-muted">
              <p className="font-semibold tabular-nums text-flare">{defaultEPLabel(tournament.format)}</p>
              <p>奖励按战队最终名次计算，个人按实际出场局数占比领取。倍率如有调整，原因会写入个人 EP 流水。</p>
              <p>赛后由管理员核对报名名单、账号绑定和逐局赛果。若有站外队伍或数据异常，整场奖励暂缓发放，核实后再结算。</p>
            </div>
          ) : (
            <p className="my-2 text-sm text-warning">当前比赛模式无法结算 EP，请联系赛事组核实本场奖励。</p>
          )}
          <Link className="text-sm text-ember underline underline-offset-4" to="/store/ep#rules">查看 EP 规则</Link>
        </div>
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

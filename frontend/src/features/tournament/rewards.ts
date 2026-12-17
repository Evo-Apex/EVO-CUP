import type { RewardItem, RewardType, TournamentView } from "@/lib/types";

/** 奖励的取值和上限，与后端 service/rewards.go 一致（2026-12-16 维护者定的）。 */
export const REWARD_TYPES: { value: RewardType; label: string }[] = [
  { value: "none", label: "无" },
  { value: "evo_points", label: "EVO 积分" },
  { value: "custom", label: "奖品或现金" },
];

export const MAX_REWARD_ROWS = 20;
export const MAX_REWARD_NAME = 40;
export const MAX_REWARD_QUANTITY = 9999;
export const MAX_REWARD_AMOUNT = 1_000_000;

export function rewardTargetLabel(item: Pick<RewardItem, "target" | "rankFrom" | "rankTo">): string {
  if (item.target === "mvp") return "MVP";
  return item.rankTo > item.rankFrom ? `第 ${item.rankFrom}～${item.rankTo} 名` : `第 ${item.rankFrom} 名`;
}

export function rewardValueLabel(item: RewardItem): string {
  return item.kind === "cash" ? `现金 ¥${item.amount.toLocaleString("zh-CN")}` : `${item.name} × ${item.quantity}`;
}

/** 同一名次的几行合成一组，顺序照后端给的（名次在前，MVP 在最后）。 */
export function groupRewards(items: RewardItem[]): { label: string; shared: boolean; values: string[] }[] {
  const groups = new Map<string, { label: string; shared: boolean; values: string[] }>();
  for (const item of items) {
    const label = rewardTargetLabel(item);
    const group = groups.get(label) ?? { label, shared: item.target === "rank" && item.rankTo > item.rankFrom, values: [] };
    group.values.push(rewardValueLabel(item));
    groups.set(label, group);
  }
  return [...groups.values()];
}

/** 开赛后奖励锁定：看状态，也看时间，和后端 rewardsLocked 一致。 */
export function rewardsLocked(tournament: Pick<TournamentView, "status" | "startsAt">): boolean {
  if (tournament.status === "draft") return false;
  if (["ongoing", "finished", "cancelled"].includes(tournament.status)) return true;
  return new Date(tournament.startsAt).getTime() <= Date.now();
}

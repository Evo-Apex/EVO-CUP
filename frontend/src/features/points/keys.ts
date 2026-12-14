/**
 * 积分中心的查询键。
 *
 * 为什么不再用 lib/api.ts 的 qk.points：那份键是 (division, tab) 两段拼的，
 * 组别合并成一份总榜之后 division 已经没有意义；键里继续塞个 "all" 占位，
 * 会让「缓存里为什么有个不存在的组别」成为下一个人要查的谜。
 * 前缀仍保留 "points"，将来做「积分中心整体失效」时按前缀失效依然有效。
 */
export type PointsTab = "overview" | "standings" | "players";

export function pointsKey(tab: PointsTab) {
  return ["points", tab] as const;
}

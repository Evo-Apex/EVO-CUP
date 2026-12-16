import type { MercenaryContractView } from "@/lib/types";

/** 雇佣兵相关查询都挂在这个前缀下：任何一处邀请、接受、解除后整片一起刷新。 */
export const MERCENARY_QUERY_ROOT = ["mercenaries"] as const;

export const mercenaryKeys = {
  team: (teamId: string) => [...MERCENARY_QUERY_ROOT, "team", teamId] as const,
  mine: () => [...MERCENARY_QUERY_ROOT, "mine"] as const,
  candidates: (teamId: string, q: string) => [...MERCENARY_QUERY_ROOT, "candidates", teamId, q] as const,
};

/** 一名选手同时最多当几支战队的雇佣兵（和后端 MaxMercenaryTeams 一致；接口也会带回 limit）。 */
export const MERCENARY_TEAM_LIMIT = 3;

/** 没有 ELO 的选手按起始分算（和后端 EloInitRating 一致）。 */
export const INITIAL_ELO = 2400;

/** ELO 没结算过时按初始分 2400 显示。 */
export function formatMercenaryElo(rating?: number | null): string {
  return String(Math.round(eloOrInitial(rating)));
}

export function eloOrInitial(rating?: number | null): number {
  return rating && rating > 0 ? rating : INITIAL_ELO;
}

export function mercenaryName(item: Pick<MercenaryContractView, "nickname" | "username">): string {
  return item.nickname?.trim() || item.username || "选手";
}

/** 报名至少几个人、雇佣兵最多算几个人：和后端 minMembersToRegister / maxMercenariesPerRoster 一致。 */
export const MIN_PLAYERS_TO_REGISTER = 3;
export const MAX_MERCENARIES_PER_ROSTER = 2;

/** 报名时能凑出几个人：队员全算，雇佣兵最多算 2 人（2026-12-15 维护者定的）。 */
export function registrableCount(memberCount: number, mercenaryCount = 0): number {
  return memberCount + Math.min(Math.max(mercenaryCount, 0), MAX_MERCENARIES_PER_ROSTER);
}

import type { DropMode, DropTeam, RegistrationView } from "@/lib/types";

/**
 * 跳点模式。
 *
 * 模式既决定列表怎么排、说明怎么写，也会作为 mode 参数传给后端：
 * 后端只在「还没有任何选点」时采纳它生成顺位，之后一律以库里的顺序为准。
 * 因此本地排序始终只是视角，真正轮到谁选由 DropBoard.currentOrder / currentTeamId
 * 决定，队长能不能提交由 DropBoard.canPick 决定，不会出现「前端以为轮到自己、
 * 后端拒绝」的错位。
 */
export interface DropModeMeta {
  key: DropMode;
  /** 顶部切换按钮上的中文名。 */
  label: string;
  /** 右侧说明卡里的短英文标识。 */
  code: string;
  /** 一句话规则（谁的轮次、按什么排）。 */
  rule: string;
  /** 两行以上的解释：为什么这么排、对谁有利。 */
  description: string;
}

export const DROP_MODES: readonly DropModeMeta[] = [
  {
    key: "random",
    label: "随机",
    code: "RANDOM DRAW",
    rule: "按开赛时抽签顺序依次选点，顺序一旦定下就不变。",
    description:
      "后端在第一次打开跳点板时把 confirmed 队伍随机打乱并落库，之后所有人的顺位固定。列表按真实选点顺位排列，看到的就是执行顺序。",
  },
  {
    key: "algs",
    label: "ALGS 规则",
    code: "ALGS SEED",
    rule: "按种子顺位（当前名次由高到低）先后选点，强队先选。",
    description:
      "ALGS 官方做法：常规赛名次决定选点优先级，排名靠前的队伍优先锁定热区。列表按名次升序重排，名次相同的按抽签顺位。",
  },
  {
    key: "weak",
    label: "弱者优先",
    code: "WEAK FIRST",
    rule: "名次靠后的队伍先选，给弱势方留活路。",
    description:
      "社区常见的让分规则：排名垫底的队伍先挑点，避免强队把热区全占。列表按名次降序重排，还没进榜的队伍排在末尾。",
  },
];

export function dropModeMeta(mode: DropMode): DropModeMeta {
  return DROP_MODES.find((item) => item.key === mode) ?? DROP_MODES[0];
}

/** 把 localStorage 里的任意字符串收敛成合法模式。 */
export function normalizeDropMode(raw: string | null | undefined): DropMode {
  const value = (raw ?? "").trim().toLowerCase();
  const hit = DROP_MODES.find((item) => item.key === value);
  return hit ? hit.key : "random";
}

/** 名次表：teamId → 名次。没进榜的队伍不会出现在这里。 */
export type DropRankMap = Record<string, number>;

/**
 * 从报名列表里抽名次。
 *
 * 公开报名列表的 rank 由后端按积分算好；0 视为「还没有名次」，
 * 不塞进 map，避免把未上榜队伍当成第 0 名排到最前面。
 */
export function buildRankMap(registrations: RegistrationView[] | null | undefined): DropRankMap {
  const map: DropRankMap = {};
  for (const item of registrations ?? []) {
    const teamId = item.team?.id;
    if (!teamId || item.rank <= 0) continue;
    const known = map[teamId];
    // 同一支队伍只可能在一条报名记录里，但跨组别聚合时保守取最小值。
    map[teamId] = known === undefined ? item.rank : Math.min(known, item.rank);
  }
  return map;
}

function rankOf(teamId: string, ranks: DropRankMap): number {
  return ranks[teamId] ?? Number.MAX_SAFE_INTEGER;
}

/**
 * 按模式重排队伍。
 *
 * 永远以 order 作为最终 tie-break，保证列表在同一个 board 上是稳定的
 * （React key 用 teamId，但视觉顺序不能来回抖）。
 */
export function orderDropTeams(
  teams: readonly DropTeam[],
  mode: DropMode,
  ranks: DropRankMap,
): DropTeam[] {
  const sorted = [...teams].sort((a, b) => a.order - b.order);
  if (mode === "random") return sorted;

  return sorted.sort((a, b) => {
    const ra = rankOf(a.teamId, ranks);
    const rb = rankOf(b.teamId, ranks);
    if (ra !== rb) {
      return mode === "algs" ? ra - rb : rb - ra;
    }
    return a.order - b.order;
  });
}

/** 已选点位名的小写集合：后端按 LOWER(poi) 判重，这里保持一致。 */
export function takenPoiSet(teams: readonly DropTeam[]): Set<string> {
  const set = new Set<string>();
  for (const team of teams) {
    const poi = team.poi.trim();
    if (poi) set.add(poi.toLowerCase());
  }
  return set;
}

/** 还没被占的点位名（大小写不敏感比较）。 */
export function freePois<P extends { name: string }>(
  pois: readonly P[],
  taken: Set<string>,
): P[] {
  return pois.filter((poi) => !taken.has(poi.name.trim().toLowerCase()));
}

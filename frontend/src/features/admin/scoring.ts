/**
 * ALGS 计分表（与后端 /docs/API.md 第 6 节一致）。
 * 第 1-20 名的名次分；第 16 名以后为 0 分。
 */
export const DEFAULT_PLACEMENT_POINTS: readonly number[] = [
  12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0,
];

/** 单局最多 20 支队伍。 */
export const MAX_PLACEMENT = DEFAULT_PLACEMENT_POINTS.length;

/** 名次 → 名次分。越界或非法输入按 0 处理。 */
export function placementPoints(placement: number): number {
  if (!Number.isFinite(placement)) return 0;
  const index = Math.round(placement) - 1;
  if (index < 0) return 0;
  return DEFAULT_PLACEMENT_POINTS[index] ?? 0;
}

/**
 * 击杀 → 击杀分。killsCap <= 0 视为「不限击杀」，
 * 与创建赛事表单里 0 = 不限 的约定保持一致。
 */
export function killsScore(kills: number, killsCap: number): number {
  const safe = Math.max(0, Math.floor(Number.isFinite(kills) ? kills : 0));
  const capped = killsCap > 0 ? Math.min(safe, killsCap) : safe;
  return capped;
}

/** 单局总得分 = 名次分 + 击杀分（受单局击杀上限约束）。 */
export function rowScore(placement: number, kills: number, killsCap: number): number {
  return placementPoints(placement) + killsScore(kills, killsCap);
}

/** 击杀上限的中文描述，用于 UI 提示。 */
export function killsCapLabel(killsCap: number): string {
  return killsCap > 0 ? `单局击杀上限 ${killsCap}` : "击杀不设上限";
}

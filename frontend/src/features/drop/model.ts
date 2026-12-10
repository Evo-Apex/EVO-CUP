import { ApiError } from "@/lib/api";
import { APEX_MAPS, findMap, type ApexMap, type MapPoi } from "@/lib/maps";
import type { DropBoard, DropTeam } from "@/lib/types";

/**
 * 跳点作战板的纯逻辑层：把后端返回的 DropBoard（字符串形式的 poi）
 * 与 @/lib/maps 的 POI 坐标表对齐，算出占点归属、剩余点数与只读原因。
 * 这里不依赖 React，方便页面与组件共用同一份判定。
 */

/** 归一化 POI 标识：后端可能存 id（fragment-east），也可能存显示名（Fragment East）。 */
export function normalizePoi(value: string): string {
  return value.trim().toLowerCase();
}

export function poiMatches(poi: MapPoi, value: string | null | undefined): boolean {
  if (!value) return false;
  const key = normalizePoi(value);
  return normalizePoi(poi.id) === key || normalizePoi(poi.name) === key;
}

export function findPoi(map: ApexMap, value: string | null | undefined): MapPoi | null {
  if (!value) return null;
  return map.pois.find((poi) => poiMatches(poi, value)) ?? null;
}

/** 后端给的 poi 值 → 地图上的显示名；认不出来就原样显示。 */
export function poiLabel(map: ApexMap, value: string | null | undefined): string {
  if (!value) return "";
  return findPoi(map, value)?.name ?? value;
}

/** 占点归属：POI id → 选到该点的队伍（按顺位升序，正常只会有一支）。 */
export type PoiOccupancy = Map<string, DropTeam[]>;

export function sortTeams(teams: DropTeam[]): DropTeam[] {
  return [...teams].sort((a, b) => a.order - b.order);
}

export function buildOccupancy(map: ApexMap, teams: DropTeam[]): PoiOccupancy {
  const out: PoiOccupancy = new Map();
  for (const team of sortTeams(teams)) {
    if (!team.poi) continue;
    const poi = findPoi(map, team.poi);
    const key = poi?.id ?? normalizePoi(team.poi);
    const holders = out.get(key);
    if (holders) holders.push(team);
    else out.set(key, [team]);
  }
  return out;
}

/** 后端 map 字段 → 地图配置；known=false 表示后端给了一个本前端没有的地图 id。 */
export function resolveMap(mapId: string | null | undefined): { map: ApexMap; known: boolean } {
  const known = Boolean(mapId) && APEX_MAPS.some((item) => item.id === mapId);
  return { map: findMap(mapId), known };
}

export const PHASE_LABELS: Record<string, string> = {
  pending: "等待开始",
  waiting: "等待开始",
  ready: "准备选点",
  picking: "选点进行中",
  ongoing: "选点进行中",
  complete: "选点完成",
  locked: "已锁定",
  done: "已锁定",
  finished: "已结束",
};

export function phaseLabel(phase?: string | null): string {
  if (!phase) return "未知阶段";
  return PHASE_LABELS[phase] ?? phase;
}

export const TIER_LABELS: Record<string, string> = {
  hot: "热门点",
  mid: "常规点",
  cold: "冷门点",
};

export function tierLabel(tier?: string | null): string {
  if (!tier) return "常规点";
  return TIER_LABELS[tier] ?? tier;
}

export interface ReadOnlyInput {
  board: DropBoard;
  myTeamId: string | null;
  loggedIn: boolean;
  canPickNow: boolean;
}

/** 只读原因：页面直接展示这句话，说明为什么现在点不了地图。 */
export function describeReadOnly({
  board,
  myTeamId,
  loggedIn,
  canPickNow,
}: ReadOnlyInput): string | null {
  if (canPickNow) return null;
  if (board.phase === "complete") return "本场选点已结束，全部点位已锁定，仅供查看。";
  if (!loggedIn) return "登录后由队长在轮到本队顺位时提交跳点，其他时间只能旁观。";
  if (!myTeamId) return "本队不在本场跳点名单内，当前为观战视角。";
  if (board.canPick) return "当前顺位不属于本队，等待轮到本队后即可选点。";

  const current = board.teams.find((team) => team.teamId === board.currentTeamId) ?? null;
  if (current && current.teamId !== myTeamId) {
    return `当前轮到 ${current.name}（${current.tag}）选点，本队请等待顺位。`;
  }
  return "只有队长在本队顺位时可以提交跳点。";
}

/** 加载失败时的文案：404/501 当作「还没开跳点环节」，其余用接口原话。 */
export function describeBoardError(error: unknown): { title: string; description: string } {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 501) {
      return {
        title: "跳点作战板加载失败",
        description: "本赛事还没有开启跳点环节，作战板暂不可用。",
      };
    }
    if (error.status === 401 || error.status === 403) {
      return {
        title: "跳点作战板加载失败",
        description: "当前账号无权查看该赛事的跳点作战板，请确认登录状态。",
      };
    }
    return { title: "跳点作战板加载失败", description: error.message };
  }
  if (error instanceof Error && error.message) {
    return { title: "跳点作战板加载失败", description: error.message };
  }
  return {
    title: "跳点作战板加载失败",
    description: "未能获取跳点数据，可能赛事尚未进入选点阶段。",
  };
}

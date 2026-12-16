/**
 * 能抽签、选点的地图；落点的名字和位置由后端给（backend/internal/model/landing.go）。
 * 图片是 2026-12 的新地图，维护者提供。
 */
export const LANDING_MAPS: { id: string; name: string }[] = [
  { id: "worlds-edge", name: "世界尽头" },
  { id: "olympus", name: "奥林匹斯" },
  { id: "edistrict", name: "电力区" },
  { id: "storm-point", name: "风暴点" },
];

export function mapImage(id: string): string {
  return `/assets/maps/real/${id}.webp`;
}

/** 地图编号 → 显示名，认不出来就原样显示。 */
export function mapLabel(id?: string | null): string {
  if (!id) return "";
  return LANDING_MAPS.find((map) => map.id === id)?.name ?? id;
}

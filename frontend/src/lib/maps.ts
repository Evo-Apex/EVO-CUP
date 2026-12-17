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
  // v=2 是缓存戳：2026-12-17 发现 CF 边缘节点把 worlds-edge 的旧版存进了缓存，
  // 裸 URL 一直回边缘旧货（42970B 旧裁切），带戳换新缓存键强制回 origin。
  return `/assets/maps/real/${id}.webp?v=2`;
}

/** 地图编号 → 显示名，认不出来就原样显示。 */
export function mapLabel(id?: string | null): string {
  if (!id) return "";
  return LANDING_MAPS.find((map) => map.id === id)?.name ?? id;
}

// ---- 回灌：drop 地图常量 ----

export const APEX_MAPS: ApexMap[] = [
  {
    id: "worlds-edge",
    name: "世界尽头",
    image: "/assets/maps/real/worlds-edge.webp?v=2",
    pois: [
      { id: "fragment-east", name: "Fragment East", x: 45, y: 55, tier: "hot" },
      { id: "fragment-west", name: "Fragment West", x: 35, y: 58, tier: "hot" },
      { id: "skyhook", name: "Skyhook", x: 72, y: 25, tier: "hot" },
      { id: "lava-city", name: "Lava City", x: 74, y: 62, tier: "mid" },
      { id: "harvester", name: "Harvester", x: 58, y: 46, tier: "hot" },
      { id: "train-yard", name: "Train Yard", x: 22, y: 24, tier: "mid" },
      { id: "landslide", name: "Landslide", x: 52, y: 82, tier: "mid" },
      { id: "countdown", name: "Countdown", x: 28, y: 70, tier: "cold" },
      { id: "epicenter", name: "Epicenter", x: 46, y: 20, tier: "hot" },
      { id: "thermal", name: "Thermal Station", x: 63, y: 82, tier: "cold" },
      { id: "climatizer", name: "Climatizer", x: 17, y: 48, tier: "cold" },
      { id: "refinery", name: "Refinery", x: 84, y: 48, tier: "cold" },
      { id: "dome", name: "The Dome", x: 78, y: 74, tier: "mid" },
      { id: "sorting", name: "Sorting Factory", x: 56, y: 68, tier: "mid" },
      { id: "tree", name: "The Tree", x: 66, y: 55, tier: "mid" },
    ],
  },
  {
    id: "storm-point",
    name: "风暴点",
    image: "/assets/maps/real/storm-point.webp?v=2",
    pois: [
      { id: "barometer", name: "Barometer", x: 44, y: 26, tier: "hot" },
      { id: "command", name: "Command Center", x: 70, y: 18, tier: "hot" },
      { id: "storm-catcher", name: "Storm Catcher", x: 50, y: 12, tier: "mid" },
      { id: "cascades", name: "Cascades", x: 30, y: 38, tier: "mid" },
      { id: "antenna", name: "Antenna", x: 78, y: 44, tier: "mid" },
      { id: "launch", name: "Launch Site", x: 20, y: 20, tier: "cold" },
      { id: "north-pad", name: "North Pad", x: 60, y: 35, tier: "mid" },
      { id: "mill", name: "The Mill", x: 66, y: 50, tier: "hot" },
      { id: "cenote", name: "Cenote Cave", x: 30, y: 58, tier: "mid" },
      { id: "fish-farms", name: "Fish Farms", x: 18, y: 68, tier: "cold" },
      { id: "high-point", name: "High Point", x: 48, y: 44, tier: "hot" },
      { id: "lightning", name: "Lightning Rod", x: 82, y: 62, tier: "cold" },
      { id: "jurassic", name: "Jurassic Park", x: 40, y: 68, tier: "cold" },
      { id: "gale", name: "Gale Station", x: 74, y: 76, tier: "mid" },
      { id: "beast", name: "Downed Beast", x: 58, y: 84, tier: "hot" },
    ],
  },
  {
    id: "olympus",
    name: "奥林匹斯",
    image: "/assets/maps/real/olympus.webp?v=2",
    pois: [
      { id: "elysium", name: "Elysium", x: 50, y: 40, tier: "hot" },
      { id: "gardens", name: "Gardens", x: 70, y: 74, tier: "mid" },
      { id: "hammond", name: "Hammond Labs", x: 32, y: 66, tier: "hot" },
      { id: "estates", name: "Estates", x: 76, y: 55, tier: "hot" },
      { id: "energy", name: "Energy Depot", x: 22, y: 36, tier: "mid" },
      { id: "turbine", name: "Turbine", x: 84, y: 25, tier: "mid" },
      { id: "rift", name: "Rift", x: 64, y: 30, tier: "hot" },
      { id: "grow", name: "Grow Towers", x: 40, y: 45, tier: "mid" },
      { id: "bonsai", name: "Bonsai Plaza", x: 60, y: 62, tier: "mid" },
      { id: "orbital", name: "Orbital Cannon", x: 88, y: 68, tier: "cold" },
      { id: "solar", name: "Solar Array", x: 12, y: 58, tier: "cold" },
      { id: "icarus", name: "Icarus", x: 50, y: 18, tier: "cold" },
      { id: "hydroponics", name: "Hydroponics", x: 18, y: 80, tier: "cold" },
      { id: "carrier", name: "The Carrier", x: 82, y: 84, tier: "hot" },
    ],
  },
];

/** 6 张地图的中文名，含还没有落点数据的地图（和后端 maps.go 同一份，2026-12-15 维护者定的）。 */

export interface ApexMap {
  id: string;
  name: string;
  image: string;
  pois: MapPoi[];
}

/**
 * 跳点地图配置：坐标为百分比，前端在地图上叠加可点热区。
 * 地图名 2026-12-15 起用中文（维护者定的译名，后端 maps.go 同一份）；落点名先保持英文。
 */

﻿export interface MapPoi {
  id: string;
  name: string;
  x: number;
  y: number;
  tier?: "hot" | "mid" | "cold";
}


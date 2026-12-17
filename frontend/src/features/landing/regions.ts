/** 地图上的点，百分比坐标。 */
interface Point {
  x: number;
  y: number;
}

/** 落点范围的半径（占地图宽度的百分比）。 */
const RADIUS = 9.5;
/** 相邻两块之间留一点缝，看得出分界。 */
const GAP = 0.2;

/** 留下多边形里满足 side(p) <= 0 的那一半。 */
function clip(polygon: Point[], side: (point: Point) => number): Point[] {
  const out: Point[] = [];
  polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    const a = side(point);
    const b = side(next);
    if (a <= 0) out.push(point);
    if (a < 0 !== b < 0 && a !== b) {
      const t = a / (a - b);
      out.push({ x: point.x + (next.x - point.x) * t, y: point.y + (next.y - point.y) * t });
    }
  });
  return out;
}

/**
 * 给每个落点划一块能点的范围：以它为中心的圆，和邻居挨着的地方从中间分开，
 * 所以点在哪里都选中离得最近的那个，不会重叠。返回 落点编号 → SVG polygon 的 points。
 */
export function spotRegions(spots: (Point & { id: string })[]): Map<string, string> {
  const regions = new Map<string, string>();
  for (const spot of spots) {
    let polygon: Point[] = Array.from({ length: 36 }, (_, index) => {
      const angle = (index / 36) * Math.PI * 2;
      return { x: spot.x + Math.cos(angle) * RADIUS, y: spot.y + Math.sin(angle) * RADIUS };
    });
    for (const other of spots) {
      const dx = other.x - spot.x;
      const dy = other.y - spot.y;
      const distance = Math.hypot(dx, dy);
      if (distance === 0 || distance >= RADIUS * 2) continue;
      const limit = distance / 2 - GAP;
      polygon = clip(polygon, (p) => ((p.x - spot.x) * dx + (p.y - spot.y) * dy) / distance - limit);
    }
    polygon = clip(polygon, (p) => -p.x);
    polygon = clip(polygon, (p) => p.x - 100);
    polygon = clip(polygon, (p) => -p.y);
    polygon = clip(polygon, (p) => p.y - 100);
    regions.set(spot.id, polygon.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" "));
  }
  return regions;
}

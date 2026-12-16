/**
 * 个人 ELO 读数。
 *
 * 为什么单拎出来：EVO 计分模式把 ELO 记在「选手」身上（后端 model.User 的
 * eloRating / eloGames），赛事不再是 ELO 的归属单位 —— 赛事详情里的「ELO 榜」已经拆掉。
 * 个人档案的身份卡与选手卡片共用这一份读数口径，否则两处各判一次「有没有数据」，
 * 会出现「档案里 2431 分、卡片里暂无」这种互相打脸的情况。
 */

import { INITIAL_ELO } from "@/features/mercenary/shared";

/** 后端 /me、/auth/me、/players/:id 里可能带的两个 ELO 字段。 */
export interface EloSource {
  eloRating?: number | null;
  eloGames?: number | null;
}

export interface EloReadout {
  /** 有数据时的评分（已取整）；没有数据为 null。 */
  rating: number | null;
  /** 已结算的对局数（后端用它选 K 因子）；没有数据为 0。 */
  games: number;
  /** 是否已经有可展示的 ELO 读数。 */
  hasData: boolean;
  /** 分数文案：有数据 "2431"，没有数据 "暂无"。 */
  scoreText: string;
  /** 完整读数：有数据 "2431 分 · 12 局"，没有数据 "暂无"。 */
  text: string;
}

/** 后端字段可能是字符串（老接口 / JSON 里的数字串），统一收成数字。 */
function toNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 读一份 ELO。
 *
 * 为什么没打过又是起始分算「暂无」：新账号的 eloRating 是初始分 2400、局数 0，
 * 那是入场券而不是战绩；直接显示「2400 分」会让没打过 ELO 赛事的人以为自己已经上榜。
 * 结算过至少一局、或者管理员手动改过分，才当成可展示的读数。
 */
export function readElo(source: EloSource | null | undefined): EloReadout {
  const rating = toNumber(source?.eloRating);
  const games = Math.max(0, Math.trunc(toNumber(source?.eloGames)));
  // 没打过但分数不是起始分：管理员手动改过，也要显示，不然和战队名单上的分对不上。
  const hasData = rating > 0 && (games > 0 || Math.round(rating) !== INITIAL_ELO);

  if (!hasData) {
    return { rating: null, games, hasData: false, scoreText: "暂无", text: "暂无" };
  }

  // 四舍五入到整数：榜单展示两位小数没有意义，个人读数保留整数就够看。
  const score = Math.round(rating);
  return {
    rating: score,
    games,
    hasData: true,
    scoreText: String(score),
    text: games > 0 ? `${score} 分 · ${games} 局` : `${score} 分`,
  };
}

/* -------------------------------------------------------------------------
 * ELO 走势（选手卡片里那条 40px 的折线）
 * ---------------------------------------------------------------------- */

/**
 * GET /api/players/:id/elo-history 里的一条结算。
 *
 * 为什么类型先收在这里而不是 lib/types：lib/types 是跨模块契约，
 * 这条走势目前只有选手卡片一个消费方；接口定稿前把形状留在唯一使用它的模块里，
 * 不用为一条「装饰性读数」去动全站共享的类型文件。
 */
export interface EloHistoryItem {
  /** 这次结算之后的分数。 */
  ratingAfter: number;
  /** 这次结算相对上一局的分数变化（后端已按 K 因子算好）。 */
  delta: number;
  createdAt?: string | null;
  /** 哪场赛事结算的；后端可能不下发，走势不用它，留着给以后做悬停详情。 */
  tournamentTitle?: string | null;
}

/** 卡片视图里的走势采样点：接口行 → 已排序、已裁剪的「点」。 */
export interface EloHistoryPoint {
  /** 结算后的分数。 */
  rating: number;
  /** 这次结算的分数变化。 */
  delta: number;
  /** 结算时间（原样保留 ISO 字符串，可能为空）。 */
  createdAt: string;
}

/**
 * 折线图的一个顶点。
 *
 * 坐标不收 rating，只收换算后的 x / y：组件只管画，
 * 「分数怎么映射到 40px 高度」这件事只出现在 buildEloTrend 里。
 */
export interface EloTrendPoint {
  /** 横向 0-100：容器用 preserveAspectRatio=none 撑满，所以是百分比刻度。 */
  x: number;
  /** 纵向 0-40：上下各留 4px，1.5 的线宽与端点圆点不会贴边被裁。 */
  y: number;
  /** 这次结算的分数变化（已取整）。 */
  delta: number;
  /** 这次结算的日期（本地时区 yyyy-mm-dd）；解析不出来为空串。 */
  date: string;
}

export interface EloTrend {
  points: EloTrendPoint[];
  /** <polyline> 的 points 属性。 */
  line: string;
  /** 折线到基线的面积路径：给一点填充，线不至于单薄得像加载失败。 */
  area: string;
  /** 整体上涨 → ember；下跌 / 走平 → muted。 */
  rising: boolean;
  /** 首尾差值（已取整）：aria-label 与悬停说明都靠它。 */
  change: number;
}

/**
 * 走势最多画 20 个点。
 *
 * 为什么不再多：卡片回答的是「现在什么水平」，20 次结算已经够看出方向；
 * 再多在 132px 宽里会挤成一团，接口响应也会跟着变大。
 * 这个数同时是请求的 limit —— 前端裁剪与后端分页用同一个口径，不会出现「请求 20、画 10」。
 */
export const ELO_TREND_LIMIT = 20;

/** 走势图的内部坐标系：宽 100 / 高 40，与组件里的 w-[132px] h-10 对应。 */
const TREND_VIEW_WIDTH = 100;
const TREND_VIEW_HEIGHT = 40;

/** 后端字段可能是字符串、null 或空串：统一收成有限数或 null，别把 NaN 喂进坐标计算。 */
function toFinite(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 本地时区的 yyyy-mm-dd；时间坏掉返回空串（悬停里写「日期未知」）。 */
function dateOnly(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 「+12 / -8 / ±0」：正数补 +，负数自带 -，0 写 ±0（写 +0 会让人以为涨过）。 */
export function formatEloDelta(delta: number): string {
  const rounded = Math.round(delta);
  if (rounded > 0) return `+${rounded}`;
  if (rounded === 0) return "±0";
  return String(rounded);
}

/** 排序用的中间形态：比 EloHistoryPoint 多一个排序键与原始下标。 */
interface RawEloPoint {
  rating: number;
  delta: number;
  createdAt: string;
  /** 排序键：解析不出时间就排到最后（至少不丢点）。 */
  order: number;
  /** 原始下标：时间相同 / 都解析不出来时，保持后端下发的顺序。 */
  index: number;
}

/**
 * 接口返回 → 走势点。
 *
 * 为什么自己排序再裁剪：契约说「最近 20 条」，但顺序是后端的实现细节；
 * 万一哪天改成倒序下发，这里也不会画出一条反着的线。
 * ratingAfter 缺失的行直接丢掉 —— 补 0 会把线拽到谷底，比不画更误导。
 */
export function normalizeEloHistory(items: unknown, limit = ELO_TREND_LIMIT): EloHistoryPoint[] {
  if (!Array.isArray(items)) return [];

  const rows: RawEloPoint[] = [];
  items.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as EloHistoryItem;
    const rating = toFinite(row.ratingAfter);
    if (rating === null) return;

    const createdAt = typeof row.createdAt === "string" ? row.createdAt : "";
    const time = createdAt ? new Date(createdAt).getTime() : Number.NaN;
    rows.push({
      rating,
      delta: toFinite(row.delta) ?? 0,
      createdAt,
      order: Number.isNaN(time) ? Number.POSITIVE_INFINITY : time,
      index,
    });
  });

  rows.sort((a, b) => {
    // 两个时间都解析不出来时 order 都是 Infinity，相减会得到 NaN，所以显式判等。
    if (a.order === b.order) return a.index - b.index;
    return a.order < b.order ? -1 : 1;
  });

  // slice(-limit) 在行数不足时原样返回；limit 兜个下限，别被调用方传 0 清空。
  return rows
    .slice(-Math.max(1, Math.trunc(limit)))
    .map(({ rating, delta, createdAt }) => ({ rating, delta, createdAt }));
}

/**
 * 走势点 → 折线几何。
 *
 * 少于 2 个点返回 null：一个点画不出「走势」，孤零零的圆点只会被当成加载失败；
 * 组件见到 null 就整块不渲染，因此不会出现空白方块。
 * 返回的坐标是 viewBox 里的 0-100 × 0-40，组件用 preserveAspectRatio=none 撑满容器。
 */
export function buildEloTrend(history: EloHistoryPoint[]): EloTrend | null {
  if (history.length < 2) return null;

  const ratings = history.map((point) => point.rating);
  const min = Math.min(...ratings);
  const max = Math.max(...ratings);
  const span = max - min;
  const top = 4;
  const bottom = TREND_VIEW_HEIGHT - 4;
  const middle = (top + bottom) / 2;

  const points: EloTrendPoint[] = history.map((point, index) => ({
    x: (index / (history.length - 1)) * TREND_VIEW_WIDTH,
    // 全平（span=0）落在中线上：不除 0（会得到 NaN），也不把线贴到底部。
    y: span === 0 ? middle : bottom - ((point.rating - min) / span) * (bottom - top),
    delta: point.delta,
    date: dateOnly(point.createdAt),
  }));

  const line = points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
  const first = points[0];
  const last = points[points.length - 1];
  const area = `M${first.x.toFixed(2)},${bottom} ${points
    .map((point) => `L${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(" ")} L${last.x.toFixed(2)},${bottom} Z`;

  const change = Math.round(history[history.length - 1].rating - history[0].rating);

  return { points, line, area, rising: change > 0, change };
}

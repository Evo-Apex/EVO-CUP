import type { QueryClient } from "@tanstack/react-query";

/** 后台「ELO」页的数据结构，和后端 service/overstat_import.go、elo_admin.go 一一对应。 */

export interface OverstatFile {
  name: string;
  text: string;
}

export interface OverstatTeamOption {
  teamId: string;
  name: string;
  tag: string;
  members: { userId: string; name: string }[];
}

export interface OverstatTeamRow {
  name: string;
  rank: number;
  score: number;
  kills: number;
  /** 空的是没对上；"-" 是没在网站报名。 */
  teamId: string;
}

export interface OverstatPlayerRow {
  overstatId: string;
  name: string;
  team: string;
  userId: string;
  userName: string;
  source: "bound" | "name" | "picked" | "none";
  games: number;
  before: number;
  delta: number;
  after: number;
}

export interface OverstatPreview {
  problem: { title: string; items: string[] | null; needGames: boolean } | null;
  title: string;
  playedAt: string;
  eloEnabled: boolean;
  eloWeight: number;
  final: boolean;
  played: number;
  hasGames: boolean;
  replaces: boolean;
  teams: OverstatTeamRow[];
  teamOptions: OverstatTeamOption[];
  players: OverstatPlayerRow[];
  notes: string[];
  blockers: string[];
}

export interface OverstatImportRow {
  id: string;
  tournamentId: string;
  title: string;
  playedAt: string;
  eloEnabled: boolean;
  eloWeight: number;
  final: boolean;
  teams: number;
  players: number;
  played: number;
  hasGames: boolean;
  updatedAt: string;
}

export interface EloPlayerRow {
  overstatIds: string[];
  name: string;
  team: string;
  userId: string;
  userName: string;
  rating: number;
  games: number;
}

export interface EloAdjustmentRow {
  id: string;
  player: string;
  delta: number;
  reason: string;
  operator: string;
  createdAt: string;
}

/** 「没在网站报名」，和后端 overstatSkipTeam 一致。 */
export const SKIP_TEAM = "-";

export const eloKeys = {
  all: ["admin", "elo"] as const,
  imports: ["admin", "elo", "imports"] as const,
  detail: (id: string) => ["admin", "elo", "imports", id] as const,
  players: (q: string, unbound: boolean) => ["admin", "elo", "players", q, unbound] as const,
  adjustments: ["admin", "elo", "adjustments"] as const,
};

/** 导入、撤销、改分、绑定都会动到分数和赛事：相关的缓存一起刷掉。 */
export function refreshElo(queryClient: QueryClient) {
  for (const key of [eloKeys.all, ["admin", "tournaments"], ["tournaments"], ["tournament"], ["points"], ["player"]]) {
    void queryClient.invalidateQueries({ queryKey: key });
  }
}

/** ELO 系数：规则 v7.0 的阶段权重（2026-12-19 维护者定的）：
 *  0.5 训练赛、1 小组赛/普通比赛、1.2 B组常规赛/半决赛、1.5 决赛组/总决赛、2 封顶。
 *  阶梯外的值（旧 1.4 淘汰赛、手动自定义）由 eloWeightOptions 透传保留。 */
export const ELO_WEIGHT_MIN = 0.5;
export const ELO_WEIGHT_MAX = 2;
export const ELO_WEIGHTS = [
  { value: 0.5, label: "训练赛" },
  { value: 1, label: "小组赛 · 普通比赛" },
  { value: 1.2, label: "B组常规赛 · 半决赛" },
  { value: 1.5, label: "决赛组 · 总决赛" },
  { value: 2, label: "最高 · 巅峰赛" },
];

export function eloWeightOptions(current: number) {
  return ELO_WEIGHTS.some((item) => item.value === current)
    ? ELO_WEIGHTS
    : [...ELO_WEIGHTS, { value: current, label: "自定义" }].sort((a, b) => a.value - b.value);
}

export const formatElo = (value: number) => value.toFixed(2);
export const formatDelta = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}`;
export const deltaTone = (value: number) => (value > 0 ? "text-success" : value < 0 ? "text-red-400 [[data-mode=light]_&]:text-red-700" : "text-muted");

/* ---------------------------------- CSV ---------------------------------- */

export type CsvKind = "teams" | "players" | "game" | "unknown";

export interface PickedCsv extends OverstatFile {
  key: string;
  kind: CsvKind;
  modified: number;
}

/** 看表头认出是哪一份，和后端 overstat.Parse 的规则一致。 */
export function csvKind(text: string): CsvKind {
  const header = text.split(/\r?\n/, 1)[0] ?? "";
  if (header.includes("placementArray")) return "teams";
  if (!header.includes("Player Id")) return "unknown";
  if (/(^|,)\s*"?Legends"?\s*(,|$)/.test(header)) return "players";
  return /(^|,)\s*"?Legend"?\s*(,|$)/.test(header) ? "game" : "unknown";
}

/** Overstat 导出的是 UTF-8；用 Excel 另存过的中文 Windows 会变成 GB18030。 */
export async function readCsv(file: File): Promise<PickedCsv> {
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("gb18030").decode(bytes);
  }
  return { key: `${file.name}-${file.size}-${file.lastModified}`, name: file.name, text, kind: csvKind(text), modified: file.lastModified };
}

/** 文件名里的局数：「第3局」「game 3」「xxx (3)」；没有就返回 null。 */
function gameNumber(name: string): number | null {
  const hit = name.match(/第\s*(\d+)\s*局|game[\s_-]*(\d+)|(\d+)(?=\D*$)/i);
  const raw = hit?.[1] ?? hit?.[2] ?? hit?.[3];
  return raw ? Number(raw) : null;
}

/**
 * 每一局的先后：文件名里都有不一样的数字就按数字，否则按下载的先后
 * （在 Overstat 上通常是从第 1 局往后一份份导的）。排错了管理员可以手动调。
 */
export function sortCsv(files: PickedCsv[]): PickedCsv[] {
  const games = files.filter((item) => item.kind === "game");
  const numbers = games.map((item) => gameNumber(item.name));
  const byNumber = numbers.every((n) => n !== null && n <= 99) && new Set(numbers).size === numbers.length;
  const sorted = [...games].sort((a, b) =>
    byNumber ? (gameNumber(a.name) ?? 0) - (gameNumber(b.name) ?? 0) : a.modified - b.modified || a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
  );
  const rank: Record<CsvKind, number> = { teams: 0, players: 1, game: 2, unknown: 3 };
  return [...files.filter((item) => item.kind !== "game").sort((a, b) => rank[a.kind] - rank[b.kind]), ...sorted];
}

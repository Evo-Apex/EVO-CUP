// 波 P25：报名形态与名额口径（卡片 / 详情 / 首页共用）。
//
// 三种形态：
//   teams  只战队报名 —— 配额按队数，卡片显示「x / N 支队伍」
//   solo   只单人报名 —— 配额按人数，显示「x / N 人」
//   mixed  混合报名   —— 总人数池子，队伍进场占 3 人（游戏内固定三人一队）、单人占 1 人
//
// entryMode 缺省时按 soloEnabled 派生（存量数据零迁移风险，与后端 entryModeOf 同口径）。

export type EntryMode = "teams" | "solo" | "mixed";

type SlotsInput = {
  entryMode?: string;
  soloEnabled?: boolean;
  maxTeams?: number;
  soloCap?: number;
  totalSlots?: number;
  publicTeamSlots?: number;
  usedSlots?: number;
  confirmedCount?: number;
  startsAt?: string;
  status?: string;
  revealLeadHours?: number;
};

export function entryModeOf(t: SlotsInput): EntryMode {
  if (t.entryMode === "teams" || t.entryMode === "solo" || t.entryMode === "mixed") {
    return t.entryMode;
  }
  return t.soloEnabled ? "mixed" : "teams";
}

export type EntrySlots = {
  mode: EntryMode;
  /** 展示单位：「队伍」/「人」。 */
  unit: string;
  isTeams: boolean;
  /** 形态总配额（teams=队数，solo/mixed=人数）。 */
  total: number;
  /** 当前占用（同单位；usedSlots 缺省回落 confirmedCount）。 */
  used: number;
  /** 公开池子上限（publicTeamSlots>0 时取 min，否则 = total）。 */
  publicCap: number;
  remaining: number;
  full: boolean;
  /** 波 P26：名额数据是否已到公开时机（开赛前 revealLeadHours 小时）。 */
  revealed: boolean;
};

export function entrySlots(t: SlotsInput): EntrySlots {
  const mode = entryModeOf(t);
  const isTeams = mode === "teams";
  const soloCap = t.soloCap && t.soloCap > 0 ? t.soloCap : 60;
  let total = t.maxTeams ?? 0;
  if (mode === "solo") {
    total = soloCap;
  } else if (mode === "mixed") {
    total =
      t.totalSlots && t.totalSlots > 0
        ? t.totalSlots
        : (t.maxTeams ?? 0) * 3 + soloCap;
  }
  const used = t.usedSlots ?? t.confirmedCount ?? 0;
  const pubRaw = t.publicTeamSlots ?? 0;
  const publicCap = pubRaw > 0 ? Math.min(pubRaw, total) : total;
  const remaining = Math.max(0, publicCap - used);
  return {
    mode,
    unit: isTeams ? "支队伍" : "人",
    isTeams,
    total,
    used,
    publicCap,
    remaining,
    full: remaining === 0,
    revealed: slotsRevealed(t),
  };
}

/**
 * 波 P26：名额数据公开判定 —— 开赛前 N 小时（revealLeadHours）才公开
 * 已确认数 / 剩余 / 候补；之前公开侧只露总名额。0 = 全程公开；
 * 已结束 / 已取消的赛事照旧全显（历史数据没有压迫感问题）。
 */
export function slotsRevealed(t: SlotsInput): boolean {
  if (t.status === "finished" || t.status === "cancelled") return true;
  const lead = t.revealLeadHours ?? 0;
  if (lead <= 0) return true;
  const start = new Date(t.startsAt ?? "").getTime();
  if (Number.isNaN(start)) return true;
  return Date.now() >= start - lead * 3_600_000;
}
import type { TournamentKind, TournamentMode } from "@/lib/types";

import type { ApplicationStatus } from "./types";

/** 审核状态 → 中文标签 / 徽章色调（只暴露设计 token 里的语义色）。 */
export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已拒绝",
};

export const APPLICATION_STATUS_TONES: Record<
  ApplicationStatus,
  "ember" | "success" | "muted"
> = {
  pending: "ember",
  approved: "success",
  rejected: "muted",
};

export function applicationStatusLabel(status?: string | null): string {
  if (!status) return "未知";
  return APPLICATION_STATUS_LABELS[status as ApplicationStatus] ?? status;
}

export function applicationStatusTone(
  status?: string | null,
): "ember" | "success" | "muted" {
  if (!status) return "muted";
  return APPLICATION_STATUS_TONES[status as ApplicationStatus] ?? "muted";
}

/** 队伍上限的合法区间，前后端保持一致（2-20）。 */
export const APPLICATION_MAX_TEAMS_MIN = 2;
export const APPLICATION_MAX_TEAMS_MAX = 20;

/* -------------------------------------------------------------------------
 * 赛事来源 / 比赛模式
 *
 * 为什么字典在这个模块：来源（官方 / 社区）与模式（大逃杀 / 娱乐 / 竞技场）的
 * 中文名、徽章配色、默认队伍数会同时出现在「办赛申请表」「赛事列表卡片」
 * 「赛事详情头部」「后台建赛/编辑弹窗」四处；各写一份必然漂移。
 * 段位那种展示字典已经收敛到 lib/ranks.ts，但公共 lib 不在本任务改动范围，
 * 所以先在申请表这层（它本来就是赛事报名/申请相关的元数据）集中一份。
 * ---------------------------------------------------------------------- */

/** 比赛模式的展示与建赛默认值（与后端 service.TournamentMode 一一对应）。 */
export interface TournamentModeMeta {
  value: TournamentMode;
  /** 中文短名：大逃杀 / 娱乐 / 竞技场。 */
  label: string;
  /** 一句话规则，用于申请表、详情页与后台弹窗的辅助文案。 */
  rule: string;
  /** 徽章色调（只用设计 token 里的语义色）。 */
  tone: "ember" | "ion" | "flare";
  /** 建赛时预填的队伍上限：大逃杀 20 / 娱乐 4 / 竞技场 2。 */
  defaultTeams: number;
  /** 该模式允许的最大队伍数，输入框与校验都按它封顶。 */
  maxTeams: number;
}

export const TOURNAMENT_MODES: readonly TournamentModeMeta[] = [
  {
    value: "battle_royale",
    label: "大逃杀",
    rule: "标准 20 队大逃杀，按名次分 + 击杀分累计排名。",
    tone: "ember",
    defaultTeams: 20,
    maxTeams: 20,
  },
  {
    value: "casual",
    label: "娱乐",
    rule: "4 队小图娱乐局，节奏快、单场时间短。",
    tone: "ion",
    defaultTeams: 4,
    maxTeams: 4,
  },
  {
    value: "arena",
    label: "竞技场",
    rule: "2 队 3v3 竞技场对抗，逐轮淘汰决定胜负。",
    tone: "flare",
    defaultTeams: 2,
    maxTeams: 2,
  },
];

/**
 * 收敛成合法模式。
 * 未知值按大逃杀处理：和后端创建接口的默认值一致，
 * 老数据（改造前落库、没有 mode 字段）也不会显示成空白徽章。
 */
export function normalizeTournamentMode(raw: unknown): TournamentMode {
  const value = String(raw ?? "").trim().toLowerCase();
  const hit = TOURNAMENT_MODES.find((item) => item.value === value);
  return hit ? hit.value : "battle_royale";
}

export function tournamentModeMeta(raw: unknown): TournamentModeMeta {
  const mode = normalizeTournamentMode(raw);
  return TOURNAMENT_MODES.find((item) => item.value === mode) ?? TOURNAMENT_MODES[0];
}

/** 后端给的中文名（modeLabel）优先，前端字典兜底。 */
export function tournamentModeLabel(raw: unknown, fallback?: string | null): string {
  return (fallback ?? "").trim() || tournamentModeMeta(raw).label;
}

/** 建赛/申请默认队伍数：20 / 4 / 2。 */
export function tournamentModeDefaultTeams(raw: unknown): number {
  return tournamentModeMeta(raw).defaultTeams;
}

/** 该模式允许的最大队伍数：竞技场 ≤2、娱乐 ≤4、大逃杀 ≤20。 */
export function tournamentModeTeamCap(raw: unknown): number {
  return tournamentModeMeta(raw).maxTeams;
}

/**
 * 徽章文案：
 * - 竞技场按「3v3」表达（人数比队伍数更有信息量）；
 * - 大逃杀 / 娱乐按真实队伍上限表达，主办方改过上限时跟着变。
 */
export function tournamentModeBadge(
  raw: unknown,
  maxTeams?: number | null,
  teamSize = 3,
): string {
  const meta = tournamentModeMeta(raw);
  if (meta.value === "arena") {
    const size = teamSize > 0 ? teamSize : 3;
    return `${meta.label} ${size}v${size}`;
  }
  const teams = maxTeams && maxTeams > 0 ? maxTeams : meta.defaultTeams;
  return `${meta.label} ${teams} 队`;
}

/**
 * 详情页头部的一行摘要：「大逃杀 · 20 队」，竞技场是「竞技场 · 2 队 · 3v3」。
 * 2026-12-15 起不写「每队 3 人」（维护者定的）：战队人数不限，报名时选 3～4 人上场。
 */
export function tournamentModeSummary(
  raw: unknown,
  maxTeams?: number | null,
  teamSize = 3,
): string {
  const meta = tournamentModeMeta(raw);
  const teams = maxTeams && maxTeams > 0 ? maxTeams : meta.defaultTeams;
  const size = teamSize > 0 ? teamSize : 3;
  if (meta.value === "arena") return `${meta.label} · ${teams} 队 · ${size}v${size}`;
  return `${meta.label} · ${teams} 队`;
}

/** 赛事来源：官方自办 / 社区（申请通过或自助发布）。 */
export interface TournamentKindMeta {
  value: TournamentKind;
  label: string;
  tone: "ember" | "ion";
  hint: string;
}

export const TOURNAMENT_KINDS: readonly TournamentKindMeta[] = [
  {
    value: "official",
    label: "官方赛事",
    tone: "ember",
    hint: "ApexNexus 官方自办，积分与奖励由官方结算",
  },
  {
    value: "community",
    label: "社区赛事",
    tone: "ion",
    hint: "社区主办方申请或自助发布，规则由主办方设定",
  },
];

/** 未知来源按社区展示：宁可把官方赛标得低调，也不把社区赛冒充电官方。 */
export function normalizeTournamentKind(raw: unknown): TournamentKind {
  return String(raw ?? "").trim().toLowerCase() === "official" ? "official" : "community";
}

export function tournamentKindMeta(raw: unknown): TournamentKindMeta {
  const kind = normalizeTournamentKind(raw);
  return TOURNAMENT_KINDS.find((item) => item.value === kind) ?? TOURNAMENT_KINDS[1];
}

/** 后端给的中文名（kindLabel）优先，前端字典兜底。 */
export function tournamentKindLabel(raw: unknown, fallback?: string | null): string {
  return (fallback ?? "").trim() || tournamentKindMeta(raw).label;
}

export function tournamentKindTone(raw: unknown): "ember" | "ion" {
  return tournamentKindMeta(raw).tone;
}

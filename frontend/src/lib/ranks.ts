import type { RankTier } from "@/lib/types";

/**
 * 段位的展示字典（与后端 model.RankTier 一一对应）。
 *
 * 为什么集中在这里：段位名称 / 排序 / 配色会同时出现在个人资料、战队、
 * 报名表、选手卡片、后台用户列表五处；各写一份必然漂移。
 */
export interface RankMeta {
  value: RankTier;
  label: string;
  /** 一句话说明，用于下拉里的辅助文案。 */
  hint: string;
  /** 徽章配色（复用站点语义色，不写死十六进制）。 */
  tone: "muted" | "success" | "ion" | "flare" | "ember";
}

export const RANK_TIERS: readonly RankMeta[] = [
  { value: "rookie", label: "菜鸟", hint: "刚入坑，熟悉地图与枪械", tone: "muted" },
  { value: "bronze", label: "青铜", hint: "掌握基础运营", tone: "muted" },
  { value: "silver", label: "白银", hint: "能稳定进圈", tone: "success" },
  { value: "gold", label: "黄金", hint: "有固定三人队", tone: "success" },
  { value: "platinum", label: "铂金", hint: "熟悉转点与资源分配", tone: "ion" },
  { value: "diamond", label: "钻石", hint: "有赛事经验", tone: "ion" },
  { value: "master", label: "大师", hint: "高分段常客", tone: "flare" },
  { value: "predator", label: "猎杀", hint: "服务器前 750", tone: "ember" },
];

/** 八档枚举值（低 → 高），给表单 zod enum 与勋章墙用。 */
export const RANK_VALUES = RANK_TIERS.map((item) => item.value) as [
  RankTier,
  ...RankTier[],
];

/** 把任意值（后端枚举 / 中文名 / 旧文本）收敛成段位枚举；识别不了返回空串。 */
export function normalizeRank(raw: unknown): RankTier | "" {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  const lower = value.toLowerCase();
  const byValue = RANK_TIERS.find((item) => item.value === lower);
  if (byValue) return byValue.value;
  const byLabel = RANK_TIERS.find((item) => item.label === value);
  if (byLabel) return byLabel.value;
  // 兼容旧数据里的英文全称（"Apex Predator" / "Diamond"）。
  if (lower.includes("predator")) return "predator";
  if (lower.includes("master")) return "master";
  if (lower.includes("diamond")) return "diamond";
  if (lower.includes("platinum")) return "platinum";
  if (lower.includes("gold")) return "gold";
  if (lower.includes("silver")) return "silver";
  if (lower.includes("bronze")) return "bronze";
  if (lower.includes("rookie")) return "rookie";
  return "";
}

export function rankMeta(raw: unknown): RankMeta | null {
  const value = normalizeRank(raw);
  return RANK_TIERS.find((item) => item.value === value) ?? null;
}

export function rankLabel(raw: unknown): string {
  return rankMeta(raw)?.label ?? "未填写";
}

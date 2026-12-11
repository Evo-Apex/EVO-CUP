/**
 * 反馈类型字典：前台表单、成功回执、后台收件箱共用一份。
 *
 * 为什么单独立文件而不是继续塞在 schema.ts 里：类型字典会被「不含 Zod 依赖」
 * 的地方引用（后台徽章、回执页），混在 schema 里会让这些地方顺带打包校验器，
 * 也让「加一个类型要改三处」的老问题继续存在。
 */

/**
 * 四类反馈：举报开挂 / 炸鱼走同一个队列，只多一个 target 字段。
 * 顺序即前台 2x2 宫格里的展示顺序：报错 → 建议 → 举报 → 其他。
 */
export const FEEDBACK_TYPES = ["bug", "feature", "cheat", "other"] as const;

export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const FEEDBACK_TYPE_LABEL: Record<FeedbackType, string> = {
  bug: "Bug 故障",
  feature: "功能建议",
  cheat: "举报开挂/炸鱼",
  other: "体验 / 其他",
};

export const FEEDBACK_TYPE_HINT: Record<FeedbackType, string> = {
  bug: "报错、数据不对、点了没反应",
  feature: "想要的新功能、缺的筛选与视图",
  cheat: "写清被举报对象的 EA ID 或昵称",
  other: "用着别扭、文案拗口、说不清的那种",
};

/**
 * 后台徽章短标签：收件箱那一列只有 4rem 宽，
 * 长文案会把标题列挤成一条缝，所以这里单独给一份两字版。
 */
export const FEEDBACK_TYPE_BADGE: Record<FeedbackType, string> = {
  bug: "缺陷",
  feature: "需求",
  cheat: "举报",
  other: "其他",
};

/**
 * 后台徽章配色：举报用 flare 单独标出来，运营扫列表时先看见它。
 * 类型是 Badge 组件的 tone 子集，写窄一点，字典层不引入 UI 依赖。
 */
export const FEEDBACK_TYPE_TONE: Record<
  FeedbackType,
  "ember" | "flare" | "ion" | "muted"
> = {
  bug: "ember",
  feature: "ion",
  cheat: "flare",
  other: "muted",
};

/**
 * 运行时收窄：sessionStorage 里的回执是外部数据，JSON.parse 之后
 * 不能直接当 FeedbackType 用 —— 加了新类型后，老回执也不能读崩。
 */
export function isFeedbackType(value: unknown): value is FeedbackType {
  return typeof value === "string" && (FEEDBACK_TYPES as readonly string[]).includes(value);
}

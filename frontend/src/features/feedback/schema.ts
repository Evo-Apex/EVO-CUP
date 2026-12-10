import { z } from "zod";

/**
 * 反馈中心的表单契约：字段与后端 POST /api/feedback
 * {type,title,body,contact,page} 一一对应，登录是可选的。
 */

export const FEEDBACK_TYPES = ["bug", "feature", "other"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const FEEDBACK_TYPE_LABEL: Record<FeedbackType, string> = {
  bug: "Bug 故障",
  feature: "功能建议",
  other: "体验 / 其他",
};

export const FEEDBACK_TYPE_HINT: Record<FeedbackType, string> = {
  bug: "报错、数据不对、点了没反应",
  feature: "想要的新功能、缺的筛选与视图",
  other: "用着别扭、文案拗口、说不清的那种",
};

/** 校验界限：标题 4-80，正文 10-2000，联系方式与页面路径只是上限。 */
export const FEEDBACK_LIMITS = {
  titleMin: 4,
  titleMax: 80,
  bodyMin: 10,
  bodyMax: 2000,
  contactMax: 120,
  pageMax: 200,
} as const;

export const feedbackSchema = z.object({
  type: z.enum(FEEDBACK_TYPES),
  title: z
    .string()
    .trim()
    .min(FEEDBACK_LIMITS.titleMin, `标题至少 ${FEEDBACK_LIMITS.titleMin} 个字，例如「报名页提交后状态没刷新」`)
    .max(FEEDBACK_LIMITS.titleMax, `标题最多 ${FEEDBACK_LIMITS.titleMax} 个字`),
  body: z
    .string()
    .trim()
    .min(FEEDBACK_LIMITS.bodyMin, `正文至少 ${FEEDBACK_LIMITS.bodyMin} 个字，写清操作步骤与预期`)
    .max(FEEDBACK_LIMITS.bodyMax, `正文最多 ${FEEDBACK_LIMITS.bodyMax} 个字`),
  contact: z.string().trim().max(FEEDBACK_LIMITS.contactMax, `联系方式最多 ${FEEDBACK_LIMITS.contactMax} 个字`),
  page: z.string().trim().max(FEEDBACK_LIMITS.pageMax, `页面路径最多 ${FEEDBACK_LIMITS.pageMax} 个字`),
});

export type FeedbackValues = z.infer<typeof feedbackSchema>;

/**
 * 默认值：类型默认 Bug（最常见），页面路径自动带入当前路由，
 * 登录用户顺手把他的邮箱填进联系方式（可改可清空）。
 */
export function defaultFeedbackValues(page: string, contact = ""): FeedbackValues {
  return {
    type: "bug",
    title: "",
    body: "",
    contact,
    page,
  };
}

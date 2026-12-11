import { z } from "zod";

import { FEEDBACK_TYPES } from "./meta";

/**
 * 反馈中心的表单契约：字段与后端 POST /api/feedback
 * {type,target,title,body,contact,page} 一一对应，登录是可选的。
 *
 * 类型字典放在 ./meta 里共用，这里只保留「校验」职责；
 * 为了不拆散原有调用点（FeedbackSuccess 等），把字典再导出一次。
 */
export {
  FEEDBACK_TYPES,
  FEEDBACK_TYPE_BADGE,
  FEEDBACK_TYPE_HINT,
  FEEDBACK_TYPE_LABEL,
  FEEDBACK_TYPE_TONE,
  isFeedbackType,
  type FeedbackType,
} from "./meta";

/** 校验界限：标题 4-80，正文 10-2000，联系方式与页面路径只是上限。 */
export const FEEDBACK_LIMITS = {
  titleMin: 4,
  titleMax: 80,
  bodyMin: 10,
  bodyMax: 2000,
  contactMax: 120,
  pageMax: 200,
  /** 被举报对象（EA ID / 昵称）：与后端 feedbackTargetMax 对齐。 */
  targetMax: 200,
} as const;

export const feedbackSchema = z
  .object({
    type: z.enum(FEEDBACK_TYPES),
    /**
     * 只有 type=cheat 才要求填写；其它类型保持空串提交也无妨，
     * 所以「必填」放在 superRefine 里按类型判断，而不是 z.string().min(1)。
     */
    target: z
      .string()
      .trim()
      .max(FEEDBACK_LIMITS.targetMax, `被举报对象最多 ${FEEDBACK_LIMITS.targetMax} 个字`),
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
  })
  .superRefine((values, ctx) => {
    // 举报没有对象就无从受理，后端也会 400；在前端先拦住并给出可读提示。
    if (values.type !== "cheat") return;
    if (values.target.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["target"],
        message: "举报需填写被举报对象（EA ID / 昵称）",
      });
    }
  });

export type FeedbackValues = z.infer<typeof feedbackSchema>;

/**
 * 默认值：类型默认 Bug（最常见），页面路径自动带入当前路由，
 * 登录用户顺手把他的邮箱填进联系方式（可改可清空）。
 * target 默认空串：只有切到「举报」时才会被校验与提交。
 */
export function defaultFeedbackValues(page: string, contact = ""): FeedbackValues {
  return {
    type: "bug",
    target: "",
    title: "",
    body: "",
    contact,
    page,
  };
}

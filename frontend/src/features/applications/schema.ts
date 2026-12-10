import { z } from "zod";

import {
  APPLICATION_MAX_TEAMS_MAX,
  APPLICATION_MAX_TEAMS_MIN,
} from "./meta";

/** 计划开赛时间至少要晚于「现在 + 10 分钟」，与后端 applicationLeadTime 对齐。 */
const LEAD_MINUTES = 10;

export const applicationSchema = z.object({
  title: z
    .string()
    .trim()
    .min(4, "标题至少 4 个字符")
    .max(120, "标题最多 120 个字符"),
  description: z
    .string()
    .trim()
    .min(1, "请填写办赛说明")
    .max(2000, "说明最多 2000 个字符"),
  format: z.enum(["points", "match_point"]),
  maxTeams: z
    .number({ invalid_type_error: "请填写队伍上限" })
    .int("队伍上限需为整数")
    .min(APPLICATION_MAX_TEAMS_MIN, `最少 ${APPLICATION_MAX_TEAMS_MIN} 支队`)
    .max(APPLICATION_MAX_TEAMS_MAX, `最多 ${APPLICATION_MAX_TEAMS_MAX} 支队`),
  scheduledAt: z
    .string()
    .min(1, "请选择计划开赛时间")
    .refine(
      (value) => {
        const ts = new Date(value).getTime();
        return Number.isFinite(ts) && ts > Date.now() + LEAD_MINUTES * 60 * 1000;
      },
      `计划开赛时间至少要在 ${LEAD_MINUTES} 分钟之后`,
    ),
  contact: z
    .string()
    .trim()
    .min(1, "请填写联系方式")
    .max(160, "联系方式最多 160 个字符"),
});

export type ApplicationFormValues = z.infer<typeof applicationSchema>;

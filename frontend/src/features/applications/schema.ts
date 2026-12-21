import { z } from "zod";

import {
  APPLICATION_MAX_TEAMS_MAX,
  APPLICATION_MAX_TEAMS_MIN,
  tournamentModeLabel,
  tournamentModeTeamCap,
} from "./meta";

/** 计划开赛时间至少要晚于「现在 + 10 分钟」，与后端 applicationLeadTime 对齐。 */
const LEAD_MINUTES = 10;

const baseSchema = z.object({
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
  /** 赛制（波 P11）：申请入口只有娱乐 / 竞技场，固定常规积分制。 */
  format: z.enum(["points", "match_point"]),
  /**
   * 比赛模式（波 P11）：申请入口只开放娱乐 / 竞技场——大逃杀由官方后台建，
   * 队长申请的是轻量赛制。默认娱乐赛。
   */
  mode: z.enum(["casual", "arena"]),
  /** 地图（波 P10）：模式白名单里的 id，空串 = 不选。 */
  map: z.string().max(48, "地图 id 最多 48 个字符"),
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

/**
 * 队伍上限的上限由模式决定（竞技场 2 / 娱乐 4 / 大逃杀 20）。
 * 为什么不用动态 z.number().max()：max 在 schema 构建时就固定了，
 * 而这里要随用户选的模式变化，只能放到 superRefine 里按值校验，
 * 并且把报错挂回 maxTeams 字段，让错误显示在输入框下面。
 */
export const applicationSchema = baseSchema.superRefine((values, ctx) => {
  const cap = tournamentModeTeamCap(values.mode);
  if (values.maxTeams > cap) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxTeams"],
      message: `${tournamentModeLabel(values.mode)}最多 ${cap} 支队`,
    });
  }
});

export type ApplicationFormValues = z.infer<typeof applicationSchema>;

/** 社区办赛申请（TournamentApplication）的前端类型契约。 */

export type ApplicationFormat = "points" | "match_point";
export type ApplicationStatus = "pending" | "approved" | "rejected";

export interface TournamentApplicationView {
  id: string;
  applicantId: string;
  title: string;
  description: string;
  format: ApplicationFormat;
  maxTeams: number;
  scheduledAt: string;
  contact: string;
  status: ApplicationStatus;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateApplicationInput {
  title: string;
  description: string;
  format: ApplicationFormat;
  maxTeams: number;
  /** ISO8601（RFC3339），由 datetime-local 本地时间转换而来。 */
  scheduledAt: string;
  contact: string;
  /** 地图 id（波 P10）：模式白名单里的值，空串 = 不选。 */
  map?: string;
  mode?: string;
}

export interface ReviewApplicationResult {
  application: TournamentApplicationView;
  /** 通过时后端自动创建的 draft 赛事 id；拒绝时为空串。 */
  tournamentId: string;
}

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
export const APPLICATION_DEFAULT_MAX_TEAMS = 20;

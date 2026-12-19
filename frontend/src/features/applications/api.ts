import { api } from "@/lib/api";

import type {
  ApplicationStatus,
  CreateApplicationInput,
  ReviewApplicationResult,
  TournamentApplicationView,
} from "./types";

/**
 * 办赛申请接口层：
 * POST  /api/tournament-applications              → TournamentApplicationView（201）
 * GET   /api/me/tournament-applications           → {items}
 * GET   /api/admin/tournament-applications?status → {items}
 * PATCH /api/admin/tournament-applications/:id    → {application, tournamentId}
 */

export type ApplicationAdminFilter = ApplicationStatus | "all";

export const applicationKeys = {
  all: ["tournament-applications"] as const,
  mine: () => ["tournament-applications", "mine"] as const,
  admin: (status: ApplicationAdminFilter) =>
    ["tournament-applications", "admin", status] as const,
};

export function fetchMyApplications(): Promise<{ items: TournamentApplicationView[] }> {
  return api.get<{ items: TournamentApplicationView[] }>("/me/tournament-applications");
}

export function createApplication(
  input: CreateApplicationInput,
): Promise<TournamentApplicationView> {
  return api.post<TournamentApplicationView>("/tournament-applications", input);
}

export function fetchAdminApplications(
  status: ApplicationAdminFilter,
): Promise<{ items: TournamentApplicationView[] }> {
  const search = status === "all" ? "" : `?status=${encodeURIComponent(status)}`;
  return api.get<{ items: TournamentApplicationView[] }>(
    `/admin/tournament-applications${search}`,
  );
}

export function reviewApplication(
  id: string,
  status: Exclude<ApplicationStatus, "pending">,
  reviewNote: string,
): Promise<ReviewApplicationResult> {
  return api.patch<ReviewApplicationResult>(
    `/admin/tournament-applications/${encodeURIComponent(id)}`,
    { status, reviewNote },
  );
}

/** 波 P11：批量同意 / 拒绝（逐条走单条审核同一套闸）。 */
export function bulkReviewApplications(
  ids: string[],
  status: Exclude<ApplicationStatus, "pending">,
  reviewNote: string,
): Promise<{ reviewed: number; failed: Record<string, string> }> {
  return api.post("/admin/tournament-applications/bulk-review", {
    ids,
    status,
    reviewNote,
  });
}

/** 波 P11：批量删除申请记录（删记录不删已落地的赛事）。 */
export function bulkDeleteApplications(
  ids: string[],
): Promise<{ deleted: number; failed: Record<string, string> }> {
  return api.post("/admin/tournament-applications/bulk-delete", { ids });
}

/** 波 P11：删除单条申请记录。 */
export function deleteApplication(id: string): Promise<{ deleted: string }> {
  return api.del<{ deleted: string }>(
    `/admin/tournament-applications/${encodeURIComponent(id)}`,
  );
}

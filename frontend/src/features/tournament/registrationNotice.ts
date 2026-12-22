import type { TournamentView } from "@/lib/types";

type Registration = {
  status: string;
  reviewStatus?: string;
  reviewNote?: string;
  solo?: boolean;
};

export function registrationOpen(tournament: TournamentView) {
  return tournament.status === "registering" && Date.now() < Date.parse(tournament.registrationClosesAt);
}

// 移出、取消资格优先于历史审核记录。报名详情和「参与的赛事」共用提示。
export function registrationNotice(row: Registration, tournament: TournamentView) {
  const note = row.reviewNote?.trim();
  const open = registrationOpen(tournament);
  const actor = row.solo ? "本人" : "队长";
  if (row.status === "disqualified") {
    return {
      label: "已取消参赛资格",
      tone: "danger",
      reason: `取消资格原因：${note || "未记录，请联系赛事组。"}`,
      detail: "本场赛事不可重新报名。如有疑问，请联系赛事组。",
      action: null,
    } as const;
  }
  if (row.status === "withdrawn") {
    return {
      label: "已移出报名",
      tone: "muted",
      reason: note ? `移出原因：${note}` : "",
      detail: open ? `报名记录已保留，${actor}可在截止前重新报名。` : "报名记录已保留，当前报名已关闭。",
      action: open ? "重新报名" : null,
    } as const;
  }
  if (row.reviewStatus === "rejected" || row.reviewStatus === "info_requested") {
    return {
      label: "退回修改",
      tone: "warning",
      reason: `退回原因：${note || "未记录，请联系赛事组。"}`,
      detail: open ? `请${actor}按要求修改资料，在报名截止前重新提交。` : "当前报名已关闭，无法重新提交。",
      action: open ? "重新提交报名" : null,
    } as const;
  }
  return null;
}

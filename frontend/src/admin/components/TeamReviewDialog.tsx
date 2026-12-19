import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, MessageSquareText, XCircle } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label, Textarea } from "@/components/ui/form";
import { api } from "@/lib/api";
import { formatDateTime, regStatusLabel } from "@/lib/format";
import type { RegistrationRosterEntry, TeamView } from "@/lib/types";

import { ImageLightbox } from "./ImageLightbox";

/**
 * 报名审核弹窗（波 L）：赛事战队管理里点「审核」开的那一层。
 *
 * UI 口径复用选手审核（PlayerVerificationPanel）那一套：上面是队伍与材料
 * （段位截图 / 赛季徽章 / 阵容段位 / 缺项清单），下面备注 + 三个动作。
 * 动作走后台报名动作端点（review-approve / review-reject / review-request-info），
 * 与批量审核同一条服务路径，不另开口径。
 */

/** 审核状态 → 中文与配色：列表徽章、档案弹窗、审核弹窗共用一份。 */
export const REVIEW_LABELS: Record<string, string> = {
  pending: "待审核",
  approved: "审核通过",
  rejected: "已驳回",
  info_requested: "待补充",
};

export const REVIEW_TONES: Record<string, "muted" | "success" | "ion" | "danger" | "warning"> = {
  pending: "ion",
  approved: "success",
  rejected: "danger",
  info_requested: "warning",
};

/** 审核徽章：空串（本场没开审核闸）显示破折号，不糊一个假状态。 */
export function ReviewBadge({ status }: { status?: string }) {
  if (!status) return <Badge tone="muted">—</Badge>;
  return <Badge tone={REVIEW_TONES[status] ?? "muted"}>{REVIEW_LABELS[status] ?? status}</Badge>;
}

/** 审核弹窗需要的行字段：面板的 ManageRegRow 结构兼容，直接传。 */
export interface ReviewRegRow {
  id: string;
  status: string;
  slot?: string;
  createdAt: string;
  contactQq?: string;
  lastRankScreenshotUrl?: string;
  seasonBadges?: string[];
  roster?: RegistrationRosterEntry[];
  reviewStatus?: string;
  reviewNote?: string;
  reviewedAt?: string | null;
  team: { id: string; name: string; tag: string; logoUrl: string } | null;
}

/** 备注上限：与后端 registrationActionNoteMax 一致。 */
const NOTE_MAX = 120;

const ACTION_TOAST: Record<string, string> = {
  "review-approve": "审核通过，队伍进入参赛名单",
  "review-reject": "审核驳回，名额已释放",
  "review-request-info": "已要求队长补充材料",
};

export function TeamReviewDialog({
  row,
  team,
  tournamentTitle,
  open,
  onOpenChange,
  onDone,
}: {
  row: ReviewRegRow | null;
  team: TeamView | null;
  tournamentTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (vars: { action: string }) =>
      api.post<unknown>(`/admin/registrations/${encodeURIComponent(row?.id ?? "")}/actions`, {
        action: vars.action,
        note: note.trim(),
      }),
    onSuccess: (_data, vars) => {
      toast.success(ACTION_TOAST[vars.action] ?? "审核动作已执行");
      setNote("");
      onOpenChange(false);
      onDone();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const roster = row?.roster ?? [];
  // 缺项清单：与选手审核行的「缺项」列同口径，少什么列什么。
  const missing: string[] = [];
  if (!row?.lastRankScreenshotUrl) missing.push("队伍段位截图");
  const noShotCount = roster.filter((entry) => !entry.rankScreenshotUrl).length;
  if (noShotCount > 0) missing.push(`${noShotCount} 人段位截图`);
  if (!row?.contactQq) missing.push("联系 QQ");

  // 材料图：队伍段位截图 + 每位队员的段位截图 + 赛季徽章，点开放灯箱。
  const shots: { url: string; label: string }[] = [];
  if (row?.lastRankScreenshotUrl) shots.push({ url: row.lastRankScreenshotUrl, label: "队伍段位截图" });
  for (const entry of roster) {
    if (entry.rankScreenshotUrl) {
      shots.push({ url: entry.rankScreenshotUrl, label: entry.nickname || entry.userId || "队员" });
    }
  }
  for (const badge of row?.seasonBadges ?? []) {
    shots.push({ url: badge, label: "赛季徽章" });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setNote("");
        onOpenChange(next);
      }}
      title="报名审核"
      description={row?.team ? `${row.team.name}${row.team.tag ? ` · ${row.team.tag}` : ""}${tournamentTitle ? ` · ${tournamentTitle}` : ""}` : undefined}
      className="max-w-2xl"
    >
      {row ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <TeamLogo src={team?.logoUrl ?? row.team?.logoUrl} name={row.team?.name ?? ""} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-display text-[15px] font-semibold text-ink">{row.team?.name ?? "——"}</span>
                {row.team?.tag ? (
                  <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{row.team.tag}</span>
                ) : null}
                <Badge tone={row.slot === "substitute" ? "flare" : "muted"}>
                  {row.slot === "substitute" ? "替补席" : "正赛席"}
                </Badge>
                <Badge tone="muted">{regStatusLabel(row.status)}</Badge>
                <ReviewBadge status={row.reviewStatus} />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                <span>联系 QQ {row.contactQq || "——"}</span>
                <span>· 报名于 {formatDateTime(row.createdAt)}</span>
                {row.reviewedAt ? <span>· 上次审核 {formatDateTime(row.reviewedAt)}</span> : null}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {missing.length === 0 ? (
                  <Badge tone="success">缺项 齐全</Badge>
                ) : (
                  missing.map((item) => (
                    <Badge key={item} tone="ember">
                      缺 {item}
                    </Badge>
                  ))
                )}
              </div>
              {row.reviewNote ? (
                <p className="mt-1.5 border border-line/70 bg-void/30 px-2.5 py-1.5 text-[12px] leading-5 text-muted">
                  上次审核备注：{row.reviewNote}
                </p>
              ) : null}
            </div>
          </div>

          {shots.length > 0 ? (
            <div>
              <Label>报名材料（{shots.length} 张）</Label>
              <div className="mt-1.5 grid grid-cols-4 gap-2">
                {shots.map((shot) => (
                  <button
                    key={shot.url + shot.label}
                    type="button"
                    title={shot.label}
                    onClick={() => setLightboxUrl(shot.url)}
                    className="border border-line/70 bg-void/40 p-1 transition hover:border-ember/60"
                  >
                    <img src={shot.url} alt={shot.label} className="h-16 w-full object-cover" />
                    <span className="mt-1 block truncate font-mono text-[10px] text-muted">{shot.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="border border-ember/30 bg-ember/[0.06] px-3 py-2 text-xs leading-relaxed text-ember">
              这条报名没带任何截图材料，低段位赛建议要求补充。
            </p>
          )}

          {roster.length > 0 ? (
            <div>
              <Label>上场阵容与段位</Label>
              <ul className="mt-1.5 divide-y divide-line/60 border border-line/70 bg-void/30">
                {roster.map((entry, index) => (
                  <li key={`${entry.userId ?? index}`} className="flex items-center gap-2 px-2.5 py-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                      {entry.nickname || entry.userId || "——"}
                      {entry.mercenary ? (
                        <span className="ml-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-flare">雇佣兵</span>
                      ) : null}
                    </span>
                    <span className="font-mono text-[11px] text-muted">{entry.eaId || "——"}</span>
                    <span className="w-24 truncate text-right font-mono text-[11px] text-muted">
                      {entry.bestRankTier || entry.rankTier || "——"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div>
            <Label htmlFor="review-note">审核备注（要求补充时必填，随通知发给队长）</Label>
            <Textarea
              id="review-note"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value.slice(0, NOTE_MAX))}
              placeholder="例：补一张带 ID 的段位截图 / 阵容第 3 人 EA ID 与战队不符"
            />
            <p className="mt-1 text-right font-mono text-[11px] tabular-nums text-muted">
              {note.length} / {NOTE_MAX}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line/60 pt-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5"
              disabled={mutation.isPending || note.trim().length === 0}
              title={note.trim().length === 0 ? "先写备注告诉队长补什么" : "要求补充材料"}
              onClick={() => mutation.mutate({ action: "review-request-info" })}
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              要求补充
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5 text-ember"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate({ action: "review-reject" })}
            >
              <XCircle className="h-3.5 w-3.5" />
              驳回
            </Button>
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate({ action: "review-approve" })}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              通过审核
            </Button>
          </div>
        </div>
      ) : (
        <p className="py-4 text-[12px] text-muted">报名数据加载中…</p>
      )}

      <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
    </Dialog>
  );
}
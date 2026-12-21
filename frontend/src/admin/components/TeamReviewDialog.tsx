import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, MessageSquareText, UserMinus, XCircle } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label, Textarea } from "@/components/ui/form";
import { api } from "@/lib/api";
import { formatDateTime, regStatusLabel } from "@/lib/format";
import type { RegistrationRosterEntry, RosterVerifyBrief, TeamView, VerifyStatus } from "@/lib/types";

import { ScreenshotThumb, ScreenshotZoom } from "./PlayerVerificationPanel";
import type { ShotPreview } from "./PlayerVerificationPanel";
import { TeamStatsPanel } from "./TeamStatsPanel";
import { VerifyBadge } from "./verifyStatus";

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
  /** 审核材料源（波 L2）：后端随报名行摊平好验证资料快照。 */
  rosterVerifications?: RosterVerifyBrief[];
  team: { id: string; name: string; tag: string; logoUrl: string } | null;
}

/** 备注上限：与后端 registrationActionNoteMax 一致。 */
const NOTE_MAX = 120;

const ACTION_TOAST: Record<string, string> = {
  "review-approve": "审核通过，队伍进入参赛名单",
  "review-reject": "审核驳回，席位保留，队长补齐材料后可重交",
  "review-request-info": "已要求队长补充材料",
};

export function TeamReviewDialog({
  row,
  team,
  tournamentTitle,
  tournamentId,
  open,
  onOpenChange,
  onDone,
}: {
  row: ReviewRegRow | null;
  team: TeamView | null;
  tournamentTitle: string;
  /** 波 P16：赛事 id，战绩面板按它 + 战队 id 拉逐局与个人数据。 */
  tournamentId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [zoom, setZoom] = useState<ShotPreview | null>(null);
  // 移出报名的二次确认（波 M4）：释放席位但保留行与历史，动作端点同审核。
  const [armedRemove, setArmedRemove] = useState(false);

  useEffect(() => {
    setArmedRemove(false);
  }, [row?.id, open]);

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

  // 移出报名·留行（波 M4）：释放席位、候补递补，行与历史保留；与审核同端点。
  // 备注（波 M5）跟着一起送：后端写 review_note + 判罚账本 + 通知三处都带。
  const removeMutation = useMutation({
    mutationFn: () =>
      api.post<unknown>(`/admin/registrations/${encodeURIComponent(row?.id ?? "")}/actions`, {
        action: "withdraw",
        note: note.trim(),
      }),
    onSuccess: () => {
      toast.success("已移出报名，席位释放，行与历史保留");
      setArmedRemove(false);
      onOpenChange(false);
      onDone();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });
  // 材料源（波 L2）：每位上场队员的验证资料快照（两张截图 + 缺项），
  // 与审核管理同一套算法；旧行没有 rosterVerifications 时按阵容快照兜底。
  const verifications: RosterVerifyBrief[] = row?.rosterVerifications?.length
    ? row.rosterVerifications
    : (row?.roster ?? []).map((entry) => ({
        userId: entry.userId ?? "",
        username: "",
        nickname: entry.nickname,
        qq: "",
        eaId: entry.eaId,
        avatarUrl: "",
        rankTier: entry.rankTier ?? "",
        rankTierLabel: "",
        rankScreenshotUrl: entry.rankScreenshotUrl,
        historyRankScreenshotUrl: "",
        verifyStatus: "",
        verifyNote: "",
        missingFields: [],
        mercenary: entry.mercenary,
      }));
  // 头部缺项徽章：把每个人的缺项去重后摆一行，和审核队列「缺项」列同口径。
  const missingAll = [...new Set(verifications.flatMap((member) => member.missingFields ?? []))];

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
                {missingAll.length === 0 ? (
                  <Badge tone="success">缺项 齐全</Badge>
                ) : (
                  missingAll.map((item) => (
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

          <div>
            <Label>
              上场名单（{verifications.length} 人
              {verifications.filter((member) => member.mercenary).length > 0
                ? ` · 含 ${verifications.filter((member) => member.mercenary).length} 名雇佣兵`
                : ""}{" "}
              · 截图点开放大）
            </Label>
            <ul className="mt-1.5 divide-y divide-line/60 border border-line/70 bg-void/30">
              {verifications.map((member, index) => {
                const name = member.nickname || member.username || "——";
                return (
                  <li
                    key={member.userId || index}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 px-2.5 py-2"
                  >
                    <TeamLogo src={member.avatarUrl} name={name} size="xs" />
                    <span className="w-40 min-w-0">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-[12px] font-medium text-ink">{name}</span>
                        {member.mercenary ? (
                          <Badge
                            tone="flare"
                            title="雇佣兵临时补位，不占本队固定名额"
                            className="shrink-0"
                          >
                            雇佣兵
                          </Badge>
                        ) : null}
                      </span>
                      <span className="block truncate font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                        {member.username || member.userId.slice(0, 8) || "——"}
                      </span>
                    </span>
                    <span className="w-24 truncate font-mono text-[11px] text-muted" title={member.eaId}>
                      {member.eaId || "——"}
                    </span>
                    <span className="w-20 truncate font-mono text-[11px] text-muted">{member.qq || "——"}</span>
                    <span className="flex items-center gap-1.5">
                      <ScreenshotThumb
                        src={member.rankScreenshotUrl}
                        label="上赛季排位截图"
                        onOpen={() =>
                          setZoom({
                            src: (member.rankScreenshotUrl ?? "").trim(),
                            title: `${name} · 上赛季排位截图`,
                          })
                        }
                      />
                      <ScreenshotThumb
                        src={member.historyRankScreenshotUrl}
                        label="历史段位截图"
                        onOpen={() =>
                          setZoom({
                            src: (member.historyRankScreenshotUrl ?? "").trim(),
                            title: `${name} · 历史段位截图`,
                          })
                        }
                      />
                    </span>
                    {(member.missingFields ?? []).length === 0 ? (
                      <Badge tone="success">齐全</Badge>
                    ) : (
                      <span
                        className="font-mono text-[11px] text-ember"
                        title={`还缺：${member.missingFields.join("、")}`}
                      >
                        缺 {member.missingFields.length} 项
                      </span>
                    )}
                    {member.verifyStatus ? (
                      <VerifyBadge status={member.verifyStatus as VerifyStatus} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* 波 P16：审核材料下面直接摆战绩——逐局成绩 + 每位队员的出场 / 传奇 / 个人累计。 */}
          <TeamStatsPanel tournamentId={tournamentId} teamId={team?.id ?? null} />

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
            {row && row.status !== "withdrawn" && row.status !== "disqualified" ? (
              armedRemove ? (
                <span className="inline-flex items-center gap-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="gap-1.5 text-ember"
                    disabled={removeMutation.isPending}
                    title="释放席位、候补递补，行与历史保留"
                    onClick={() => removeMutation.mutate()}
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                    确认移出
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={removeMutation.isPending}
                    onClick={() => setArmedRemove(false)}
                  >
                    取消
                  </Button>
                </span>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="gap-1.5 text-ember"
                  title="移出报名：释放席位、行与历史保留（驳回不释放席位，要放席位走这里）"
                  onClick={() => setArmedRemove(true)}
                >
                  <UserMinus className="h-3.5 w-3.5" />
                  移出报名
                </Button>
              )
            ) : null}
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

      <ScreenshotZoom image={zoom} onClose={() => setZoom(null)} />
    </Dialog>
  );
}
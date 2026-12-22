import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { TeamLogo } from "@/components/hud";
import { Dialog } from "@/components/ui/dialog";
import { formatDateTime, thumbUrl } from "@/lib/format";
import { regStatusLabel } from "@/lib/format";
import type { RosterVerifyBrief, TeamView } from "@/lib/types";

import { EmptyBlock, Meta, TD, TH, THead, TR, TableWrap } from "./AdminKit";
import { ImageLightbox } from "./ImageLightbox";
import { ReviewBadge } from "./TeamReviewDialog";
import { TeamStatsPanel } from "./TeamStatsPanel";

/**
 * 战队档案弹窗：赛事战队管理里点队名开的那一层。
 *
 * 队伍数据由面板一次拉全 200 支后传进来（不二次请求），这里只负责摆：
 * 头部 logo / 审核与冻结状态 / 简介，中间本场赛事的报名口径，
 * 下面成员表（角色 / 段位 / EA ID / 入队时间）。
 */

const ROLE_LABELS: Record<string, string> = {
  captain: "队长",
  member: "队员",
  sub: "替补",
};

const VERIFY_LABELS: Record<string, string> = {
  none: "未审核",
  approved: "审核通过",
  pending: "待审核",
  rejected: "已驳回",
};

const VERIFY_TONES: Record<string, "muted" | "success" | "ion" | "danger"> = {
  none: "muted",
  approved: "success",
  pending: "ion",
  rejected: "danger",
};

/** 零值时间兜底：0001-01-01 这种占位创建时间显示成破折号，不糊一脸日期。 */
function formatStableDate(value: string | null | undefined): string {
  if (!value) return "——";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.getFullYear() <= 1900) return "——";
  return formatDateTime(value);
}

export function TeamDossierDialog({
  team,
  reg,
  tournamentId,
  open,
  onOpenChange,
}: {
  team: TeamView | null;
  /** 波 P16：赛事 id，战绩面板按它 + 战队 id 拉逐局与个人数据。 */
  tournamentId?: string | null;
  reg?: {
    status: string;
    contactQq?: string;
    createdAt: string;
    lastRankScreenshotUrl?: string;
    seasonBadges?: string[];
    roster?: {
      userId?: string;
      nickname?: string;
      rankScreenshotUrl?: string;
      eaId?: string;
      rankTier?: string;
      /** 波 P18：雇佣兵临时补位——成员表里和固定队员分开标。 */
      mercenary?: boolean;
    }[];
    reviewStatus?: string;
    reviewNote?: string;
    reviewedAt?: string | null;
    /** 审核材料源（波 L2）：队员验证资料快照，档案里直接摆两张截图。 */
    rosterVerifications?: RosterVerifyBrief[];
  } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const captain = team?.members.find((member) => member.userId === team.captainId) ?? null;
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // 报名截图（波 L2 换源）：每位上场队员的验证资料两张图，与审核弹窗同口径。
  const shots: { url: string; label: string }[] = [];
  for (const member of reg?.rosterVerifications ?? []) {
    const name = member.nickname || member.username || "队员";
    const suffix = member.mercenary ? " · 雇佣兵" : "";
    if (member.rankScreenshotUrl) {
      shots.push({ url: member.rankScreenshotUrl, label: `${name}${suffix} · 上赛季排位` });
    }
    if (member.historyRankScreenshotUrl) {
      shots.push({ url: member.historyRankScreenshotUrl, label: `${name}${suffix} · 历史段位` });
    }
  }

  // 波 P18：成员表 = 固定队员 + 本场报名的雇佣兵。雇佣兵不是战队成员（是合同），
  // 但报名阵容里有他，档案里就该看得见、且标成「雇佣兵」而不是混进队员。
  const mercRows = (reg?.roster ?? [])
    .filter((entry) => entry.mercenary)
    .map((entry) => ({
      key: `merc-${entry.userId ?? entry.nickname}`,
      name: entry.nickname || "——",
      username: "",
      avatarUrl: "",
      roleLabel: "雇佣兵",
      roleTone: "flare" as const,
      rankLabel: entry.rankTier || "——",
      eaId: entry.eaId || "——",
      joinedAt: null as string | null,
    }));
  const memberRows = (team?.members ?? []).map((member) => ({
    key: member.userId,
    name: member.nickname || member.username,
    username: member.nickname && member.nickname !== member.username ? member.username : "",
    avatarUrl: member.avatarUrl,
    roleLabel: ROLE_LABELS[member.role] ?? member.role,
    roleTone: member.role === "captain" ? ("flare" as const) : ("muted" as const),
    rankLabel: member.rankTierLabel || member.rankTier || "——",
    eaId: member.eaId || "——",
    joinedAt: member.joinedAt,
  }));
  const rosterRows = [...memberRows, ...mercRows];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="战队档案"
      description={team ? `${team.name}${team.tag ? ` · ${team.tag}` : ""}` : undefined}
      className="max-w-2xl"
    >
      {team ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <TeamLogo src={team.logoUrl} name={team.name} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-display text-[15px] font-semibold text-ink">{team.name}</span>
                {team.tag ? (
                  <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                    {team.tag}
                  </span>
                ) : null}
                {team.status === "suspended" ? (
                  <Badge tone="danger" title={team.suspendedAt ? `停用于 ${formatDateTime(team.suspendedAt)}` : undefined}>
                    冻结
                  </Badge>
                ) : (
                  <Badge tone="muted">启用</Badge>
                )}
                {team.verifyStatus ? (
                  <Badge tone={VERIFY_TONES[team.verifyStatus] ?? "muted"}>
                    {VERIFY_LABELS[team.verifyStatus] ?? team.verifyStatus}
                  </Badge>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                <span>成员 {team.memberCount} 人</span>
                {captain ? <span>· 队长 {captain.username}</span> : null}
                {team.elo && team.elo.rank > 0 ? (
                  <span>· ELO {team.elo.average}（#{team.elo.rank}）</span>
                ) : null}
                <span>· 创建 {formatStableDate(team.createdAt)}</span>
              </div>
              {team.description ? (
                <p className="mt-1.5 text-[12px] leading-5 text-muted">{team.description}</p>
              ) : null}
            </div>
          </div>

          {reg ? (
            <div className="space-y-1.5 border border-line/70 bg-void/30 px-3 py-2">
              <Meta>
                本场报名：{regStatusLabel(reg.status)}
                {reg.contactQq ? ` · 联系 QQ ${reg.contactQq}` : ""} · 报名于{" "}
                {formatDateTime(reg.createdAt)}
              </Meta>
              {reg.reviewStatus && reg.status !== "withdrawn" && reg.status !== "disqualified" ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ReviewBadge status={reg.reviewStatus} />
                  {reg.reviewedAt ? (
                    <span className="font-mono text-[11px] tabular-nums text-muted">
                      审核于 {formatDateTime(reg.reviewedAt)}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {reg.reviewNote ? (
                <p className="text-[12px] leading-5 text-muted">处理说明：{reg.reviewNote}</p>
              ) : null}
            </div>
          ) : null}

          {shots.length > 0 ? (
            <div>
              <Meta>队员验证截图（{shots.length}）</Meta>
              <div className="mt-1.5 grid grid-cols-4 gap-2">
                {shots.map((shot) => (
                  <button
                    key={shot.url + shot.label}
                    type="button"
                    title={shot.label}
                    onClick={() => setLightboxUrl(shot.url)}
                    className="border border-line/70 bg-void/40 p-1 transition hover:border-ember/60"
                  >
                    <img
                        src={thumbUrl(shot.url)}
                        alt={shot.label}
                        onError={(event) => {
                          const el = event.currentTarget;
                          if (el.dataset.thumbFallback !== shot.url) {
                            el.dataset.thumbFallback = shot.url;
                            el.src = shot.url;
                          }
                        }}
                        className="h-16 w-full object-cover"
                      />
                    <span className="mt-1 block truncate font-mono text-[10px] text-muted">
                      {shot.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <TableWrap>
            <table className="w-full">
              <THead>
                <TH className="w-[34%]">成员</TH>
                <TH className="w-[14%]">角色</TH>
                <TH className="w-[18%]">段位</TH>
                <TH className="w-[20%]">EA ID</TH>
                <TH className="w-[14%]">加入</TH>
              </THead>
              <tbody>
                {rosterRows.length === 0 ? (
                  <TR>
                    <TD colSpan={5}>
                      <EmptyBlock title="还没有成员" hint="转会或邀请通过后名单会出现在这里" />
                    </TD>
                  </TR>
                ) : (
                  rosterRows.map((row) => (
                    <TR key={row.key}>
                      <TD>
                        <div className="flex items-center gap-2">
                          <TeamLogo src={row.avatarUrl} name={row.name} size="xs" />
                          <span className="min-w-0 truncate text-[12px] text-ink">
                            {row.name}
                            {row.username ? (
                              <span className="ml-1.5 font-mono text-[11px] text-muted">
                                {row.username}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      </TD>
                      <TD>
                        <Badge tone={row.roleTone}>{row.roleLabel}</Badge>
                      </TD>
                      <TD className="text-[12px] text-muted">{row.rankLabel}</TD>
                      <TD className="font-mono text-[12px] text-muted">{row.eaId}</TD>
                      <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                        {formatStableDate(row.joinedAt)}
                      </TD>
                    </TR>
                  ))
                )}
              </tbody>
            </table>
          </TableWrap>

          {/* 波 P16：逐局成绩 + 选手战绩，打开才拉。 */}
          <TeamStatsPanel tournamentId={tournamentId} teamId={team.id} />
        </div>
      ) : (
        <p className="py-4 text-[12px] text-muted">战队数据加载中…</p>
      )}

      <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
    </Dialog>
  );
}

import { Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState, RegStatusBadge, TeamLogo } from "@/components/hud";
import { cn } from "@/lib/utils";
import type { RegistrationView } from "@/lib/types";

const STATUS_ORDER: Record<RegistrationView["status"], number> = {
  confirmed: 0,
  pending: 1,
  waitlist: 2,
  withdrawn: 3,
  disqualified: 4,
};

function sortKeyRank(rank: number): number {
  return rank > 0 ? rank : Number.MAX_SAFE_INTEGER;
}

function sortRegistrations(items: RegistrationView[]): RegistrationView[] {
  return [...items].sort((a, b) => {
    const order = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (order !== 0) return order;
    if (a.status === "waitlist" && b.status === "waitlist") {
      return a.waitlistPos - b.waitlistPos;
    }
    return sortKeyRank(a.rank) - sortKeyRank(b.rank);
  });
}

/** 摘要格：圈定前公开侧的读数（队数 / 平均 ELO）。 */
function SummaryCell({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="border border-line/70 bg-white/[0.02] p-2.5">
      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-xl font-bold leading-none tabular-nums",
          accent ?? "text-white",
        )}
      >
        {value}
      </div>
    </div>
  );
}

/**
 * 波 P23 池化报名的公开名单：
 *   - 名单未公布（圈定中）：只露摘要——「N 队已报名 + 平均 ELO」，
 *     没有 1/20 名额占用条，队看不见压迫感，只管报；
 *   - 名单已公布：露完整名单 + 候补，头部只报队数不报容量占比。
 */
export function RegistrationList({
  registrations,
  poolCount = 0,
  avgElo = 0,
  published = true,
  revealed = true,
  unit = "队",
  className,
}: {
  registrations: RegistrationView[];
  /** 波 P23：池子里的队数（N 队已报名）。 */
  poolCount?: number;
  /** 波 P23：报名平均 ELO（取整）。 */
  avgElo?: number;
  /** 波 P23：名单是否已公布——false 时只渲染摘要卡。 */
  published?: boolean;
  /** 波 P28：平均 ELO 是否已到公开时机（跟随名额公开 reveal 闸；reveal=0 全程公开=手动常亮）。 */
  revealed?: boolean;
  /** 波 P24：计数单位——队（默认）或人（单人报名场）。 */
  unit?: string;
  className?: string;
}) {
  if (!published) {
    if (poolCount === 0) {
      return (
        <EmptyState
          icon={<Users className="h-8 w-8" />}
          title="还没有报名"
          description="报名后这里会显示报名人数与平均 ELO。"
        />
      );
    }
    return (
      <div className={cn("border border-line/70 bg-black/25 p-4", className)}>
        <div className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">
          报名队伍
        </div>
        <div className="mt-1.5 font-display text-3xl font-bold leading-none tabular-nums text-white">
          {poolCount}
          <span className="ml-1.5 text-sm font-medium text-muted">{unit}已报名</span>
        </div>
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          {/* 波 P28：平均 ELO 跟随名额公开时机——没到点先露锁，到点/全程公开才给数。 */}
          <SummaryCell
            label="平均 ELO"
            value={revealed && avgElo > 0 ? String(avgElo) : "—"}
            accent="text-flare"
          />
          <SummaryCell label="状态" value="圈定中" />
        </div>
        <p className="mt-3 font-mono text-[12px] leading-relaxed tracking-[0.14em] text-muted">
          {revealed ? "名单由工作人员圈定后公布。" : "名单由工作人员圈定后公布；平均 ELO 与名额数据一同公开。"}
        </p>
      </div>
    );
  }

  const confirmed = registrations.filter((item) => item.status === "confirmed").length;
  const waitlist = registrations.filter((item) => item.status === "waitlist").length;

  if (registrations.length === 0) {
    return (
      <EmptyState
        icon={<Users className="h-8 w-8" />}
        title="还没有报名"
        description="名单确定后会出现在这里。"
      />
    );
  }

  const sorted = sortRegistrations(registrations);

  return (
    <div className={cn("space-y-4", className)}>
      <div className="border border-line/70 bg-black/25 p-3.5">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">
              参赛名单
            </div>
            <div className="mt-1 font-display text-2xl font-bold leading-none tabular-nums text-white">
              {confirmed}
              <span className="text-sm font-medium text-muted"> {unit}正选</span>
              {waitlist > 0 ? (
                <span className="text-sm font-medium text-muted"> · {waitlist} {unit}候补</span>
              ) : null}
            </div>
          </div>
          <Badge tone="success">名单已公布</Badge>
        </div>
        {/* 波 P28：公布分支补摘要格——报名池队数 + 平均 ELO。
            ELO 跟随名额公开时机（revealed 闸），没到点开赛前 N 小时先露锁。 */}
        {poolCount > 0 || avgElo > 0 ? (
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <SummaryCell label="报名池" value={`${poolCount} ${unit}`} />
            <SummaryCell
              label="平均 ELO"
              value={revealed && avgElo > 0 ? String(avgElo) : "—"}
              accent="text-flare"
            />
            <SummaryCell label="状态" value="已公布" />
          </div>
        ) : null}
        <p className="mt-2 font-mono text-[12px] tracking-[0.14em] text-muted">
          {revealed ? "候补按顺位递补。" : "候补按顺位递补；平均 ELO 与名额数据一同公开。"}
        </p>
      </div>

      <ul className="grid gap-2 sm:grid-cols-2">
        {sorted.map((registration, index) => {
          const team = registration.team;
          return (
            <li
              key={registration.id}
              className={cn(
                "clip-notch-sm flex h-full min-w-0 items-center gap-2.5 border border-line/70 bg-white/[0.02] p-2.5 transition-colors hover:border-line hover:bg-white/[0.04]",
                registration.status === "confirmed" && "border-l-2 border-l-emerald-500/50",
                registration.status === "waitlist" && "border-l-2 border-l-flare/50",
                registration.status === "disqualified" && "opacity-60",
              )}
            >
              <span className="w-6 shrink-0 text-center font-display text-xs font-bold tabular-nums text-muted">
                {index + 1}
              </span>
              <TeamLogo src={team?.logoUrl} name={team?.name ?? "未知战队"} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-display text-sm font-semibold tracking-wide text-ink">
                    {team?.name ?? "未知战队"}
                  </span>
                  {team?.tag ? (
                    <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                      {team?.tag}
                    </span>
                  ) : null}
                  {registration.solo ? (
                    <Badge tone="ion">单人</Badge>
                  ) : null}
                  <RegStatusBadge status={registration.status} />
                  {registration.status === "waitlist" && registration.waitlistPos > 0 ? (
                    <Badge tone="warning">候补 #{registration.waitlistPos}</Badge>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[12px] tracking-[0.12em] text-muted">
                  {registration.solo ? <span>单人报名</span> : <span>阵容 {registration.teamSize} 人</span>}
                  <span className="text-flare">积分 {registration.totalPoints}</span>
                  <span>排名 {registration.rank > 0 ? `#${registration.rank}` : "—"}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default RegistrationList;
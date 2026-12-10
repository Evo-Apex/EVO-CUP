import { Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/misc";
import { EmptyState, RegStatusBadge, TeamLogo } from "@/components/hud";
import { cn } from "@/lib/utils";
import type { RegistrationView } from "@/lib/types";

const STATUS_ORDER: Record<RegistrationView["status"], number> = {
  confirmed: 0,
  pending: 1,
  waitlist: 2,
  disqualified: 3,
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

export function RegistrationList({
  registrations,
  maxTeams,
  className,
}: {
  registrations: RegistrationView[];
  maxTeams: number;
  className?: string;
}) {
  const confirmed = registrations.filter((item) => item.status === "confirmed").length;
  const waitlist = registrations.filter((item) => item.status === "waitlist").length;
  const checkedIn = registrations.filter(
    (item) => item.status === "confirmed" && item.isCheckedIn,
  ).length;
  const capacity = maxTeams > 0 ? maxTeams : 20;
  const percent = Math.min(100, (confirmed / capacity) * 100);

  if (registrations.length === 0) {
    return (
      <EmptyState
        icon={<Users className="h-8 w-8" />}
        title="还没有队伍报名"
        description="队长在赛事页右侧的报名通道提交战队后，名单会出现在这里。"
      />
    );
  }

  const sorted = sortRegistrations(registrations);

  return (
    <div className={cn("space-y-4", className)}>
      <div className="border border-line/70 bg-black/25 p-3.5">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
              名额占用
            </div>
            <div className="mt-1 font-display text-2xl font-bold leading-none tabular-nums text-white">
              {confirmed}
              <span className="text-sm font-medium text-muted"> / {capacity}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Badge tone="success">已确认 {confirmed}</Badge>
            <Badge tone="warning">候补 {waitlist}</Badge>
            <Badge tone="ion">已签到 {checkedIn}</Badge>
          </div>
        </div>
        <Progress value={percent} className="mt-3" />
        <p className="mt-2 font-mono text-[10px] tracking-[0.14em] text-muted">
          {percent >= 100 ? "名额已满，新报名进入候补队列" : `剩余 ${capacity - confirmed} 个名额`}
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
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                      {team?.tag}
                    </span>
                  ) : null}
                  <RegStatusBadge status={registration.status} />
                  {registration.status === "waitlist" && registration.waitlistPos > 0 ? (
                    <Badge tone="warning">候补 #{registration.waitlistPos}</Badge>
                  ) : null}
                  {registration.status === "confirmed" ? (
                    <Badge tone={registration.isCheckedIn ? "success" : "muted"}>
                      {registration.isCheckedIn ? "已签到" : "未签到"}
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10px] tracking-[0.12em] text-muted">
                  <span>阵容 {registration.teamSize} 人</span>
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

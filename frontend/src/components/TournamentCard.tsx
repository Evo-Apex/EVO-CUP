import { Link } from "react-router-dom";
import { ArrowUpRight, Clock3, Swords, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/misc";
import { TournamentStatusBadge } from "@/components/hud";
import { formatDateTime, formatLabel, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TournamentView } from "@/lib/types";

export function TournamentCard({ tournament, className }: { tournament: TournamentView; className?: string }) {
  const slotPct = Math.min(100, (tournament.confirmedCount / Math.max(1, tournament.maxTeams)) * 100);
  const full = tournament.confirmedCount >= tournament.maxTeams;

  return (
    <Link to={`/tournaments/${tournament.id}`} className={cn("group block", className)}>
      <article className="hud-frame clip-notch-sm relative h-full overflow-hidden border border-line/80 bg-panel/70 transition-all duration-300 hover:border-ember/45 hover:shadow-[0_20px_60px_-30px_rgba(255,46,67,0.65)]">
        <div className="relative h-40 overflow-hidden">
          {tournament.coverUrl ? (
            <img
              src={tournament.coverUrl}
              alt=""
              className="h-full w-full object-cover opacity-80 transition-transform duration-700 group-hover:scale-105"
              loading="lazy"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          ) : null}
          <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/40 to-transparent" />
          <div className="scanline absolute inset-0" />
          <div className="absolute left-3 top-3 flex items-center gap-2">
            <TournamentStatusBadge status={tournament.status} />
            <Badge tone={tournament.format === "match_point" ? "flare" : "ion"}>
              {formatLabel(tournament.format)}
            </Badge>
          </div>
          <div className="absolute bottom-3 right-3 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-white/70">
            <Clock3 className="h-3 w-3" />
            {formatDateTime(tournament.startsAt)}
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="font-display text-xl font-bold leading-tight text-white">{tournament.title}</h3>
            <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted transition-colors group-hover:text-ember" />
          </div>
          <p className="line-clamp-2 min-h-8 text-xs leading-relaxed text-muted">
            {tournament.description || "社区赛 · 20 队上限 · ALGS 计分"}
          </p>

          <div className="mt-1 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3 w-3 text-ember" /> {tournament.confirmedCount}/{tournament.maxTeams} 队
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Swords className="h-3 w-3 text-ion" /> {tournament.roundsPlayed} 局
            </span>
            <span className={full ? "text-flare" : "text-muted"}>
              {full ? "名额已满" : `候补 ${tournament.waitlistCount}`}
            </span>
          </div>
          <Progress value={slotPct} />
          <div className="flex items-center justify-between border-t border-line/60 pt-3 text-[11px] text-muted">
            <span>
              {statusLabel(tournament.status)}
              {tournament.champion ? ` · 冠军 ${tournament.champion.name}` : ""}
            </span>
            <span className="font-display tracking-[0.18em] text-ember">进入赛场</span>
          </div>
        </div>
      </article>
    </Link>
  );
}

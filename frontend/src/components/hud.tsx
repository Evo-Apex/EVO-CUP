import type { ReactNode } from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { cn, initials } from "@/lib/utils";
import { regStatusLabel, statusLabel } from "@/lib/format";

export function TeamLogo({
  src,
  name,
  className,
  size = "md",
}: {
  src?: string | null;
  name: string;
  className?: string;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const sizes = {
    xs: "h-6 w-6 text-[11px]",
    sm: "h-8 w-8 text-[12px]",
    md: "h-10 w-10 text-xs",
    lg: "h-16 w-16 text-lg",
  } as const;

  return (
    <div
      className={cn(
        "clip-notch-sm relative flex shrink-0 items-center justify-center overflow-hidden border border-line bg-void/60 font-display font-bold tracking-wider text-muted",
        sizes[size],
        className,
      )}
    >
      <span>{initials(name)}</span>
      {src ? (
        <img
          src={src}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
    </div>
  );
}

const statusTone: Record<string, BadgeProps["tone"]> = {
  registering: "ember",
  checkin: "flare",
  ongoing: "ion",
  finished: "muted",
  draft: "default",
  cancelled: "default",
  pending: "default",
  waitlist: "flare",
  disqualified: "muted",
};

export function TournamentStatusBadge({ status }: { status: string }) {
  const live = status === "ongoing" || status === "checkin";
  return (
    <Badge tone={statusTone[status] ?? "default"} className="gap-2">
      {live ? <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-current" /> : null}
      {statusLabel(status)}
    </Badge>
  );
}

export function RegStatusBadge({ status }: { status: string }) {
  const tone: BadgeProps["tone"] =
    status === "confirmed" ? "success" : status === "waitlist" ? "flare" : "muted";
  return <Badge tone={tone}>{regStatusLabel(status)}</Badge>;
}

export function LiveDot({ label = "LIVE" }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.22em] text-ember">
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ember opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-ember" />
      </span>
      {label}
    </span>
  );
}

export function SectionTitle({
  index,
  title,
  hint,
  action,
}: {
  index?: string;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          {index ? (
            <span className="font-mono text-[12px] tracking-[0.3em] text-ember/80">{index}</span>
          ) : null}
          <span className="h-px w-8 bg-gradient-to-r from-ember to-transparent [[data-skin=evo]_&]:h-2 [[data-skin=evo]_&]:w-10 [[data-skin=evo]_&]:skew-x-[-24deg] [[data-skin=evo]_&]:bg-ember" />
        </div>
        <h2 className="mt-1 font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
          {title}
        </h2>
        {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Stat({
  label,
  value,
  suffix,
  accent,
  className,
}: {
  label: string;
  value: ReactNode;
  suffix?: string;
  accent?: "ember" | "ion" | "flare";
  className?: string;
}) {
  const color =
    accent === "ember" ? "text-ember" : accent === "ion" ? "text-ion" : accent === "flare" ? "text-flare" : "text-ink";
  return (
    <div className={cn("border-l border-line/80 pl-3", className)}>
      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div className={cn("mt-1 font-display text-3xl font-bold leading-none tabular-nums", color)}>
        {value}
        {suffix ? <span className="ml-1 text-xs font-medium text-muted">{suffix}</span> : null}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 px-6 py-14 text-center">
      {icon ? <div className="mb-3 text-muted/70">{icon}</div> : null}
      <p className="font-display text-lg tracking-wide text-ink">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="relative overflow-hidden border-b border-line/70 pb-6">
      <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-40 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
      <div className="relative flex flex-wrap items-end justify-between gap-4">
        <div>
          {eyebrow ? (
            <div className="mb-2 font-mono text-[12px] uppercase tracking-[0.35em] text-ember">
              {eyebrow}
            </div>
          ) : null}
          <h1 className="font-display text-4xl font-bold uppercase leading-[1.06] tracking-[0.02em] text-ink sm:text-5xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
